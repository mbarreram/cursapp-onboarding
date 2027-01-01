\set ON_ERROR_STOP on
\if :{?convert_legacy}
\else
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
\endif
create schema net;
create table net.test_requests(id bigint generated always as identity, url text, body jsonb);
create function net.http_post(url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds integer) returns bigint language sql as $$insert into net.test_requests(url,body) values($1,$2) returning id$$;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
grant usage on schema auth to anon,authenticated,service_role;
create table auth.users(id uuid primary key,email text,encrypted_password text,email_confirmed_at timestamptz,banned_until timestamptz);
create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),factor_id uuid,aal text,not_after timestamptz);
create table auth.mfa_factors(id uuid primary key,user_id uuid references auth.users(id),status text,factor_type text,created_at timestamptz default clock_timestamp());
create table auth.mfa_amr_claims(session_id uuid references auth.sessions(id),authentication_method text,updated_at timestamptz);
create table public.admin_users(user_id uuid primary key references auth.users(id),role text not null default 'admin',active boolean not null default true,created_at timestamptz default now(),updated_at timestamptz default now());
alter table public.admin_users enable row level security;
create policy self_read on public.admin_users for select to authenticated using(user_id=auth.uid());
grant select,insert,update,delete on public.admin_users to authenticated;
create function public.is_admin() returns boolean language sql stable security definer as $$select exists(select 1 from public.admin_users where user_id=auth.uid() and active)$$;
create table public.agentes(id uuid primary key,email text,estado text);
create table public.agent_school_assignments(agent_id uuid references public.agentes(id),colegio_id uuid,active boolean);
insert into auth.users values
('00000000-0000-0000-0000-000000000001','old@example.invalid','old-fp',now(),null),
('00000000-0000-0000-0000-000000000002','owner@example.invalid','owner-fp',now(),null),
('00000000-0000-0000-0000-000000000003','staff@example.invalid','staff-fp',now(),null),
('00000000-0000-0000-0000-000000000004','other@example.invalid','other-fp',now(),null),
('00000000-0000-0000-0000-000000000005','agent@example.invalid','agent-fp',now(),null);
insert into public.admin_users(user_id) values('00000000-0000-0000-0000-000000000001');
\if :{?convert_legacy}
insert into public.admin_users(user_id) values('00000000-0000-0000-0000-000000000002');
\endif
insert into auth.mfa_factors values
('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002','verified','totp'),
('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000003','verified','totp'),
('10000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000002','verified','totp'),
('10000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000005','verified','totp'),
('10000000-0000-0000-0000-000000000006','00000000-0000-0000-0000-000000000002','verified','phone');
insert into auth.sessions values
('20000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001',null,'aal1',null),
('20000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','aal2',null),
('20000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000003','aal2',null),
('20000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000004','aal2',null),
('20000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000005','aal2',null),
('20000000-0000-0000-0000-000000000006','00000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000006','aal2',null);
insert into auth.mfa_amr_claims select id,'totp',now() from auth.sessions where aal='aal2';
insert into public.agentes values('30000000-0000-0000-0000-000000000005','agent@example.invalid','activo');
insert into public.agent_school_assignments values('30000000-0000-0000-0000-000000000005','40000000-0000-0000-0000-000000000001',true);
\ir ../supabase/migrations/20261231130000_super_admin_security_core.sql
create function public.assert_test(ok boolean,msg text) returns void language plpgsql as $$begin if ok is not true then raise exception 'FAILED: %',msg; end if; raise notice 'PASS: %',msg;end$$;
create function public.test_identity(n text,level text,session_n text) returns void language plpgsql as $$begin perform set_config('request.jwt.claims',jsonb_build_object('sub','00000000-0000-0000-0000-00000000000'||n,'aal',level,'session_id','20000000-0000-0000-0000-00000000000'||session_n)::text,false);end$$;
create function public.expect_denied(q text,msg text) returns void language plpgsql as $$begin
  begin execute q; exception when insufficient_privilege or unique_violation or invalid_parameter_value then raise notice 'PASS: %',msg; return; end;
  raise exception 'EXPECTED DENIAL: %',msg;
