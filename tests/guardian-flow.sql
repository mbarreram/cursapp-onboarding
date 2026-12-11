\set ON_ERROR_STOP on
\ir guardian-flow-fixture.sql
\ir ../supabase/migrations/20260715141353_fix_authenticated_login_rls.sql
\ir ../supabase/migrations/20260717173000_fix_payment_roles_and_notifications.sql
\ir ../supabase/migrations/20261203123559_apoderados_vinculados.sql
\ir ../supabase/migrations/20261203131058_apoderado_principal_importado.sql
\ir ../supabase/migrations/20261203202616_contexto_dashboard_apoderado.sql
\ir ../supabase/migrations/20261211130000_onboarding_invitacion_individual.sql
begin;

set local role authenticated;
select set_config('request.jwt.claim.sub', test_id(4)::text, true);
select test_assert((select count(*)=2 from mx_guardian_manage_list()), 'president sees only their schools');
select test_assert((select count(*)=2 from pagos), 'president keeps payment reading');
select test_assert(not has_function_privilege('public.mx_guardian_invite(uuid,text,uuid)','execute'),
  'president cannot obtain raw invitation tokens');
set local role service_role;
do $$
begin
  perform mx_guardian_invite(test_id(33),'persona7@example.test',test_id(4));
  raise exception 'President invited someone from another school';
exception when insufficient_privilege then null;
end $$;
select mx_guardian_invite(test_id(31),' PERSONA7@EXAMPLE.TEST ',test_id(4))->>'token' as invitation_one \gset
select mx_guardian_invite(test_id(32),'persona8@example.test',test_id(4))->>'token' as invitation_two \gset
select set_config('mx.invitation_one', :'invitation_one', true);
select set_config('mx.invitation_two', :'invitation_two', true);
select mx_guardian_invite(test_id(33),'persona7@example.test',test_id(5))->>'token' as invitation_three \gset

set local role anon;
select test_assert(not has_function_privilege('public.mx_guardian_accept(text)','execute'), 'anon denied acceptance');
select test_assert(not has_function_privilege('public.mx_guardian_student_overview(uuid)','execute'), 'anon denied dashboard');
set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(9)::text,true);
do $$
begin
  perform mx_guardian_accept(current_setting('mx.invitation_one'));
  raise exception 'Unverified email accepted';
exception when insufficient_privilege then null;
end $$;
select set_config('request.jwt.claim.sub',test_id(8)::text,true);
do $$
begin
  perform mx_guardian_accept(current_setting('mx.invitation_one'));
  raise exception 'Wrong recipient accepted';
exception when insufficient_privilege then null;
end $$;
select test_assert(mx_guardian_accept(:'invitation_two')=test_id(32), 'accept on an auth-only account');
select test_assert((select count(*)=1 from mx_guardian_student_list()), 'auth-only account sees one student');

select set_config('request.jwt.claim.sub',test_id(7)::text,true);
select test_assert(mx_guardian_accept(:'invitation_one')=test_id(31), 'accept on an existing account');
select test_assert(mx_guardian_accept(:'invitation_three')=test_id(33), 'same account accepts a link in another school');
select test_assert((select count(*)=2 from mx_guardian_student_list()), 'two students across different schools');
select test_assert((select count(*)=0 from pagos), 'linked user has no direct payment access');
select test_assert((select count(*)=0 from mx_guardian_manage_list()), 'guardian cannot manage links');
select test_assert(not has_table_privilege('private.mx_guardian_links','select'), 'link table stays private');
do $$
begin
  perform mx_guardian_accept(current_setting('mx.invitation_one'));
  raise exception 'Invitation replay succeeded';
exception when insufficient_privilege then null;
end $$;
do $$
begin
  perform mx_guardian_student_overview(test_id(32));
  raise exception 'Another student was visible';
