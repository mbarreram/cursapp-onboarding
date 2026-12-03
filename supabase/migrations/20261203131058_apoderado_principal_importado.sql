begin;

alter table private.mx_guardian_invitations
  add column kind text not null default 'secondary' check (kind in ('primary', 'secondary'));

create or replace function guardian_api.mx_guardian_manage_list()
returns table(member_id uuid, student_name text, course_name text, school_name text,
  can_invite boolean, link_id uuid, linked_email text, invitation_id uuid, invited_email text,
  expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.id, m.nombre_alumno, c.nombre,
    coalesce(s.nombre_oficial, s.nombre), m.estado = 'aprobado' and m.usuario_id is not null,
    l.id, u.email, i.id, i.email, i.expires_at
  from public.miembros_curso m
  join public.cursos c on c.id = m.curso_id
  left join public.colegios s on s.id = c.colegio_id
  left join private.mx_guardian_links l on l.member_id = m.id and l.revoked_at is null
  left join auth.users u on u.id = l.user_id
  left join private.mx_guardian_invitations i on i.member_id = m.id and i.kind = 'secondary' and i.accepted_at is null
    and i.cancelled_at is null and i.expires_at > statement_timestamp()
  where m.rol = 'apoderado'
    and (m.estado = 'aprobado' or l.id is not null or i.id is not null)
    and private.mx_guardian_can_manage(m.curso_id, auth.uid())
  order by c.nombre, m.nombre_alumno, m.id;
$$;

create or replace function guardian_api.mx_guardian_invite(p_member uuid, p_email text, p_actor uuid, p_kind text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  student public.miembros_curso := private.mx_guardian_manage_student(p_member, p_actor);
  invitation uuid;
  recipient text := lower(btrim(p_email));
  token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if p_kind is null or p_kind not in ('primary', 'secondary') then
    raise exception 'Tipo de invitación inválido.' using errcode = '22023';
  end if;
  if p_kind = 'primary' then
    if student.usuario_id is not null or not coalesce(student.estado in ('aprobado', 'pendiente'), false) then
      raise exception 'Solo se puede invitar al principal de un alumno habilitado y sin cuenta asociada.' using errcode = '22023';
    end if;
  else
    if student.estado is distinct from 'aprobado' or student.usuario_id is null then
      raise exception 'El alumno debe tener un apoderado principal aprobado.' using errcode = '22023';
    end if;
    if exists (select 1 from private.mx_guardian_links where member_id = p_member and revoked_at is null) then
      raise exception 'Este alumno ya tiene un segundo apoderado activo.' using errcode = '23505';
    end if;
  end if;
  if recipient is null or length(recipient) > 254 or recipient !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or exists (select 1 from auth.users u where u.id = student.usuario_id and lower(u.email) = recipient) then
    raise exception 'Ingresa un correo válido para este apoderado.' using errcode = '22023';
  end if;
  update private.mx_guardian_invitations set cancelled_at = clock_timestamp()
  where member_id = p_member and accepted_at is null and cancelled_at is null
    and expires_at <= clock_timestamp();
  if exists (select 1 from private.mx_guardian_invitations
    where member_id = p_member and accepted_at is null and cancelled_at is null) then
    raise exception 'Cancela la invitación pendiente antes de emitir otra.' using errcode = '23505';
  end if;
  insert into private.mx_guardian_invitations(member_id, email, token_hash, issued_by, kind)
    values (p_member, recipient, sha256(convert_to(token, 'UTF8')), p_actor, p_kind)
    returning id into invitation;
  return jsonb_build_object('invitation_id', invitation, 'token', token);
end;
$$;

create or replace function guardian_api.mx_guardian_invite(p_member uuid, p_email text, p_actor uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_invite(p_member, p_email, p_actor, 'secondary');
$$;

create or replace function guardian_api.mx_guardian_accept(p_token text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  recipient text;
  invitation private.mx_guardian_invitations;
  student public.miembros_curso;
  accepted_time timestamptz;
  profile_name text;
begin
  select lower(u.email) into recipient from auth.users u
  where u.id = caller and u.email_confirmed_at is not null;
  if recipient is null or p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Inicia sesión con el correo verificado de la invitación.' using errcode = '42501';
  end if;
  select * into invitation from private.mx_guardian_invitations
  where token_hash = sha256(convert_to(p_token, 'UTF8')) and email = recipient;
  if not found then
    raise exception 'Invitación inválida para esta cuenta.' using errcode = '42501';
  end if;

  -- Every mutation locks the canonical student before reading or changing the slot.
  select * into student from public.miembros_curso m where m.id = invitation.member_id for update;
  select * into invitation from private.mx_guardian_invitations i where i.id = invitation.id for update;
  accepted_time := clock_timestamp();
  if student.id is null or student.rol is distinct from 'apoderado'
     or invitation.id is null or invitation.cancelled_at is not null or invitation.accepted_at is not null
     or invitation.expires_at <= accepted_time
     or not private.mx_guardian_can_manage(student.curso_id, invitation.issued_by) then
    raise exception 'La invitación ya no está disponible.' using errcode = '42501';
  end if;
  if invitation.kind = 'primary' then
    if student.usuario_id is not null or not coalesce(student.estado in ('aprobado', 'pendiente'), false)
       or exists (select 1 from private.mx_guardian_links l
         where l.member_id = student.id and l.user_id = caller and l.revoked_at is null) then
      raise exception 'El alumno ya tiene una asociación o no está habilitado.' using errcode = '42501';
    end if;

    -- Preserve existing profiles. Auth normally provisions one at signup.
    insert into public.usuarios(id, email) values (caller, recipient) on conflict (id) do nothing;
    select nullif(btrim(u.nombre), '') into profile_name from public.usuarios u where u.id = caller;
    update public.miembros_curso
    set usuario_id = caller, email = recipient, estado = 'aprobado',
        nombre_apoderado = coalesce(profile_name,
          case when lower(btrim(student.email)) = recipient then student.nombre_apoderado end)
    where id = student.id and usuario_id is null;
  else
    if student.usuario_id is null or caller = student.usuario_id or student.estado is distinct from 'aprobado' then
      raise exception 'La invitación ya no está disponible.' using errcode = '42501';
    end if;
    insert into private.mx_guardian_links(member_id, user_id, invitation_id)
      values (student.id, caller, invitation.id);
  end if;
  update private.mx_guardian_invitations set accepted_at = accepted_time, accepted_by = caller
    where id = invitation.id;
  return student.id;
exception when unique_violation then
  raise exception 'Ya existe una asociación incompatible con esta invitación.' using errcode = '23505';
end;
$$;

create function guardian_api.mx_guardian_manage_details()
returns table(member_id uuid, student_name text, course_name text, school_name text,
  primary_name text, primary_email text, primary_state text, can_invite_primary boolean, can_invite boolean,
  link_id uuid, linked_name text, linked_email text, invitation_id uuid, invited_email text,
  expires_at timestamptz, invitation_kind text, invitation_state text)
language sql stable security definer set search_path = '' as $$
  select m.id, m.nombre_alumno, c.nombre, coalesce(s.nombre_oficial, s.nombre),
    coalesce(nullif(btrim(p.nombre), ''), nullif(btrim(m.nombre_apoderado), '')),
    case when m.usuario_id is not null then coalesce(pa.email, p.email, m.email) end,
    case
      when m.usuario_id is not null and m.estado = 'aprobado' then 'associated'
      when m.usuario_id is not null then 'unapproved'
      when m.estado in ('aprobado', 'pendiente') then 'unassociated'
      else 'unavailable'
    end,
    m.usuario_id is null and coalesce(m.estado in ('aprobado', 'pendiente'), false),
    m.usuario_id is not null and coalesce(m.estado = 'aprobado', false),
    l.id, nullif(btrim(lp.nombre), ''), la.email, i.id, i.email, i.expires_at, i.kind,
    case when i.id is null then null
      when i.cancelled_at is not null then 'cancelled'
      when i.expires_at <= statement_timestamp() then 'expired'
      else 'pending' end
  from public.miembros_curso m
  join public.cursos c on c.id = m.curso_id
  left join public.colegios s on s.id = c.colegio_id
  left join public.usuarios p on p.id = m.usuario_id
  left join auth.users pa on pa.id = m.usuario_id
  left join private.mx_guardian_links l on l.member_id = m.id and l.revoked_at is null
  left join public.usuarios lp on lp.id = l.user_id
  left join auth.users la on la.id = l.user_id
  left join lateral (
    select inv.id, inv.email, inv.expires_at, inv.kind, inv.cancelled_at
    from private.mx_guardian_invitations inv
    where inv.member_id = m.id and inv.accepted_at is null
    order by (inv.cancelled_at is null and inv.expires_at > statement_timestamp()) desc, inv.issued_at desc
    limit 1
  ) i on true
  where m.rol = 'apoderado'
    and (m.estado in ('aprobado', 'pendiente') or l.id is not null or i.id is not null)
    and private.mx_guardian_can_manage(m.curso_id, auth.uid())
  order by c.nombre, m.nombre_alumno, m.id;
$$;

create function public.mx_guardian_manage_details()
returns table(member_id uuid, student_name text, course_name text, school_name text,
  primary_name text, primary_email text, primary_state text, can_invite_primary boolean, can_invite boolean,
  link_id uuid, linked_name text, linked_email text, invitation_id uuid, invited_email text,
  expires_at timestamptz, invitation_kind text, invitation_state text)
language sql stable security invoker set search_path = '' as $$
  select * from guardian_api.mx_guardian_manage_details();
$$;

create function public.mx_guardian_invite(p_member uuid, p_email text, p_actor uuid, p_kind text)
returns jsonb language sql security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_invite(p_member, p_email, p_actor, p_kind);
$$;

revoke all on function public.mx_guardian_manage_details(), guardian_api.mx_guardian_manage_details()
  from public, anon, authenticated, service_role;
grant execute on function public.mx_guardian_manage_details(), guardian_api.mx_guardian_manage_details() to authenticated;

revoke all on function public.mx_guardian_invite(uuid,text,uuid,text), guardian_api.mx_guardian_invite(uuid,text,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.mx_guardian_invite(uuid,text,uuid,text),
  guardian_api.mx_guardian_invite(uuid,text,uuid,text) to service_role;

commit;
