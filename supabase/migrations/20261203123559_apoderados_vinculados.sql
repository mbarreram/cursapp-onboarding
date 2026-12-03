begin;

create schema if not exists private;
create schema guardian_api;
revoke all on schema guardian_api from public, anon, authenticated, service_role;
grant usage on schema guardian_api to authenticated, service_role;

create table private.mx_guardian_invitations (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.miembros_curso(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and length(email) <= 254),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  issued_by uuid not null,
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp() + interval '48 hours'),
  accepted_by uuid,
  accepted_at timestamptz,
  cancelled_at timestamptz,
  check ((accepted_at is null) = (accepted_by is null)),
  check (accepted_at is null or (accepted_at < expires_at and cancelled_at is null))
);
create unique index mx_guardian_pending_invitation on private.mx_guardian_invitations(member_id)
where accepted_at is null and cancelled_at is null;

create table private.mx_guardian_links (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.miembros_curso(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  invitation_id uuid not null unique references private.mx_guardian_invitations(id) on delete cascade,
  revoked_at timestamptz,
  revoked_by uuid,
  check ((revoked_at is null) = (revoked_by is null))
);
create unique index mx_guardian_secondary_slot on private.mx_guardian_links(member_id) where revoked_at is null;
create index mx_guardian_user_students on private.mx_guardian_links(user_id, member_id) where revoked_at is null;

create table private.mx_guardian_notification_reads (
  user_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references public.miembros_curso(id) on delete cascade,
  event_id text not null,
  primary key (user_id, member_id, event_id)
);

alter table private.mx_guardian_links enable row level security;
alter table private.mx_guardian_invitations enable row level security;
alter table private.mx_guardian_notification_reads enable row level security;
revoke all on private.mx_guardian_links, private.mx_guardian_invitations,
  private.mx_guardian_notification_reads from public, anon, authenticated;

create function private.mx_guardian_can_manage(p_course uuid, p_user uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.miembros_curso m
    where m.curso_id = p_course and m.usuario_id = p_user
      and m.rol = 'presidente' and m.estado = 'aprobado'
  );
$$;

create function private.mx_guardian_manage_student(p_member uuid, p_actor uuid)
returns public.miembros_curso language plpgsql set search_path = '' as $$
declare student public.miembros_curso;
begin
  select * into student from public.miembros_curso m
  where m.id = p_member and m.rol = 'apoderado'
    and private.mx_guardian_can_manage(m.curso_id, p_actor)
  for update;
  if not found then
    raise exception 'Sin permiso para administrar este alumno.' using errcode = '42501';
  end if;
  return student;
end;
$$;

create function guardian_api.mx_guardian_manage_list()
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
  left join private.mx_guardian_invitations i on i.member_id = m.id and i.accepted_at is null
    and i.cancelled_at is null and i.expires_at > statement_timestamp()
  where m.rol = 'apoderado'
    and (m.estado = 'aprobado' or l.id is not null or i.id is not null)
    and private.mx_guardian_can_manage(m.curso_id, auth.uid())
  order by c.nombre, m.nombre_alumno, m.id;
$$;

create function guardian_api.mx_guardian_invite(p_member uuid, p_email text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  student public.miembros_curso := private.mx_guardian_manage_student(p_member, p_actor);
  invitation uuid;
  recipient text := lower(btrim(p_email));
  token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if student.estado is distinct from 'aprobado' or student.usuario_id is null then
    raise exception 'El alumno debe tener un apoderado principal aprobado.' using errcode = '22023';
  end if;
  if recipient is null or length(recipient) > 254 or recipient !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or exists (select 1 from auth.users u where u.id = student.usuario_id and lower(u.email) = recipient) then
    raise exception 'Ingresa el correo de un segundo apoderado.' using errcode = '22023';
  end if;
  if exists (select 1 from private.mx_guardian_links where member_id = p_member and revoked_at is null) then
    raise exception 'Este alumno ya tiene un segundo apoderado activo.' using errcode = '23505';
  end if;
  update private.mx_guardian_invitations set cancelled_at = clock_timestamp()
  where member_id = p_member and accepted_at is null and cancelled_at is null
    and expires_at <= clock_timestamp();
  if exists (select 1 from private.mx_guardian_invitations
    where member_id = p_member and accepted_at is null and cancelled_at is null) then
    raise exception 'Cancela la invitación pendiente antes de emitir otra.' using errcode = '23505';
  end if;
  insert into private.mx_guardian_invitations(member_id, email, token_hash, issued_by)
    values (p_member, recipient, sha256(convert_to(token, 'UTF8')), p_actor)
    returning id into invitation;
  return jsonb_build_object('invitation_id', invitation, 'token', token);
end;
$$;

create function guardian_api.mx_guardian_accept(p_token text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  recipient text;
  invitation private.mx_guardian_invitations;
  student public.miembros_curso;
  accepted_time timestamptz;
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
  if student.id is null or student.usuario_id is null or caller = student.usuario_id
     or student.rol is distinct from 'apoderado' or student.estado is distinct from 'aprobado'
     or invitation.id is null or invitation.cancelled_at is not null or invitation.accepted_at is not null
     or invitation.expires_at <= accepted_time
     or not private.mx_guardian_can_manage(student.curso_id, invitation.issued_by) then
    raise exception 'La invitación ya no está disponible.' using errcode = '42501';
  end if;
  insert into private.mx_guardian_links(member_id, user_id, invitation_id)
    values (student.id, caller, invitation.id);
  update private.mx_guardian_invitations set accepted_at = accepted_time, accepted_by = caller
    where id = invitation.id;
  return student.id;
end;
$$;

create function guardian_api.mx_guardian_cancel(p_member uuid, p_invitation uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.mx_guardian_manage_student(p_member, auth.uid());
  update private.mx_guardian_invitations set cancelled_at = clock_timestamp()
  where id = p_invitation and member_id = p_member and accepted_at is null and cancelled_at is null;
  if not found then
    raise exception 'La invitación ya no está pendiente.' using errcode = '22023';
  end if;
end;
$$;

create function guardian_api.mx_guardian_revoke(p_member uuid, p_link uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.mx_guardian_manage_student(p_member, auth.uid());
  update private.mx_guardian_links set revoked_at = clock_timestamp(), revoked_by = auth.uid()
  where id = p_link and member_id = p_member and revoked_at is null;
  if not found then
    raise exception 'El vínculo ya no está activo.' using errcode = '22023';
  end if;
end;
$$;

create function private.mx_guardian_students()
returns table(member_id uuid, course_id uuid, is_primary boolean)
language sql stable set search_path = '' as $$
  select m.id, m.curso_id, true
  from public.miembros_curso m
  where m.usuario_id = auth.uid() and m.rol = 'apoderado' and m.estado = 'aprobado'
  union all
  select m.id, m.curso_id, false
  from private.mx_guardian_links l
  join public.miembros_curso m on m.id = l.member_id
  where l.user_id = auth.uid() and l.revoked_at is null
    and m.rol = 'apoderado' and m.estado = 'aprobado'
    and m.usuario_id is distinct from l.user_id and m.usuario_id is not null;
$$;

create function guardian_api.mx_guardian_student_list()
returns table(member_id uuid, student_name text, course_name text, school_name text, is_primary boolean)
language sql stable security definer set search_path = '' as $$
  select a.member_id, m.nombre_alumno, c.nombre, coalesce(s.nombre_oficial, s.nombre), a.is_primary
  from private.mx_guardian_students() a
  join public.miembros_curso m on m.id = a.member_id
  join public.cursos c on c.id = a.course_id
  left join public.colegios s on s.id = c.colegio_id
  order by m.nombre_alumno, c.nombre, a.member_id;
$$;

create function private.mx_guardian_student_course(p_member uuid)
returns uuid language plpgsql stable set search_path = '' as $$
declare course uuid;
begin
  select a.course_id into course from private.mx_guardian_students() a where a.member_id = p_member;
  if course is null then
    raise exception 'Sin acceso a este alumno.' using errcode = '42501';
  end if;
  return course;
end;
$$;

create function private.mx_guardian_events(p_member uuid, p_course uuid)
returns table(event_id text, title text, section text, event_at timestamptz)
language sql stable set search_path = '' as $$
  select 'aviso:' || a.id, a.titulo, 'avisos', a.created_at
  from public.avisos_curso a
  where a.curso_id = p_course and a.visible and (a.expira_en is null or a.expira_en >= now())
  union all
  select 'informe:' || i.id || ':' || extract(epoch from coalesce(i.actualizado_at, i.publicado_at, i.created_at)),
    coalesce(i.titulo, 'Informe del curso'), 'informes', coalesce(i.publicado_at, i.created_at)
  from public.informes i where i.curso_id = p_course and i.publicado
  union all
  select 'pago:' || p.id || ':' || extract(epoch from coalesce(p.paid_at, p.created_at)),
    'Pago registrado · ' || coalesce(c.titulo, p.concepto, 'Cuota'), 'cobros', coalesce(p.paid_at, p.created_at)
  from public.pagos p
  left join public.campanas c on c.id = p.campana_id and c.curso_id = p_course
  where p.curso_id = p_course and p.miembro_id = p_member
    and lower(p.estado) in ('pagado', 'paid', 'conciliado')
  union all
  select 'cuota:' || p.id, 'Cuota disponible · ' || coalesce(c.titulo, p.concepto, 'Cuota'), 'cobros', p.created_at
  from public.pagos p
  left join public.campanas c on c.id = p.campana_id and c.curso_id = p_course
  where p.curso_id = p_course and p.miembro_id = p_member and lower(p.estado) = 'pendiente';
$$;

create function private.mx_guardian_report_amount(p_value text)
returns numeric language sql immutable strict set search_path = '' as $$
  select case when length(p_value) <= 32 and p_value ~ '^-?[0-9]+([.][0-9]+)?$' then p_value::numeric end;
$$;

create function guardian_api.mx_guardian_student_overview(p_member uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare course uuid := private.mx_guardian_student_course(p_member);
begin
  return jsonb_build_object(
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'title', coalesce(c.titulo, p.concepto), 'period', p.periodo, 'due_date', p.fecha_vencimiento,
        'amount', p.monto, 'paid_amount', p.monto_pagado, 'status', p.estado, 'paid_at', p.paid_at
      ) order by p.fecha_vencimiento desc nulls last, p.id)
      from public.pagos p
      left join public.campanas c on c.id = p.campana_id and c.curso_id = course
      where p.miembro_id = p_member and p.curso_id = course
    ), '[]'::jsonb),
    'notices', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'title', a.titulo, 'message', a.mensaje,
        'published_at', a.created_at) order by a.created_at desc, a.id)
      from public.avisos_curso a
      where a.curso_id = course and a.visible and (a.expira_en is null or a.expira_en >= now())
    ), '[]'::jsonb),
    'reports', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id, 'title', i.titulo, 'period', i.periodo, 'published_at', i.publicado_at,
        'income', private.mx_guardian_report_amount(coalesce(content.data->>'recaudadoCurso', content.data->>'recaudado', content.data->>'collected')),
        'expenses', private.mx_guardian_report_amount(coalesce(content.data->>'gastadoCurso', content.data->>'spent')),
        'balance', private.mx_guardian_report_amount(coalesce(content.data->>'disponibleCurso', content.data->>'balance')),
        'pending', private.mx_guardian_report_amount(coalesce(content.data->>'pendienteCurso', content.data->>'pendiente'))
      ) order by i.publicado_at desc nulls last, i.created_at desc, i.id)
      from public.informes i
      cross join lateral (
        select case when pg_input_is_valid(i.contenido, 'jsonb') then i.contenido::jsonb end as data
      ) content
      where i.curso_id = course and i.publicado
    ), '[]'::jsonb),
    'notifications', coalesce((
      select jsonb_agg(to_jsonb(e) || jsonb_build_object('read', r.event_id is not null)
        order by e.event_at desc nulls last, e.event_id)
      from (select * from private.mx_guardian_events(p_member, course)
        order by event_at desc nulls last, event_id limit 50) e
      left join private.mx_guardian_notification_reads r
        on r.event_id = e.event_id and r.member_id = p_member and r.user_id = auth.uid()
    ), '[]'::jsonb)
  );
