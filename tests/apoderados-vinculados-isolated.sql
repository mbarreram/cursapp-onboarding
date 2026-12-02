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
-- Three students in three distinct courses, two guardians with asymmetric access.
alter table public.miembros_curso add column curso_id uuid;
update public.miembros_curso set curso_id='00000000-0000-0000-0000-000000000101';
insert into public.miembros_curso(id,curso_id) values
 ('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000102'),
 ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000103');
update public.apoderados_vinculados set revocado_at=null,revocado_por=null;
insert into public.apoderados_vinculados(miembro_id,usuario_id,aprobado_por)
select m.id,u.id,'00000000-0000-0000-0000-000000000002'::uuid
from public.miembros_curso m cross join public.usuarios u
where not (m.id='00000000-0000-0000-0000-000000000005' and u.id='00000000-0000-0000-0000-000000000002')
on conflict do nothing;
do $multi$
declare a uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000002';
begin
 if (select count(*) from public.miembros_curso where private.mx_guardian_link_active(id,a))<>3 then raise exception 'Guardian A must access three students'; end if;
 if (select count(*) from public.miembros_curso where private.mx_guardian_link_active(id,b))<>2 then raise exception 'Guardian B must access only two students'; end if;
 update public.apoderados_vinculados set revocado_at=now(),revocado_por=b where usuario_id=a and miembro_id='00000000-0000-0000-0000-000000000003';
 if (select count(*) from public.miembros_curso where private.mx_guardian_link_active(id,a))<>2 then raise exception 'Revocation must affect only one student'; end if;
 if (select count(*) from public.miembros_curso where private.mx_guardian_link_active(id,b))<>2 then raise exception 'Other guardian access changed'; end if;
 if (select count(*) from public.miembros_curso)<>3 then raise exception 'Student duplicated'; end if;
end $multi$;

\ir apoderados-vinculados-invitations.sql
insert into public.apoderados_vinculados_invitaciones(miembro_id,email_destino,token_hash,creado_por)
values ('00000000-0000-0000-0000-000000000003','test@example.invalid',decode(repeat('ab',32),'hex'),'00000000-0000-0000-0000-000000000002');
do $invite$
begin
 if has_table_privilege('authenticated','public.apoderados_vinculados_invitaciones','SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('anon','public.apoderados_vinculados_invitaciones','SELECT,INSERT,UPDATE,DELETE') then raise exception 'Invitation exposed'; end if;
 begin
 insert into public.apoderados_vinculados_invitaciones(miembro_id,email_destino,token_hash,creado_por)
 select miembro_id,email_destino,token_hash,creado_por from public.apoderados_vinculados_invitaciones;
 raise exception 'Duplicate token accepted';
 exception when unique_violation then null; end;
 begin
 update public.apoderados_vinculados_invitaciones set aceptado_at=vence_at,aceptado_por=creado_por;
 raise exception 'Expired acceptance allowed';
 exception when check_violation then null; end;
 update public.apoderados_vinculados_invitaciones set aceptado_at=now(),aceptado_por=creado_por;
 begin
 update public.apoderados_vinculados_invitaciones set cancelado_at=now();
 raise exception 'Accepted invitation cancelled';
 exception when check_violation then null; end;
end $invite$;
rollback;