end$$;
create temp table tokens(k text primary key,v text);
grant all on tokens to authenticated,service_role;
set role authenticated;
select test_identity('1','aal1','1');
select assert_test(is_admin(),'legacy remains before cutover');
select expect_denied($$select mx_admin_issue_owner('x@example.invalid','y@example.invalid')$$,'ordinary account cannot bootstrap');
select expect_denied($$select * from private.mx_admin_principals$$,'private principals inaccessible');
select expect_denied($$update public.admin_users set role='super_admin'$$,'no direct privilege elevation');
select expect_denied($$select admin_security_api.queue_owner('x@example.invalid','y@example.invalid','abcdefghijklmnopqrst')$$,'browser cannot queue owner');
select expect_denied($$select mx_admin_claim_owner_mail('x')$$,'browser cannot claim delivery');
reset role;
insert into tokens select 'request',admin_security_api.queue_owner('owner@example.invalid','rescue@example.invalid','abcdefghijklmnopqrst')->>'request_id';
select assert_test((select body->>'action' from net.test_requests where id=(select v::bigint from tokens where k='request'))='bootstrap_delivery','initial mail queued privately');
insert into tokens select 'owner',body->>'token' from net.test_requests where id=(select v::bigint from tokens where k='request');
set role service_role;
select expect_denied($$select admin_security_api.queue_owner('x@example.invalid','y@example.invalid','abcdefghijklmnopqrst')$$,'only database operator can queue owner');
select assert_test(mx_admin_claim_owner_mail((select v from tokens where k='owner'))->>'email'='owner@example.invalid','mail is bound to target');
select expect_denied($$select mx_admin_claim_owner_mail((select v from tokens where k='owner'))$$,'cannot claim mail twice');
select assert_test(mx_admin_finish_owner_mail((select v from tokens where k='owner'),true),'mail acceptance recorded');
select assert_test(not mx_admin_finish_owner_mail((select v from tokens where k='owner'),true),'cannot record acceptance twice');
reset role;
set role authenticated;
select test_identity('4','aal1','4');
select expect_denied($$select mx_admin_claim((select v from tokens where k='owner'))$$,'invite bound to verified primary email');
select test_identity('2','aal1','2');
select assert_test(mx_admin_claim((select v from tokens where k='owner'))->>'role'='super_admin','claim correct account');
\if :{?convert_legacy}
select assert_test(is_admin() and mx_admin_status()->>'role'='legacy_admin' and not (mx_admin_status()->>'authorized')::boolean,'legacy retains existing access only until owner proof');
\else
select assert_test(not is_admin(),'claim is not privilege');
\endif
select expect_denied($$select mx_admin_issue_recovery('00000000-0000-0000-0000-000000000002',null)$$,'browser cannot obtain code');
reset role;
set role service_role;
insert into tokens select 'owner-code',mx_admin_issue_recovery('00000000-0000-0000-0000-000000000002',(select v from tokens where k='owner'))->>'code';
select expect_denied($$select mx_admin_issue_recovery('00000000-0000-0000-0000-000000000002',(select v from tokens where k='owner'))$$,'recovery rate limit');
reset role;
set role authenticated;
select assert_test(not mx_admin_verify_recovery((select v from tokens where k='owner-code')),'AAL1 cannot verify rescue');
select expect_denied($$select mx_admin_activate((select v from tokens where k='owner'))$$,'AAL1 cannot activate');
select test_identity('2','aal2','6');
select assert_test(not mx_admin_verify_recovery((select v from tokens where k='owner-code')),'phone MFA cannot verify rescue');
select expect_denied($$select mx_admin_activate((select v from tokens where k='owner'))$$,'phone MFA cannot activate');
select test_identity('2','aal2','2');
select assert_test(not mx_admin_verify_recovery('wrong'),'bad rescue code denied');
select assert_test(mx_admin_verify_recovery((select v from tokens where k='owner-code')),'rescue verified with TOTP');
select test_identity('2','aal2','4');
select expect_denied($$select mx_admin_activate((select v from tokens where k='owner'))$$,'rescue cannot transfer to another session or TOTP');
select test_identity('2','aal2','2');
select assert_test((mx_admin_activate((select v from tokens where k='owner'))->>'active')::boolean,'owner activated with both proofs');
select assert_test(is_admin(),'owner global admin');
select assert_test(mx_admin_status()->>'factor_id'='10000000-0000-0000-0000-000000000002','activation pins exact TOTP factor');
select test_identity('2','aal2','4');
select assert_test(not is_admin(),'another TOTP on same account cannot grant administrative access');
select expect_denied($$select mx_admin_cutover()$$,'other TOTP cannot cut over');
select test_identity('2','aal2','2');

