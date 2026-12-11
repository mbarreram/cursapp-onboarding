begin;

-- The unguessable invitation secret authorizes only this minimal preview.
create function guardian_api.mx_guardian_invitation_preview(p_token text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'email', i.email, 'kind', i.kind, 'student_name', m.nombre_alumno,
    'course_name', c.nombre, 'school_name', coalesce(s.nombre_oficial, s.nombre),
    'needs_profile', exists (
      select 1 from auth.users u
      where u.id = auth.uid() and lower(u.email) = i.email
        and u.email_confirmed_at is not null and u.created_at >= i.issued_at
        and not exists (select 1 from public.consentimientos_usuario consent
          where consent.usuario_id = u.id and consent.terminos_aceptados and consent.privacidad_aceptada)
    ))
  from private.mx_guardian_invitations i
  join public.miembros_curso m on m.id = i.member_id and m.rol = 'apoderado'
  join public.cursos c on c.id = m.curso_id
  left join public.colegios s on s.id = c.colegio_id
  where p_token ~ '^[0-9a-f]{64}$' and i.token_hash = sha256(convert_to(p_token, 'UTF8'))
    and i.cancelled_at is null and i.accepted_at is null and i.expires_at > statement_timestamp()
    and private.mx_guardian_can_manage(c.id, i.issued_by)
    and ((i.kind = 'primary' and m.usuario_id is null and m.estado in ('pendiente', 'aprobado'))
      or (i.kind = 'secondary' and m.usuario_id is not null and m.estado = 'aprobado'
        and not exists (select 1 from private.mx_guardian_links l where l.member_id = m.id and l.revoked_at is null)));
$$;

create function public.mx_guardian_invitation_preview(p_token text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_invitation_preview(p_token);
$$;

create function guardian_api.mx_guardian_onboard_accept(
  p_token text, p_name text, p_phone text, p_terms boolean, p_privacy boolean, p_browser text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  preview jsonb := guardian_api.mx_guardian_invitation_preview(p_token);
  member uuid;
  profile_name text := btrim(p_name);
  phone text := btrim(p_phone);
begin
  if (preview->>'needs_profile')::boolean is distinct from true then
    raise exception 'La invitación no está disponible para registrar estos datos.' using errcode = '42501';
  end if;
  if profile_name is null or length(profile_name) not between 3 and 120
     or phone is null or length(phone) > 30
     or phone !~ '^[+0-9 ().-]+$' or length(regexp_replace(phone, '[^0-9]', '', 'g')) not between 8 and 15
     or p_terms is distinct from true or p_privacy is distinct from true then
    raise exception 'Revisa tu nombre, teléfono y los consentimientos.' using errcode = '22023';
  end if;

  -- Reuse recipient verification, slot locking and the canonical association.
  -- Any profile or consent error rolls back acceptance as well.
  member := guardian_api.mx_guardian_accept(p_token);
  insert into public.usuarios as u (id, email, nombre, telefono)
  values (caller, preview->>'email', profile_name, phone)
  on conflict (id) do update set
    nombre = coalesce(nullif(btrim(u.nombre), ''), excluded.nombre),
    telefono = coalesce(nullif(btrim(u.telefono), ''), excluded.telefono)
  returning nombre into profile_name;

  if preview->>'kind' = 'primary' then
    update public.miembros_curso set nombre_apoderado = profile_name
      where id = member and usuario_id = caller;
  end if;

  insert into public.consentimientos_usuario
    (usuario_id, version, terminos_aceptados, privacidad_aceptada, mercado_aceptado, navegador)
  select caller, '2026-08-19-v1', true, true, false, left(p_browser, 500)
  where not exists (select 1 from public.consentimientos_usuario consent
    where consent.usuario_id = caller and consent.terminos_aceptados and consent.privacidad_aceptada);
  return member;
end;
$$;

create function public.mx_guardian_onboard_accept(
  p_token text, p_name text, p_phone text, p_terms boolean, p_privacy boolean, p_browser text
)
returns uuid language sql security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_onboard_accept(p_token, p_name, p_phone, p_terms, p_privacy, p_browser);
$$;

grant usage on schema guardian_api to anon;
revoke all on function guardian_api.mx_guardian_invitation_preview(text),
  public.mx_guardian_invitation_preview(text),
  guardian_api.mx_guardian_onboard_accept(text,text,text,boolean,boolean,text),
  public.mx_guardian_onboard_accept(text,text,text,boolean,boolean,text) from public, anon, authenticated;
grant execute on function guardian_api.mx_guardian_invitation_preview(text),
  public.mx_guardian_invitation_preview(text) to anon, authenticated;
grant execute on function guardian_api.mx_guardian_onboard_accept(text,text,text,boolean,boolean,text),
  public.mx_guardian_onboard_accept(text,text,text,boolean,boolean,text) to authenticated;

commit;