exception when insufficient_privilege then null;
end $$;
select set_config('mx.linked_overview',mx_guardian_student_overview(test_id(31))::text,true);
select test_assert(jsonb_array_length(current_setting('mx.linked_overview')::jsonb->'notices')=1,'only visible current notices');
select test_assert(jsonb_array_length(current_setting('mx.linked_overview')::jsonb->'reports')=2,'only published reports');
select test_assert(current_setting('mx.linked_overview') not like '%dato sensible%', 'published report excludes student details');
select test_assert(jsonb_path_exists(current_setting('mx.linked_overview')::jsonb,'$.reports[*] ? (@.income == 1000)'), 'text report totals parsed');
select mx_guardian_notification_read(test_id(31), (mx_guardian_student_overview(test_id(31))->'notifications'->0->>'event_id'));
select test_assert((mx_guardian_student_overview(test_id(31))->'notifications'->0->>'read')::boolean, 'notification read persisted');

select set_config('request.jwt.claim.sub',test_id(1)::text,true);
select test_assert((mx_guardian_student_overview(test_id(31))->'payments') =
  (current_setting('mx.linked_overview')::jsonb->'payments'), 'identical canonical payment IDs, amounts and states');
select test_assert(not (mx_guardian_student_overview(test_id(31))->'notifications'->0->>'read')::boolean,
  'notification reading is per account');
select test_assert((select count(*)=1 from pagos), 'primary guardian keeps existing payment access');

select set_config('request.jwt.claim.sub',test_id(6)::text,true);
select test_assert((select count(*)=1 from pagos), 'treasurer retains payments');
select test_assert((select count(*)=0 from mx_guardian_manage_list()), 'treasurer cannot manage guardian links');
update pagos set estado='pendiente',monto_pagado=0 where id=test_id(61);
update pagos set estado='pagado',monto_pagado=1000 where id=test_id(61);
select test_assert((select count(*)=1 from pagos where id=test_id(61) and estado='pagado'), 'treasurer can reconcile');

select set_config('request.jwt.claim.sub',test_id(4)::text,true);
select link_id as active_link from mx_guardian_manage_list() where member_id=test_id(31) \gset
select mx_guardian_revoke(test_id(31), :'active_link');
set local role service_role;
select mx_guardian_invite(test_id(31),'persona7@example.test',test_id(4))->>'token' as cancelled_token \gset
set local role authenticated;
select invitation_id as cancelled_id from mx_guardian_manage_list() where member_id=test_id(31) \gset
select mx_guardian_cancel(test_id(31), :'cancelled_id');
set local role service_role;
select mx_guardian_invite(test_id(31),'persona7@example.test',test_id(4))->>'token' as expired_token \gset
reset role;
update private.mx_guardian_invitations set expires_at = now()-interval '1 hour'
where token_hash = sha256(convert_to(:'expired_token','UTF8'));
select set_config('mx.cancelled_token', :'cancelled_token', true);
select set_config('mx.expired_token', :'expired_token', true);
set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(7)::text,true);
select test_assert((select count(*)=1 and bool_and(member_id=test_id(33)) from mx_guardian_student_list()),
  'revocation affects only the selected student');
do $$
begin
  begin
    perform mx_guardian_accept(current_setting('mx.cancelled_token'));
    raise exception 'Cancelled invitation accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform mx_guardian_accept(current_setting('mx.expired_token'));
    raise exception 'Expired invitation accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform mx_guardian_student_overview(test_id(31));
    raise exception 'Revoked account still has access';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub',test_id(1)::text,true);
select test_assert((select count(*)=1 from mx_guardian_student_list()), 'primary unaffected by revocation');
select set_config('request.jwt.claim.sub',test_id(8)::text,true);
select test_assert((select count(*)=1 from mx_guardian_student_list()), 'other family unaffected');
reset role;
select test_assert((select count(*)=3 from miembros_curso where rol='apoderado'), 'no duplicate students');
select test_assert((select count(*)=3 and sum(monto_pagado)=1000 and sum(monto)=6000 from pagos),
  'no duplicate obligations, payments or collections');
rollback;
