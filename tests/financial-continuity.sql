\set ON_ERROR_STOP on
-- Run after financial-continuity-fixture.sql.
create function public.test_assert(p boolean, message text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'ASSERT: %',message; end if; end;
$$;
grant execute on function public.test_assert(boolean,text) to authenticated;
create temp table test_ids (name text primary key, id uuid not null);
grant select,insert on test_ids to authenticated;

select public.test_assert(not has_table_privilege('authenticated','private.mx_financial_openings','SELECT'), 'raw opening read');
select public.test_assert(not has_table_privilege('authenticated','private.mx_financial_allocations','INSERT'), 'raw allocation write');
select public.test_assert(not has_table_privilege('service_role','private.mx_financial_openings','UPDATE'), 'service role raw update');
select public.test_assert(not has_function_privilege('anon','public.mx_continuity_prepare(uuid,uuid,jsonb)','EXECUTE'), 'anon RPC');
select public.test_assert(not has_function_privilege('authenticated','private.mx_continuity_snapshot(uuid)','EXECUTE'), 'private snapshot');

set role authenticated;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000002',false);
do $$
declare c uuid := '10000000-0000-0000-0000-000000000001';
declare req uuid := '80000000-0000-0000-0000-000000000001';
declare payload jsonb := '{
  "cutoff_date":"2025-12-31","opening_cash":1250000,"prior_debt":150000,"student_credit":50000,
  "campaign_plans":[
    {"title":"Gira de estudios","historical_start":"2024-03-01","goal":6000000,"historical_paid":2400000,
     "first_future_due":"2026-03-05","future_count":8,"future_amount":15000,"mandatory":true},
    {"title":"Fondo anterior","historical_start":"2023-05-01","future_count":0,"mandatory":false}
  ]}';
declare x jsonb;
declare x2 jsonb;
declare plan jsonb;
begin
  x := public.mx_continuity_prepare(c, req, payload);
  perform public.test_assert(x->>'state'='draft' and (x->>'confirmed_cash_component')::bigint=0,'draft not cash');
  perform public.test_assert(public.mx_continuity_get(c) is null,'no confirmed opening before approval');
  x2 := public.mx_continuity_prepare(c, req, payload);
  perform public.test_assert(x2->>'opening_id'=x->>'opening_id','idempotent prepare');
  perform public.test_assert((x->>'opening_cash')::bigint=1250000,'cash independent of historical receipts');
  perform public.test_assert((x->>'allocation_count')::integer=0,'no assumed student history');
  select value into plan from jsonb_array_elements(x->'campaign_plans') where value->>'title'='Gira de estudios';
  perform public.test_assert((plan->>'historical_paid')::bigint=2400000 and (plan->>'future_total_per_student')::bigint=120000,'multi-year campaign plan');
  insert into test_ids values ('opening',(x->>'opening_id')::uuid),('plan',(plan->>'plan_id')::uuid);
  begin
    perform public.mx_continuity_confirm(c,(x->>'opening_id')::uuid);
    raise exception 'treasurer must not confirm';
  exception when insufficient_privilege then null; end;
  begin
    perform public.mx_continuity_prepare(c,req,payload||'{"opening_cash":1}'::jsonb);
    raise exception 'request key reused';
  exception when unique_violation then null; end;
  begin
    perform public.mx_continuity_allocate(c,(x->>'opening_id')::uuid,gen_random_uuid(),'[{"member_id":"20000000-0000-0000-0000-000000000008","debt":1}]');
    raise exception 'draft allocation accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.mx_continuity_prepare(c,gen_random_uuid(),payload||'{"opening_cash":1.5}'::jsonb);
    raise exception 'fractional amount accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.mx_continuity_prepare(c,gen_random_uuid(),payload||'{"opening_cash":-1}'::jsonb);
    raise exception 'negative amount accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.mx_continuity_prepare(c,gen_random_uuid(),payload||'{"opening_cash":"1000"}'::jsonb);
    raise exception 'string amount accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.mx_continuity_prepare(c,gen_random_uuid(),payload||'{"opening_cash":1000000000001}'::jsonb);
    raise exception 'unbounded amount accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.mx_continuity_prepare(c,gen_random_uuid(),payload||'{"campaign_plans":[{"title":"Inválida","historical_start":"2024-01-01","first_future_due":"2025-12-01","future_count":1,"future_amount":1000,"mandatory":true}]}'::jsonb);
    raise exception 'overlap with historical cutoff accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.mx_continuity_prepare(c,gen_random_uuid(),payload||'{"campaign_plans":[{"title":"Igual","historical_start":"2024-01-01","future_count":0,"mandatory":true},{"title":"igual","historical_start":"2024-01-01","future_count":0,"mandatory":true}]}'::jsonb);
    raise exception 'duplicate plan accepted';
  exception when unique_violation then null; end;
