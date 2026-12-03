\set ON_ERROR_STOP on
begin;
update pagos set metodo_pago='webpay', comprobante_url='private-proof' where id=test_id(61);
insert into curso_pizarron_posts values (test_id(71),test_id(21),'Aviso del pizarrón',true),
  (test_id(72),test_id(22),'Otro curso',true),(test_id(74),test_id(21),'Archivado',false);
insert into curso_pizarron_colaboraciones values (test_id(73),test_id(21),test_id(71)),(test_id(75),test_id(21),test_id(74));
set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(1)::text,true);
select set_config('mx.primary',mx_guardian_dashboard_payments(test_id(31))::text,true);
set local role service_role;
select mx_guardian_invite(test_id(31),'persona7@example.test',test_id(4))->>'token' as shared \gset
set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(7)::text,true);
select mx_guardian_accept(:'shared');
select test_assert((select count(*)=1 and bool_and(not is_primary and course_key='curso-1')
  from mx_guardian_dashboard_students()), 'secondary resolves the canonical course and student');
select test_assert(mx_guardian_dashboard_payments(test_id(31))::text=current_setting('mx.primary'), 'primary and secondary receive the same payment facts');
select test_assert(not (mx_guardian_dashboard_payments(test_id(31))->0 ? 'comprobante_url'), 'bank document is private');
select test_assert((select count(*)=0 from cursos), 'linked account cannot read enrollment codes directly');
select test_assert((select count(*)=0 from pagos), 'no direct secondary access to financial rows');
select test_assert((select count(*)=1 from campanas), 'course campaigns readable only in active linked class');
select test_assert((select count(*)=1 from avisos_curso), 'only visible and current notices exposed');
select test_assert((select count(*)=1 from curso_pizarron_posts), 'board exposed only in linked class');
select test_assert((select count(*)=1 from curso_pizarron_colaboraciones), 'board collaborations exposed in linked class');
select test_assert((select count(*)=2 and bool_and(contenido not like '%dato sensible%') from get_my_published_reports(test_id(21))),
  'published reports omit private student-level inputs');
do $$
begin
  perform mx_guardian_dashboard_payments(test_id(32));
  raise exception 'Cross-student access allowed';
exception when insufficient_privilege then null;
end $$;
select set_config('request.jwt.claim.sub',test_id(4)::text,true);
select mx_guardian_revoke(test_id(31),link_id) from mx_guardian_manage_list() where member_id=test_id(31);
select set_config('request.jwt.claim.sub',test_id(7)::text,true);
select test_assert((select count(*)=0 from mx_guardian_dashboard_students()), 'revoked row disappears');
select test_assert((select count(*)=0 from curso_pizarron_posts), 'revocation removes board access');
do $$
begin
  perform mx_guardian_dashboard_payments(test_id(31));
  raise exception 'Revoked dashboard access allowed';
exception when insufficient_privilege then null;
end $$;
rollback;
