\set ON_ERROR_STOP on
-- Run after guardian-flow.sql, which applies the base and both invitation migrations.
begin;
\ir guardian-primary-fixture.sql

update public.usuarios set nombre='Apoderado existente' where id=test_id(7);

select set_config('mx.pagos_before',(select jsonb_agg(to_jsonb(p) order by p.id)::text from pagos p),true);
select set_config('mx.campanas_before',(select jsonb_agg(to_jsonb(c) order by c.id)::text from campanas c),true);
select set_config('mx.students_before',(select jsonb_agg(id order by id)::text from miembros_curso),true);

set local role authenticated;
select set_config('request.jwt.claim.sub', test_id(4)::text, true);
select test_assert((select can_invite_primary and not can_invite and primary_state='unassociated' from mx_guardian_manage_details()
  where member_id=test_id(34)), 'imported pupil offers only principal invitation');
select test_assert(not exists(select 1 from mx_guardian_manage_details() where member_id=test_id(35)), 'other school is hidden');
select test_assert(not has_function_privilege('mx_guardian_invite(uuid,text,uuid,text)','execute'), 'browser cannot get the token');

set local role service_role;
do $$
begin
  begin
    perform mx_guardian_invite(test_id(34),'persona7@example.test',test_id(6),'primary');
    raise exception 'Treasurer issued a primary invitation';
  exception when insufficient_privilege then null; end;
  begin
    perform mx_guardian_invite(test_id(34),'persona7@example.test',test_id(4),'secondary');
    raise exception 'Secondary invitation without a principal';
  exception when invalid_parameter_value then null; end;
  begin
    perform mx_guardian_invite(test_id(31),'persona7@example.test',test_id(4),'primary');
    raise exception 'Offered replacement for existing principal';
  exception when invalid_parameter_value then null; end;
end $$;

select mx_guardian_invite(test_id(34),'persona8@example.test',test_id(4),'primary') as cancelled \gset
set local role authenticated;
select test_assert((select invitation_kind='primary' and invitation_state='pending' from mx_guardian_manage_details()
  where member_id=test_id(34)), 'President sees pending primary invitation');
select mx_guardian_cancel(test_id(34),(:'cancelled'::jsonb->>'invitation_id')::uuid);
select test_assert((select invitation_state='cancelled' from mx_guardian_manage_details()
  where member_id=test_id(34)), 'President sees cancelled invitation');
set local role service_role;
select mx_guardian_invite(test_id(34),'persona8@example.test',test_id(4),'primary') as expired \gset
reset role;
update private.mx_guardian_invitations set expires_at = now() - interval '1 second' where id = (:'expired'::jsonb->>'invitation_id')::uuid;
set local role authenticated;
select test_assert((select invitation_state='expired' from mx_guardian_manage_details()
  where member_id=test_id(34)), 'President sees expired invitation');

set local role service_role;
select mx_guardian_invite(test_id(34),'persona8@example.test',test_id(4),'primary')->>'token' as fresh \gset
select mx_guardian_invite(test_id(35),'persona7@example.test',test_id(5),'primary')->>'token' as existing \gset
select set_config('mx.cancelled',:'cancelled'::jsonb->>'token',true);
select set_config('mx.expired',:'expired'::jsonb->>'token',true);
select set_config('mx.fresh',:'fresh',true);
reset role;
update auth.users set email_confirmed_at=null where id=test_id(8);
set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(8)::text,true);
select test_assert((select count(*)=0 from mx_guardian_manage_details()), 'unrelated user has no management data');
do $$
begin
  perform mx_guardian_accept(current_setting('mx.fresh'));
  raise exception 'Unverified account accepted';
exception when insufficient_privilege then null;
end $$;
reset role;
update auth.users set email_confirmed_at=now() where id=test_id(8);
set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(7)::text,true);
do $$
begin
  perform mx_guardian_accept(current_setting('mx.fresh'));
  raise exception 'Wrong verified email accepted';
exception when insufficient_privilege then null;
end $$;
select test_assert(mx_guardian_accept(:'existing')=test_id(35), 'existing account attached to its canonical pupil');
select set_config('request.jwt.claim.sub',test_id(8)::text,true);
do $$
declare token text;
begin
  foreach token in array array[current_setting('mx.expired'),current_setting('mx.cancelled')] loop
    begin
      perform mx_guardian_accept(token);
      raise exception 'Expired or cancelled invitation accepted';
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
select test_assert(mx_guardian_accept(:'fresh')=test_id(34), 'auth-only user attached to original row');
select test_assert((select is_primary from mx_guardian_student_list() where member_id=test_id(34)), 'primary granted canonical student');
select set_config('mx.primary_payments',(mx_guardian_student_overview(test_id(34))->'payments')::text,true);
select test_assert(jsonb_array_length(current_setting('mx.primary_payments')::jsonb)=2,'exact imported payment count');

set local role service_role;
select mx_guardian_invite(test_id(34),'persona7@example.test',test_id(4),'secondary')->>'token' as secondary \gset
set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(7)::text,true);
select test_assert(mx_guardian_accept(:'secondary')=test_id(34), 'secondary invited after primary');
select test_assert((mx_guardian_student_overview(test_id(34))->'payments')::text=current_setting('mx.primary_payments'),
  'both accounts read the exact same imported payments');
select set_config('request.jwt.claim.sub',test_id(4)::text,true);
select mx_guardian_revoke(test_id(34), link_id) from mx_guardian_manage_details() where member_id=test_id(34);
select set_config('request.jwt.claim.sub',test_id(7)::text,true);
select test_assert((select array_agg(member_id)=array[test_id(35)] from mx_guardian_student_list()), 'revocation leaves the other school intact');
select set_config('request.jwt.claim.sub',test_id(8)::text,true);
select test_assert((select is_primary from mx_guardian_student_list() where member_id=test_id(34)), 'revocation preserves principal');
reset role;
select test_assert((select usuario_id=test_id(8) and email='persona8@example.test' and estado='aprobado' and nombre_apoderado is null from miembros_curso where id=test_id(34)),
  'canonical row points to recipient and does not attribute the previous contact name');
select test_assert((select nombre_apoderado='Apoderado existente' from miembros_curso where id=test_id(35)),
  'canonical row shows the verified existing account profile name');
select test_assert((select jsonb_agg(id order by id)::text=current_setting('mx.students_before') from miembros_curso), 'all original member ids preserved');
select test_assert((select jsonb_agg(to_jsonb(p) order by p.id)::text=current_setting('mx.pagos_before') from pagos p), 'all payment columns and ids unchanged');
select test_assert((select jsonb_agg(to_jsonb(c) order by c.id)::text=current_setting('mx.campanas_before') from campanas c), 'all campaign rows unchanged');
rollback;
