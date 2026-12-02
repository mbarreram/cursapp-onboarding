\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create role service_role bypassrls;
create table public.usuarios(id uuid primary key);
create table public.miembros_curso(id uuid primary key, rol text not null default 'apoderado', estado text not null default 'aprobado');
\ir apoderados-vinculados-schema.sql
\ir apoderados-vinculados-access.sql
insert into public.usuarios values ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
insert into public.miembros_curso(id) values ('00000000-0000-0000-0000-000000000003');
insert into public.apoderados_vinculados(miembro_id,usuario_id,aprobado_por) values ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002');
do $$
begin
 if not private.mx_guardian_link_active('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001') then raise exception 'Active link denied'; end if;
 if private.mx_guardian_link_active('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000002') then raise exception 'Unlinked user allowed'; end if;
 update public.miembros_curso set estado='pendiente';
 if private.mx_guardian_link_active('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001') then raise exception 'Pending member allowed'; end if;
 update public.miembros_curso set estado='aprobado';
 if has_function_privilege('authenticated','private.mx_guardian_link_active(uuid,uuid)','EXECUTE') or has_function_privilege('anon','private.mx_guardian_link_active(uuid,uuid)','EXECUTE') then raise exception 'Client can execute internal predicate'; end if;
 if has_table_privilege('authenticated','public.apoderados_vinculados','SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('anon','public.apoderados_vinculados','SELECT,INSERT,UPDATE,DELETE') then raise exception 'Unexpected client privilege'; end if;
 begin
 insert into public.apoderados_vinculados select * from public.apoderados_vinculados;
 raise exception 'Duplicate accepted';
 exception when unique_violation then null; end;
 begin
 update public.apoderados_vinculados set revocado_at=now();
 raise exception 'Incomplete revocation accepted';
 exception when check_violation then null; end;
 update public.apoderados_vinculados set revocado_at=now(),revocado_por=aprobado_por;
 if private.mx_guardian_link_active('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001') then raise exception 'Revoked link allowed'; end if;
 if (select count(*) from public.apoderados_vinculados where revocado_at is null) <> 0 then raise exception 'Revocation failed'; end if;
end $$;
rollback;
