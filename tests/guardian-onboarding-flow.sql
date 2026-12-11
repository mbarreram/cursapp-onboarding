\set ON_ERROR_STOP on
begin;
\ir guardian-primary-fixture.sql
-- A directiva account already represents another student in another school.
update miembros_curso set usuario_id=test_id(5) where id=test_id(33);
select set_config('mx.ledger',(select jsonb_agg(to_jsonb(p) order by id)::text from pagos p),true);
select set_config('mx.campaigns',(select jsonb_agg(to_jsonb(c) order by id)::text from campanas c),true);
select set_config('mx.members',(select jsonb_agg(to_jsonb(m) order by id)::text from miembros_curso m where id<>test_id(34)),true);

set local role service_role;
select mx_guardian_invite(test_id(34),'persona8@example.test',test_id(4),'primary')->>'token' as signup \gset
select mx_guardian_invite(test_id(31),'persona5@example.test',test_id(4),'secondary')->>'token' as mixed \gset
select mx_guardian_invite(test_id(32),'persona7@example.test',test_id(4),'secondary')->>'token' as expired \gset
reset role;
update private.mx_guardian_invitations set expires_at=clock_timestamp()-interval '1 second' where member_id=test_id(32);
update auth.users set created_at=clock_timestamp() where id=test_id(8);
set local role anon;
select test_assert(mx_guardian_invitation_preview(:'signup') = jsonb_build_object(
  'email','persona8@example.test','kind','primary','student_name','Matías Sintético Importado',
  'course_name','Curso 1','school_name','Colegio 1','needs_profile',false), 'only invitation context is disclosed');
select test_assert(mx_guardian_invitation_preview(repeat('0',64)) is null, 'unknown token is private');
select test_assert(mx_guardian_invitation_preview(:'expired') is null, 'expired token is private');
select test_assert(not has_function_privilege('mx_guardian_onboard_accept(text,text,text,boolean,boolean,text)','execute'),
  'anonymous registration cannot link a student');

set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(8)::text,true);
select test_assert((mx_guardian_invitation_preview(:'signup')->>'needs_profile')::boolean, 'verified new account can complete profile');
select set_config('mx.signup', :'signup', true);
do $$
begin
  begin
    perform mx_guardian_onboard_accept(current_setting('mx.signup'),'Apoderada Sintética','+56 912345678',true,false,'test');
    raise exception 'missing consent was accepted';
  exception when invalid_parameter_value then null;
  end;
end
$$;
select test_assert(mx_guardian_onboard_accept(:'signup','Apoderada Sintética','+56 912345678',true,true,'test') = test_id(34),
  'new account links canonical imported pupil');
select test_assert(mx_guardian_invitation_preview(:'signup') is null, 'used token cannot be reused or previewed');

select set_config('request.jwt.claim.sub',test_id(5)::text,true);
select test_assert(not (mx_guardian_invitation_preview(:'mixed')->>'needs_profile')::boolean, 'existing account keeps personal profile');
select test_assert(mx_guardian_accept(:'mixed')=test_id(31), 'existing account accepts secondary role');
select test_assert((select count(*)=2 and count(distinct course_id)=2 and count(*) filter(where is_primary)=1
  from mx_guardian_dashboard_students()), 'existing principal role and new secondary link coexist');
reset role;
select test_assert((select nombre='Apoderada Sintética' and telefono='+56 912345678' from usuarios where id=test_id(8)),
  'personal data persisted to the standard profile');
select test_assert((select count(*)=1 and bool_and(terminos_aceptados and privacidad_aceptada and not mercado_aceptado)
  from consentimientos_usuario where usuario_id=test_id(8)), 'standard consent recorded');
select test_assert((select jsonb_agg(to_jsonb(p) order by id)::text=current_setting('mx.ledger') from pagos p), 'ledger identical');
select test_assert((select jsonb_agg(to_jsonb(c) order by id)::text=current_setting('mx.campaigns') from campanas c), 'campaigns identical');
select test_assert((select jsonb_agg(to_jsonb(m) order by id)::text=current_setting('mx.members') from miembros_curso m where id<>test_id(34)),
  'all existing memberships and directiva roles identical');
rollback;
