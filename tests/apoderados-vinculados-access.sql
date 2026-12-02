-- Candidate internal predicate. Not a production migration.
-- Called only by trusted backend after authenticating the caller.
create schema if not exists private;
create function private.mx_guardian_link_active(p_member uuid, p_user uuid)
returns boolean
language sql stable security invoker
set search_path = ''
as $$
 select exists (
   select 1 from public.apoderados_vinculados l
   join public.miembros_curso m on m.id = l.miembro_id
   where l.miembro_id = p_member and l.usuario_id = p_user
     and l.revocado_at is null
     and m.rol = 'apoderado'
     and m.estado = 'aprobado'
 );
$$;
revoke all on function private.mx_guardian_link_active(uuid,uuid) from public, anon, authenticated;
grant execute on function private.mx_guardian_link_active(uuid,uuid) to service_role;