end;
$$;

-- Unauthorized pending president and another school's president.
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000004',false);
do $$ begin
  perform public.mx_continuity_get('10000000-0000-0000-0000-000000000001');
  raise exception 'pending president got access';
exception when insufficient_privilege then null; end $$;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000003',false);
do $$ begin
  perform public.mx_continuity_confirm('10000000-0000-0000-0000-000000000002',(select id from test_ids where name='opening'));
  raise exception 'cross-course confirmation';
exception when insufficient_privilege then null; end $$;

-- President confirms reviewed draft, once.
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',false);
do $$
declare c uuid := '10000000-0000-0000-0000-000000000001';
declare o uuid := (select id from test_ids where name='opening');
declare x jsonb;
declare x2 jsonb;
begin
  x := public.mx_continuity_confirm(c,o);
  perform public.test_assert(x->>'state'='confirmed' and (x->>'confirmed_cash_component')::bigint=1250000,'one cash component');
  perform public.test_assert((x->>'debt_unassigned')::bigint=150000 and (x->>'credit_unassigned')::bigint=50000,'unassigned amounts not payments');
  x2 := public.mx_continuity_confirm(c,o);
  perform public.test_assert(x=x2,'idempotent confirmation');
  begin
    perform public.mx_continuity_prepare(c,gen_random_uuid(),'{"cutoff_date":"2025-12-31","opening_cash":0}');
    raise exception 'second opening accepted';
  exception when unique_violation then null; end;
  begin
    perform public.mx_continuity_prepare('10000000-0000-0000-0000-000000000003',gen_random_uuid(),'{"cutoff_date":"2025-12-31","opening_cash":10000}');
    raise exception 'native ledger mixed with external opening';
  exception when check_violation then null; end;
  x2 := public.mx_continuity_prepare('10000000-0000-0000-0000-000000000005',gen_random_uuid(),'{"cutoff_date":"2025-12-31","opening_cash":0}');
  insert into test_ids values ('stale_draft',(x2->>'opening_id')::uuid);
end;
$$;

reset role;
select public.test_assert((select count(*)=1 from private.mx_financial_openings where course_id='10000000-0000-0000-0000-000000000001'),'failed drafts rolled back');
select public.test_assert((select count(*)=0 from public.miembros_curso where curso_id='10000000-0000-0000-0000-000000000001' and rol='apoderado'),'no phantom students');
select public.test_assert((select count(*)=1 from public.pagos),'existing payments unchanged');
select public.test_assert((select count(*)=1 from public.campanas),'no generated campaigns');
insert into public.campanas values ('40000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000005','Movimiento posterior al borrador');

-- Approved guardians register later, no names required up front.
insert into public.miembros_curso values
 ('20000000-0000-0000-0000-000000000011','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000011','apoderado','aprobado','Alumno Uno'),
 ('20000000-0000-0000-0000-000000000012','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000012','apoderado','aprobado','Alumno Dos'),
 ('20000000-0000-0000-0000-000000000013','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000013','apoderado','pendiente','Alumno Pendiente'),
 ('20000000-0000-0000-0000-000000000014','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000014','apoderado','aprobado','Alumno Tres');

set role authenticated;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',false);
do $$ begin
  perform public.mx_continuity_confirm('10000000-0000-0000-0000-000000000005',(select id from test_ids where name='stale_draft'));
  raise exception 'stale draft confirmed despite native activity';
exception when check_violation then null; end $$;

select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000002',false);
do $$
declare c uuid := '10000000-0000-0000-0000-000000000001';
declare o uuid := (select id from test_ids where name='opening');
declare p uuid := (select id from test_ids where name='plan');
declare req uuid := gen_random_uuid();
declare rows jsonb := jsonb_build_array(
  jsonb_build_object('member_id','20000000-0000-0000-0000-000000000011','plan_id',p,'historical_paid',100000,'debt',25000,'credit',0),
  jsonb_build_object('member_id','20000000-0000-0000-0000-000000000012','plan_id',p,'historical_paid',100000,'debt',25000,'credit',10000));