select assert_test((select count(*) from admin_users where user_id=auth.uid() and role='super_admin' and active)=1,'single original admin identity promoted');
select expect_denied($$select mx_admin_issue_delegate('old@example.invalid','rescue@example.invalid','soporte',null)$$,'legacy global administrator cannot receive delegated privilege');
select expect_denied($$select mx_admin_activate((select v from tokens where k='owner'))$$,'invite replay denied');
select assert_test(not mx_admin_verify_recovery((select v from tokens where k='owner-code')),'rescue replay denied');
select expect_denied($$select mx_admin_issue_delegate('x@example.invalid','y@example.invalid','super_admin',null)$$,'cannot mint second owner');
insert into tokens select 'staff',mx_admin_issue_delegate('staff@example.invalid','staffrescue@example.invalid','soporte',null)->>'token';
insert into tokens select 'agent',mx_admin_issue_delegate('agent@example.invalid','agentrescue@example.invalid','agente','30000000-0000-0000-0000-000000000005')->>'token';
reset role;
set role service_role;
select expect_denied($$select mx_admin_issue_owner('new@example.invalid','rescue2@example.invalid')$$,'no second bootstrap');
insert into tokens select 'staff-code',mx_admin_issue_recovery('00000000-0000-0000-0000-000000000003',(select v from tokens where k='staff'))->>'code';
insert into tokens select 'agent-code',mx_admin_issue_recovery('00000000-0000-0000-0000-000000000005',(select v from tokens where k='agent'))->>'code';
reset role;
set role authenticated;
select test_identity('3','aal2','3');
select assert_test(mx_admin_verify_recovery((select v from tokens where k='staff-code')),'support rescue verified');
select assert_test((mx_admin_activate((select v from tokens where k='staff'))->>'active')::boolean,'support activated');
select assert_test(not is_admin(),'support no global admin');
select assert_test(mx_admin_has_capability('support'),'support only');
select assert_test(not mx_admin_has_capability('finance_read'),'support no finance');
select expect_denied($$select mx_admin_list_delegates()$$,'support no manage access');
select test_identity('5','aal2','5');
select assert_test(mx_admin_verify_recovery((select v from tokens where k='agent-code')),'agent rescue verified');
select assert_test((mx_admin_activate((select v from tokens where k='agent'))->>'active')::boolean,'agent activated');
select assert_test(mx_admin_has_capability('agent_school','40000000-0000-0000-0000-000000000001'),'agent assigned school');
select assert_test(not mx_admin_has_capability('agent_school','40000000-0000-0000-0000-000000000002'),'agent other school denied');
select assert_test(not is_admin(),'agent no global admin');
select test_identity('2','aal2','2');
select assert_test(mx_admin_revoke_delegate('00000000-0000-0000-0000-000000000003'),'revoke support');
select test_identity('3','aal2','3');
select assert_test(not mx_admin_has_capability('support'),'revocation immediate');
select test_identity('2','aal1','2');
select assert_test(not is_admin(),'owner AAL1 denied');
select assert_test((select count(*) from admin_users)=0,'direct row policy enforces MFA');
reset role;
update auth.users set encrypted_password='changed-fp' where id='00000000-0000-0000-0000-000000000002';
update private.mx_admin_recovery_challenges set sent_at=now()-interval '61 seconds' where user_id='00000000-0000-0000-0000-000000000002';
set role authenticated;
select test_identity('2','aal2','2');
select assert_test(not is_admin(),'direct password change disables access');
select expect_denied($$select mx_admin_rebind_password()$$,'new rescue proof required');
reset role;
set role service_role;
insert into tokens select 'new-code',mx_admin_issue_recovery('00000000-0000-0000-0000-000000000002',null)->>'code';
reset role;
set role authenticated;
select assert_test(mx_admin_verify_recovery((select v from tokens where k='new-code')),'new rescue verified');
select assert_test(mx_admin_rebind_password(),'password reactivation');
select assert_test(is_admin(),'owner restored');
reset role;
update auth.mfa_amr_claims set updated_at=now()-interval '6 minutes' where session_id='20000000-0000-0000-0000-000000000002';
set role authenticated;
select expect_denied($$select mx_admin_cutover()$$,'cutover requires recent OTP');
reset role;
update auth.mfa_amr_claims set updated_at=now() where session_id='20000000-0000-0000-0000-000000000002';
set role authenticated;
select assert_test(mx_admin_cutover(),'explicit cutover with fresh OTP');
select test_identity('1','aal1','1');
select assert_test(not is_admin(),'old administrator denied after cutover');
reset role;
select assert_test((select count(*) from auth.users)=5,'all identities preserved');
delete from auth.mfa_amr_claims where session_id='20000000-0000-0000-0000-000000000002';
delete from auth.sessions where id='20000000-0000-0000-0000-000000000002';
set role authenticated;
select test_identity('2','aal2','2');
select assert_test(not is_admin(),'revoked session denied despite JWT');
reset role;
update auth.mfa_factors set status='unverified' where id='10000000-0000-0000-0000-000000000002';
set role authenticated;
select assert_test(not (mx_admin_status()->>'factor_available')::boolean,'missing or removed factor fails closed');

