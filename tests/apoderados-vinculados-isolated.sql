\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create role service_role bypassrls;
create table public.usuarios(id uuid primary key);
create table public.miembros_curso(id uuid primary key);
\ir apoderados-vinculados-schema.sql
insert into public.usuarios values ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
insert into public.miembros_curso values ('00000000-0000-0000-0000-000000000003');
insert into public.apoderados_vinculados(miembro_id,usuario_id,aprobado_por) values ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002');
do $$
begin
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
 if (select count(*) from public.apoderados_vinculados where revocado_at is null) <> 0 then raise exception 'Revocation failed'; end if;
end $$;
rollback;