declare x jsonb;
begin
  x := public.mx_continuity_allocate(c,o,req,rows);
  perform public.test_assert((x->>'allocation_count')::integer=2,'bulk allocated only explicit members');
  perform public.test_assert((x->>'debt_unassigned')::bigint=100000 and (x->>'credit_unassigned')::bigint=40000,'course historical totals reconciled');
  perform public.test_assert((x->>'confirmed_cash_component')::bigint=1250000,'allocation not cash');
  perform public.test_assert(public.mx_continuity_allocate(c,o,req,rows)=x,'batch retry idempotent');
  perform public.test_assert(jsonb_array_length(public.mx_continuity_allocations(c,o,null,1))=1,'auditable paginated records');
  perform public.test_assert(public.mx_continuity_allocations(c,o,null,2)->0->>'actor_role'='tesorero','audit actor role');
  begin
    perform public.mx_continuity_allocate(c,o,gen_random_uuid(),rows);
    raise exception 'same allocation twice';
  exception when unique_violation then null; end;
  begin
    perform public.mx_continuity_allocate(c,o,req,'[{"member_id":"20000000-0000-0000-0000-000000000014","debt":1}]');
    raise exception 'changed replay accepted';
  exception when unique_violation then null; end;
  begin
    perform public.mx_continuity_allocate(c,o,gen_random_uuid(),jsonb_build_array(
      jsonb_build_object('member_id','20000000-0000-0000-0000-000000000014','debt',10),
      jsonb_build_object('member_id','20000000-0000-0000-0000-000000000008','debt',10)));
    raise exception 'cross-course mixed batch accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.mx_continuity_allocate(c,o,gen_random_uuid(),'[{"member_id":"20000000-0000-0000-0000-000000000013","debt":10}]');
    raise exception 'pending student accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.mx_continuity_allocate(c,o,gen_random_uuid(),'[{"member_id":"20000000-0000-0000-0000-000000000014","debt":100001}]');
    raise exception 'debt over ceiling accepted';
  exception when check_violation then null; end;
  begin
    perform public.mx_continuity_allocate(c,o,gen_random_uuid(),jsonb_build_array(
      jsonb_build_object('member_id','20000000-0000-0000-0000-000000000014','plan_id',p,'historical_paid',2200001)));
    raise exception 'historical paid over ceiling accepted';
  exception when check_violation then null; end;
  perform public.test_assert(public.mx_continuity_get(c)=x,'failed batches leave no partial records');
end;
$$;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000011',false);
do $$ begin
  perform public.mx_continuity_allocations('10000000-0000-0000-0000-000000000001',(select id from test_ids where name='opening'),null,200);
  raise exception 'guardian read private allocations';
exception when insufficient_privilege then null; end $$;
reset role;

select public.test_assert((select count(*)=2 from private.mx_financial_allocations),'only successful batch persisted');
select public.test_assert((select count(*)=1 from private.mx_financial_allocation_batches),'no partial batch');
select public.test_assert((select count(*)=1 and sum(monto_pagado)=15000 from public.pagos),'legacy payment unchanged');
select public.test_assert((select count(*)=1 and sum(monto)=5000 from public.gastos),'legacy expenses unchanged');
select public.test_assert((select count(*)=1 from public.rendiciones),'legacy renditions unchanged');
select public.test_assert((select count(*)=2 from public.campanas),'legacy campaigns unchanged');

-- Unknown totals are not silently converted to zero.
set role authenticated;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000003',false);
do $$
declare c uuid := '10000000-0000-0000-0000-000000000002';
declare x jsonb;
begin
  x := public.mx_continuity_prepare(c,gen_random_uuid(),'{"cutoff_date":"2025-12-31","opening_cash":0}');
  x := public.mx_continuity_confirm(c,(x->>'opening_id')::uuid);
  perform public.test_assert(x->'prior_debt'='null'::jsonb and x->'debt_unassigned'='null'::jsonb,'unknown different from zero');
end;
$$;
reset role;
\echo FINANCIAL_CONTINUITY_CORE_OK