reset role;
-- Lost-device recovery: only the platform operator may open a case, and
-- no path may authorize a pre-existing alternative factor.
set role authenticated;
select test_identity('2','aal2','4');
select expect_denied($$select admin_security_api.open_factor_recovery('00000000-0000-0000-0000-000000000002','CASE-0001')$$,'owner cannot self-authorize emergency recovery');
select expect_denied($$select mx_admin_complete_factor_recovery()$$,'no emergency recovery without operator');
reset role;
set role service_role;
select expect_denied($$select admin_security_api.open_factor_recovery('00000000-0000-0000-0000-000000000002','CASE-0001')$$,'service role cannot open emergency recovery');
reset role;
select admin_security_api.open_factor_recovery('00000000-0000-0000-0000-000000000002','CASE-0001');
set role authenticated;
select assert_test((mx_admin_status()->>'factor_recovery_pending')::boolean and not (mx_admin_status()->>'factor_recovery_ready')::boolean,'operator opened; old device must be removed first');
select assert_test(not is_admin(),'emergency request blocks global access');
reset role;
delete from auth.mfa_factors where id='10000000-0000-0000-0000-000000000002';
set role authenticated;
select assert_test((mx_admin_status()->>'factor_recovery_ready')::boolean,'operator removed lost factor');
select expect_denied($$select mx_admin_complete_factor_recovery()$$,'preexisting alternate factor blocked');
reset role;
update private.mx_admin_factor_recoveries set expires_at=clock_timestamp()-interval '1 second' where completed_at is null;
set role authenticated;
select assert_test((mx_admin_status()->>'factor_recovery_pending')::boolean and not (mx_admin_status()->>'factor_recovery_ready')::boolean,'expired recovery fails closed');
reset role;
select admin_security_api.open_factor_recovery('00000000-0000-0000-0000-000000000002','CASE-0002');
insert into auth.mfa_factors(id,user_id,status,factor_type) values('10000000-0000-0000-0000-000000000007','00000000-0000-0000-0000-000000000002','verified','totp');
insert into auth.sessions values('20000000-0000-0000-0000-000000000007','00000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000007','aal2',null);
insert into auth.mfa_amr_claims values('20000000-0000-0000-0000-000000000007','totp',clock_timestamp());
set role authenticated;
select test_identity('2','aal2','7');
select assert_test(not is_admin(),'new factor alone gives no access');
select expect_denied($$select mx_admin_complete_factor_recovery()$$,'new factor needs fresh rescue proof');
reset role;
set role service_role;
insert into tokens select 'rotate-code',mx_admin_issue_recovery('00000000-0000-0000-0000-000000000002',null)->>'code';
reset role;
set role authenticated;
select assert_test(mx_admin_verify_recovery((select v from tokens where k='rotate-code')),'fresh rescue verified with new factor');
select expect_denied($$select mx_admin_rebind_password()$$,'password path cannot bypass recovery');
select assert_test(mx_admin_complete_factor_recovery(),'complete emergency rotation');
select assert_test(is_admin(),'new factor restored administrative access');
select expect_denied($$select mx_admin_complete_factor_recovery()$$,'emergency rotation cannot replay');
select test_identity('2','aal2','4');
select assert_test(not is_admin(),'other previously enrolled device still denied');
reset role;
select assert_test((select count(*) from private.mx_admin_factor_recoveries where completed_at is not null)=1,'completion audit preserved');
select assert_test((select count(*) from private.mx_admin_factor_recoveries where superseded_at is not null)=1,'expired request preserved in audit');
select 'ADMIN SECURITY TESTS PASSED' as result;
