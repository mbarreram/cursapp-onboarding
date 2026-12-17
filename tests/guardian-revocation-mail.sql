\set ON_ERROR_STOP on
\ir ../supabase/migrations/20261217150324_guardian_revocation_mail.sql
begin;
select set_config('mx.mail_ledger',(select jsonb_agg(to_jsonb(p) order by id)::text from pagos p),true);
select test_assert((select count(*)=0 from private.mx_guardian_revocation_mail), 'no old revocations queued');

set local role service_role;
select mx_guardian_invite(test_id(31),'persona7@example.test',test_id(4),'secondary')->>'token' as first_invite \gset
select mx_guardian_invite(test_id(33),'persona7@example.test',test_id(5),'secondary')->>'token' as second_invite \gset
set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(7)::text,true);
select test_assert(mx_guardian_accept(:'first_invite')=test_id(31),'linked first student');
select test_assert(mx_guardian_accept(:'second_invite')=test_id(33),'linked second school');
select set_config('request.jwt.claim.sub',test_id(4)::text,true);
select link_id as revoke_link from mx_guardian_manage_list() where member_id=test_id(31) \gset
select set_config('mx.mail_link',:'revoke_link',true);
select test_assert(not has_function_privilege('public.mx_guardian_claim_revocation_mail(text)','execute'),'authenticated cannot claim mail');
select test_assert(not has_function_privilege('public.mx_guardian_finish_revocation_mail(text,text,text,text)','execute'),'authenticated cannot mark mail');
select set_config('request.jwt.claim.sub',test_id(6)::text,true);
do $$ begin
  begin
    perform mx_guardian_revoke(test_id(31),current_setting('mx.mail_link')::uuid);
    raise exception 'Treasurer revoked the link';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
select test_assert((select count(*)=0 from private.mx_guardian_revocation_mail),'denial creates no notification');
set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(4)::text,true);
select mx_guardian_revoke(test_id(31),:'revoke_link');
do $$ begin
  begin
    perform mx_guardian_revoke(test_id(31),current_setting('mx.mail_link')::uuid);
    raise exception 'revoked twice';
  exception when invalid_parameter_value then null; end;
end $$;
reset role;
select test_assert((select count(*)=1 and bool_and(recipient_email='persona7@example.test' and status='pending'
  and school_name='Colegio 1' and course_name='Curso 1') from private.mx_guardian_revocation_mail),
  'one email for verified revoked account and exact context');

set local role authenticated;
select set_config('request.jwt.claim.sub',test_id(7)::text,true);
select test_assert((select count(*)=1 and bool_and(member_id=test_id(33)) from mx_guardian_student_list()),
  'other school survives');
select set_config('request.jwt.claim.sub',test_id(1)::text,true);
select test_assert((select count(*)=1 from mx_guardian_student_list()), 'primary survives');
reset role;
select token as first_token from private.mx_guardian_reserve_revocation_mail(10) \gset
select test_assert((select count(*)=0 from private.mx_guardian_reserve_revocation_mail(10)), 'reservation exclusive');
set local role service_role;
select test_assert(mx_guardian_claim_revocation_mail(repeat('0',64)) is null,'wrong token cannot claim');
select test_assert((mx_guardian_claim_revocation_mail(:'first_token')->>'recipient_email')='persona7@example.test','claim verified recipient');
select test_assert(mx_guardian_claim_revocation_mail(:'first_token') is null,'token single use');
select test_assert(mx_guardian_finish_revocation_mail(:'first_token','retry',null,'http_503'),'network error recorded');
reset role;
select test_assert((select status='pending' and attempts=1 and last_error='http_503' from private.mx_guardian_revocation_mail), 'retry retained');
select test_assert((select revoked_at is not null from private.mx_guardian_links where id=:'revoke_link'::uuid), 'email failure never restores access');
update private.mx_guardian_revocation_mail set next_attempt_at=clock_timestamp();
select token as second_token from private.mx_guardian_reserve_revocation_mail(10) \gset
select test_assert(:'first_token'<>:'second_token','retry has new claim token');
set local role service_role;
select test_assert((mx_guardian_claim_revocation_mail(:'second_token')->>'event_id')=:'revoke_link','same event identity for retry');
select test_assert(mx_guardian_finish_revocation_mail(:'second_token','accepted','synthetic-mail-1',null),'provider acceptance saved');
select test_assert(not mx_guardian_finish_revocation_mail(:'second_token','accepted','synthetic-mail-2',null),'cannot finish twice');
reset role;
select test_assert((select status='accepted' and attempts=2 and accepted_at is not null and provider_id='synthetic-mail-1' from private.mx_guardian_revocation_mail), 'accepted state retained');
select test_assert((select count(*)=0 from private.mx_guardian_reserve_revocation_mail(10)), 'no resend after acceptance');
select test_assert((select jsonb_agg(to_jsonb(p) order by id)::text=current_setting('mx.mail_ledger') from pagos p), 'financial ledger unchanged');
rollback;