end;
$$;

create function guardian_api.mx_guardian_notification_read(p_member uuid, p_event text)
returns void language plpgsql security definer set search_path = '' as $$
declare course uuid := private.mx_guardian_student_course(p_member);
begin
  if not exists (select 1 from private.mx_guardian_events(p_member, course) e where e.event_id = p_event) then
    raise exception 'Notificación no disponible.' using errcode = '22023';
  end if;
  insert into private.mx_guardian_notification_reads(user_id, member_id, event_id)
  values (auth.uid(), p_member, p_event) on conflict do nothing;
end;
$$;

-- Only the invoker entry points are exposed to PostgREST.
create function public.mx_guardian_manage_list()
returns table(member_id uuid, student_name text, course_name text, school_name text,
  can_invite boolean, link_id uuid, linked_email text, invitation_id uuid, invited_email text,
  expires_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select * from guardian_api.mx_guardian_manage_list();
$$;

create function public.mx_guardian_invite(p_member uuid, p_email text, p_actor uuid)
returns jsonb
language sql security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_invite(p_member, p_email, p_actor);
$$;

create function public.mx_guardian_accept(p_token text)
returns uuid
language sql security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_accept(p_token);
$$;

create function public.mx_guardian_cancel(p_member uuid, p_invitation uuid)
returns void
language sql security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_cancel(p_member, p_invitation);
$$;

create function public.mx_guardian_revoke(p_member uuid, p_link uuid)
returns void
language sql security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_revoke(p_member, p_link);
$$;

create function public.mx_guardian_student_list()
returns table(member_id uuid, student_name text, course_name text, school_name text, is_primary boolean)
language sql stable security invoker set search_path = '' as $$
  select * from guardian_api.mx_guardian_student_list();
$$;

create function public.mx_guardian_student_overview(p_member uuid)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_student_overview(p_member);
$$;

create function public.mx_guardian_notification_read(p_member uuid, p_event text)
returns void
language sql security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_notification_read(p_member, p_event);
$$;

revoke all on function private.mx_guardian_can_manage(uuid, uuid), private.mx_guardian_manage_student(uuid, uuid),
  private.mx_guardian_students(), private.mx_guardian_student_course(uuid),
  private.mx_guardian_events(uuid, uuid), private.mx_guardian_report_amount(text) from public, anon, authenticated;
revoke all on function guardian_api.mx_guardian_manage_list(),
  guardian_api.mx_guardian_accept(text), guardian_api.mx_guardian_cancel(uuid, uuid), guardian_api.mx_guardian_revoke(uuid, uuid),
  guardian_api.mx_guardian_student_list(), guardian_api.mx_guardian_student_overview(uuid),
  guardian_api.mx_guardian_notification_read(uuid, text) from public, anon, authenticated;
grant execute on function guardian_api.mx_guardian_manage_list(),
  guardian_api.mx_guardian_accept(text), guardian_api.mx_guardian_cancel(uuid, uuid), guardian_api.mx_guardian_revoke(uuid, uuid),
  guardian_api.mx_guardian_student_list(), guardian_api.mx_guardian_student_overview(uuid),
  guardian_api.mx_guardian_notification_read(uuid, text) to authenticated;

revoke all on function public.mx_guardian_manage_list(),
  public.mx_guardian_accept(text), public.mx_guardian_cancel(uuid, uuid), public.mx_guardian_revoke(uuid, uuid),
  public.mx_guardian_student_list(), public.mx_guardian_student_overview(uuid),
  public.mx_guardian_notification_read(uuid, text) from public, anon, authenticated;
grant execute on function public.mx_guardian_manage_list(),
  public.mx_guardian_accept(text), public.mx_guardian_cancel(uuid, uuid), public.mx_guardian_revoke(uuid, uuid),
  public.mx_guardian_student_list(), public.mx_guardian_student_overview(uuid),
  public.mx_guardian_notification_read(uuid, text) to authenticated;

-- The email delivery function is the only caller that can obtain an invitation token.
revoke all on function public.mx_guardian_invite(uuid, text, uuid),
  guardian_api.mx_guardian_invite(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.mx_guardian_invite(uuid, text, uuid),
  guardian_api.mx_guardian_invite(uuid, text, uuid) to service_role;

commit;
