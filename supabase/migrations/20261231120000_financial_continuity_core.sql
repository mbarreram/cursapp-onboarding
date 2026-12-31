-- Candidate: external opening and historical reconciliation only.
-- Do not deploy until the existing cash/report/campaign consumers are integrated.
-- No writes to cursos, miembros_curso, campanas, pagos, gastos or rendiciones.
begin;

create schema if not exists private;
create schema continuity_api;
revoke all on schema continuity_api from public, anon, authenticated, service_role;
grant usage on schema continuity_api to authenticated;

create table private.mx_financial_openings (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.cursos(id) on delete restrict,
  request_id uuid not null,
  cutoff_date date not null,
  opening_cash bigint not null check (opening_cash between 0 and 1000000000000),
  prior_debt bigint check (prior_debt between 0 and 1000000000000),
  student_credit bigint check (student_credit between 0 and 1000000000000),
  payload jsonb not null,
  prepared_by uuid not null,
  prepared_as text not null check (prepared_as in ('presidente','tesorero')),
  prepared_at timestamptz not null default clock_timestamp(),
  confirmed_by uuid,
  confirmed_at timestamptz,
  unique (course_id, request_id),
  check ((confirmed_at is null) = (confirmed_by is null))
);
-- Exactly one external opening EVER per course. Subsequent years must carry
-- an internally calculated closing balance, not a second external injection.
create unique index mx_financial_one_opening
  on private.mx_financial_openings(course_id) where confirmed_at is not null;

create table private.mx_financial_campaign_plans (
  id uuid primary key default gen_random_uuid(),
  opening_id uuid not null references private.mx_financial_openings(id) on delete restrict,
  title text not null check (length(btrim(title)) between 1 and 160),
  historical_start date not null,
  goal bigint check (goal between 0 and 1000000000000),
  historical_paid bigint check (historical_paid between 0 and 1000000000000),
  first_future_due date,
  future_count integer not null check (future_count between 0 and 120),
  future_amount bigint check (future_amount between 1 and 1000000000000),
  mandatory boolean not null,
  unique (opening_id, id),
  check ((future_count = 0 and first_future_due is null and future_amount is null)
     or (future_count > 0 and first_future_due is not null and future_amount is not null))
);

create unique index mx_financial_plan_title on private.mx_financial_campaign_plans
  (opening_id, lower(btrim(title)));

create table private.mx_financial_allocation_batches (
  id uuid primary key default gen_random_uuid(),
  opening_id uuid not null references private.mx_financial_openings(id) on delete restrict,
  request_id uuid not null,
  payload jsonb not null,
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('presidente','tesorero')),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (opening_id, request_id),
  unique (opening_id, id)
);

create table private.mx_financial_allocations (
  id uuid primary key default gen_random_uuid(),
  opening_id uuid not null references private.mx_financial_openings(id) on delete restrict,
  batch_id uuid not null,
  member_id uuid not null references public.miembros_curso(id) on delete restrict,
  plan_id uuid,
  debt bigint check (debt between 0 and 1000000000000),
  credit bigint check (credit between 0 and 1000000000000),
  historical_paid bigint check (historical_paid between 0 and 1000000000000),
  foreign key (opening_id, batch_id)
    references private.mx_financial_allocation_batches(opening_id, id) on delete restrict,
  foreign key (opening_id, plan_id)
    references private.mx_financial_campaign_plans(opening_id, id) on delete restrict,
  unique nulls not distinct (opening_id, member_id, plan_id),
  check (debt is not null or credit is not null or historical_paid is not null),
  check (plan_id is not null or historical_paid is null)
);
create index mx_financial_allocations_member on private.mx_financial_allocations(member_id);
create index mx_financial_allocations_plan on private.mx_financial_allocations(opening_id, plan_id);

alter table private.mx_financial_openings enable row level security;
alter table private.mx_financial_campaign_plans enable row level security;
alter table private.mx_financial_allocation_batches enable row level security;
alter table private.mx_financial_allocations enable row level security;
revoke all on private.mx_financial_openings, private.mx_financial_campaign_plans,
  private.mx_financial_allocation_batches, private.mx_financial_allocations
from public, anon, authenticated, service_role;

-- Explicit approved membership, never a client-supplied role or a linked guardian.
create function private.mx_continuity_role(p_course uuid, p_president_only boolean)
returns text language plpgsql set search_path = '' as $$
declare actor_role text;
begin
  select m.rol into actor_role
    from public.miembros_curso m
   where m.curso_id = p_course and m.usuario_id = auth.uid()
     and m.estado = 'aprobado'
     and (m.rol = 'presidente' or (not p_president_only and m.rol = 'tesorero'))
   order by case when m.rol = 'presidente' then 0 else 1 end, m.id
   limit 1 for share;
  if actor_role is null then
    raise exception 'No autorizado para esta operación del curso.' using errcode = '42501';
  end if;
  return actor_role;
end;
$$;

-- JSON is checked on the server: integer CLP only, no float rounding, booleans,
-- strings, negatives, unlimited amounts or unrecognized fields.
create function private.mx_continuity_amount(p_value jsonb, p_required boolean)
returns bigint language plpgsql immutable set search_path = '' as $$
declare amount bigint;
begin
  if p_value is null or p_value = 'null'::jsonb then
    if p_required then
      raise exception 'Monto requerido.' using errcode = '22023';
    end if;
    return null;
  end if;
  if jsonb_typeof(p_value) <> 'number' or p_value::text !~ '^[0-9]{1,13}$' then
    raise exception 'Los montos deben ser pesos chilenos enteros no negativos.' using errcode = '22023';
  end if;
  amount := p_value::text::bigint;
  if amount > 1000000000000 then
    raise exception 'Monto fuera de rango.' using errcode = '22023';
  end if;
  return amount;
end;
$$;

create function private.mx_continuity_date(p_value jsonb)
returns date language plpgsql immutable set search_path = '' as $$
declare value_text text;
declare parsed date;
begin
  if p_value is null or p_value = 'null'::jsonb then return null; end if;
  value_text := p_value #>> '{}';
  if jsonb_typeof(p_value) <> 'string' or value_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'Fecha inválida.' using errcode = '22023';
  end if;
  parsed := value_text::date;
  if parsed < date '1900-01-01' or parsed > date '2199-12-31' then
    raise exception 'Fecha fuera de rango.' using errcode = '22023';
  end if;
  return parsed;
end;
$$;

-- Distinguish known zero from unknown. This is *not* the available cash
-- balance of the current app: it is a single opening component.
create function private.mx_continuity_snapshot(p_opening uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'opening_id', o.id, 'course_id', o.course_id, 'cutoff_date', o.cutoff_date,
    'effective_from', o.cutoff_date + 1,
    'state', case when o.confirmed_at is null then 'draft' else 'confirmed' end,
    'opening_cash', o.opening_cash,
    'confirmed_cash_component', case when o.confirmed_at is not null then o.opening_cash else 0 end,
    'prior_debt', o.prior_debt, 'student_credit', o.student_credit,
    'debt_assigned', totals.debt, 'credit_assigned', totals.credit,
    'debt_unassigned', o.prior_debt - totals.debt,
    'credit_unassigned', o.student_credit - totals.credit,
    'prepared_by', o.prepared_by, 'prepared_as', o.prepared_as, 'prepared_at', o.prepared_at,
    'confirmed_by', o.confirmed_by, 'confirmed_at', o.confirmed_at,
    'campaign_plans', coalesce((
      select jsonb_agg(jsonb_build_object(
        'plan_id', p.id, 'title', p.title, 'historical_start', p.historical_start,
        'goal', p.goal, 'historical_paid', p.historical_paid,
        'historical_paid_assigned', pa.paid,
        'historical_paid_unassigned', p.historical_paid - pa.paid,
        'first_future_due', p.first_future_due, 'future_count', p.future_count,
        'future_amount', p.future_amount,
        'future_total_per_student', coalesce(p.future_amount * p.future_count, 0),
        'mandatory', p.mandatory
      ) order by p.title, p.id)
      from private.mx_financial_campaign_plans p
      cross join lateral (select coalesce(sum(a.historical_paid),0) paid
        from private.mx_financial_allocations a where a.opening_id = o.id and a.plan_id = p.id) pa
      where p.opening_id = o.id
    ), '[]'::jsonb),
    'allocation_count', totals.count
  )
  from private.mx_financial_openings o
  cross join lateral (
    select coalesce(sum(a.debt),0) debt, coalesce(sum(a.credit),0) credit, count(*) count
    from private.mx_financial_allocations a where a.opening_id = o.id
  ) totals
  where o.id = p_opening;
$$;

-- New external onboarding only. For existing MiCursoX books, use the future
-- native year-close operation; disallow mixing external balance with the ledger.
create function private.mx_continuity_require_external_course(p_course uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform 1 from public.cursos c where c.id = p_course for update;
  if not found then raise exception 'Curso inexistente.' using errcode = '22023'; end if;
  if exists (select 1 from public.pagos where curso_id = p_course)
     or exists (select 1 from public.gastos where curso_id = p_course)
     or exists (select 1 from public.rendiciones where curso_id = p_course)
     or exists (select 1 from public.campanas where curso_id = p_course) then
    raise exception 'Este curso ya tiene registros financieros en MiCursoX; requiere cierre interno, no apertura externa.' using errcode = '23514';
  end if;
end;
$$;

create function continuity_api.prepare(p_course uuid, p_request uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor_role text := private.mx_continuity_role(p_course, false);
  existing private.mx_financial_openings%rowtype;
  opening uuid;
  cutoff date;
  plans jsonb;
  plan jsonb;
  historical_start date;
  first_due date;
  installment_count bigint;
  installment_amount bigint;
begin
  if p_request is null or jsonb_typeof(p_payload) is distinct from 'object'
     or (p_payload - array['cutoff_date','opening_cash','prior_debt','student_credit','campaign_plans']) <> '{}'::jsonb
     or octet_length(p_payload::text) > 200000 then
    raise exception 'Solicitud de apertura inválida.' using errcode = '22023';
  end if;

  -- Course lock also serializes separate draft requests and confirmation.
  perform 1 from public.cursos c where c.id = p_course for update;
  select * into existing from private.mx_financial_openings
    where course_id = p_course and request_id = p_request;
  if found then
    if existing.payload <> p_payload then
      raise exception 'La clave de solicitud ya fue usada con otros datos.' using errcode = '23505';
    end if;
    return private.mx_continuity_snapshot(existing.id);
  end if;
  if exists (select 1 from private.mx_financial_openings where course_id=p_course and confirmed_at is not null) then
    raise exception 'El curso ya tiene una apertura confirmada.' using errcode = '23505';
  end if;
  perform private.mx_continuity_require_external_course(p_course);
  cutoff := private.mx_continuity_date(p_payload->'cutoff_date');
  if cutoff is null or cutoff > (statement_timestamp() at time zone 'America/Santiago')::date then
    raise exception 'La fecha de corte debe ser hoy o anterior.' using errcode = '22023';
  end if;
  plans := coalesce(p_payload->'campaign_plans','[]'::jsonb);
  if jsonb_typeof(plans) is distinct from 'array' then
    raise exception 'Las campañas deben ser una lista.' using errcode = '22023';
  end if;
  if jsonb_array_length(plans) > 100 then
    raise exception 'Demasiadas campañas en una apertura.' using errcode = '22023';
  end if;
  insert into private.mx_financial_openings(course_id, request_id, cutoff_date, opening_cash,
      prior_debt, student_credit, payload, prepared_by, prepared_as)
  values (p_course, p_request, cutoff, private.mx_continuity_amount(p_payload->'opening_cash', true),
      private.mx_continuity_amount(p_payload->'prior_debt', false),
      private.mx_continuity_amount(p_payload->'student_credit', false), p_payload, auth.uid(), actor_role)
  returning id into opening;
  for plan in select value from jsonb_array_elements(plans) loop
    if jsonb_typeof(plan) is distinct from 'object'
       or (plan - array['title','historical_start','goal','historical_paid','first_future_due','future_count','future_amount','mandatory']) <> '{}'::jsonb
       or jsonb_typeof(plan->'title') is distinct from 'string'
       or jsonb_typeof(plan->'mandatory') is distinct from 'boolean'
       or length(btrim(plan->>'title')) not between 1 and 160 then
      raise exception 'Datos de campaña inválidos.' using errcode = '22023';
    end if;
    historical_start := private.mx_continuity_date(plan->'historical_start');
    first_due := private.mx_continuity_date(plan->'first_future_due');
    installment_count := private.mx_continuity_amount(plan->'future_count', true);
    installment_amount := private.mx_continuity_amount(plan->'future_amount', false);
    if historical_start is null or historical_start > cutoff
       or installment_count > 120
       or (installment_count = 0 and (first_due is not null or installment_amount is not null))
       or (installment_count > 0 and (first_due is null or first_due <= cutoff
         or installment_amount is null or installment_amount = 0)) then
      raise exception 'La planificación futura debe comenzar después del corte.' using errcode = '22023';
    end if;
    insert into private.mx_financial_campaign_plans(opening_id, title, historical_start, goal,
      historical_paid, first_future_due, future_count, future_amount, mandatory)
    values (opening, btrim(plan->>'title'), historical_start,
      private.mx_continuity_amount(plan->'goal', false),
      private.mx_continuity_amount(plan->'historical_paid', false),
      first_due, installment_count::integer, installment_amount, (plan->>'mandatory')::boolean);
  end loop;
  return private.mx_continuity_snapshot(opening);
end;
$$;

create function continuity_api.confirm(p_course uuid, p_opening uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor_role text := private.mx_continuity_role(p_course, true);
declare opening private.mx_financial_openings%rowtype;
begin
  perform 1 from public.cursos c where c.id=p_course for update;
  select * into opening from private.mx_financial_openings
    where id=p_opening and course_id=p_course for update;
  if not found then raise exception 'Apertura no disponible.' using errcode = '42501'; end if;
  if opening.confirmed_at is not null then
    return private.mx_continuity_snapshot(opening.id);
  end if;
  if exists (select 1 from private.mx_financial_openings where course_id=p_course and confirmed_at is not null) then
    raise exception 'El curso ya tiene una apertura confirmada.' using errcode = '23505';
  end if;
  perform private.mx_continuity_require_external_course(p_course);
  update private.mx_financial_openings
    set confirmed_by=auth.uid(), confirmed_at=clock_timestamp()
    where id=opening.id;
  return private.mx_continuity_snapshot(opening.id);
end;
$$;

-- Record explicit student allocations in one atomic batch. No student is assumed
-- paid or indebted. Known course/plan totals are ceilings. Null means unknown.
-- Confirmed opening and allocations never change; correction/reversal workflow
-- must be implemented as audited events before production activation.
create function continuity_api.allocate(p_course uuid, p_opening uuid, p_request uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor_role text := private.mx_continuity_role(p_course, false);
  opening private.mx_financial_openings%rowtype;
  existing private.mx_financial_allocation_batches%rowtype;
  batch uuid;
  item jsonb;
  member uuid;
  plan uuid;
  debt bigint;
  credit bigint;
  paid bigint;
begin
  if p_request is null or jsonb_typeof(p_rows) is distinct from 'array'
     or octet_length(p_rows::text) > 200000 then
    raise exception 'Lote inválido.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 500 then
    raise exception 'El lote debe contener de 1 a 500 registros.' using errcode = '22023';
  end if;
  -- Single lock serializes all bulk allocations, including ceiling checks.
  select * into opening from private.mx_financial_openings
    where id=p_opening and course_id=p_course and confirmed_at is not null for update;
  if not found then raise exception 'Apertura confirmada no disponible.' using errcode = '42501'; end if;
  select * into existing from private.mx_financial_allocation_batches
    where opening_id=p_opening and request_id=p_request;
  if found then
    if existing.payload <> p_rows then
      raise exception 'La clave de lote ya fue usada con otros datos.' using errcode = '23505';
    end if;
    return private.mx_continuity_snapshot(opening.id);
  end if;
  insert into private.mx_financial_allocation_batches(opening_id,request_id,payload,actor_id,actor_role)
    values (p_opening,p_request,p_rows,auth.uid(),actor_role) returning id into batch;

  for item in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(item) is distinct from 'object'
       or (item - array['member_id','plan_id','debt','credit','historical_paid']) <> '{}'::jsonb
       or jsonb_typeof(item->'member_id') is distinct from 'string' then
      raise exception 'Registro de alumno inválido.' using errcode = '22023';
    end if;
    member := (item->>'member_id')::uuid;
    plan := (item->>'plan_id')::uuid;
    perform 1 from public.miembros_curso m
      where m.id=member and m.curso_id=p_course and m.rol='apoderado'
        and m.estado='aprobado' and m.usuario_id is not null and nullif(btrim(m.nombre_alumno),'') is not null
      for share;
    if not found then
      raise exception 'Alumno no aprobado o ajeno al curso.' using errcode = '42501';
    end if;
    if plan is not null and not exists (select 1 from private.mx_financial_campaign_plans
      where id=plan and opening_id=p_opening) then
      raise exception 'Campaña no pertenece a esta apertura.' using errcode = '42501';
    end if;
    debt := private.mx_continuity_amount(item->'debt', false);
    credit := private.mx_continuity_amount(item->'credit', false);
    paid := private.mx_continuity_amount(item->'historical_paid', false);
    if (debt is null and credit is null and paid is null) or (paid is not null and plan is null) then
      raise exception 'Indica un importe explícito; el pago histórico requiere campaña.' using errcode = '22023';
    end if;
    insert into private.mx_financial_allocations(opening_id,batch_id,member_id,plan_id,debt,credit,historical_paid)
      values (p_opening,batch,member,plan,debt,credit,paid);
  end loop;
  if exists (
    select 1 from (select coalesce(sum(a.debt),0) debt, coalesce(sum(a.credit),0) credit
      from private.mx_financial_allocations a where a.opening_id=p_opening) t
    where (opening.prior_debt is not null and t.debt>opening.prior_debt)
       or (opening.student_credit is not null and t.credit>opening.student_credit)
  ) or exists (
    select 1 from private.mx_financial_campaign_plans p
    join private.mx_financial_allocations a on a.plan_id=p.id and a.opening_id=p.opening_id
    where p.opening_id=p_opening and p.historical_paid is not null
    group by p.id,p.historical_paid having sum(a.historical_paid)>p.historical_paid
  ) then
    raise exception 'El lote supera los totales históricos declarados.' using errcode = '23514';
  end if;
  return private.mx_continuity_snapshot(opening.id);
end;
$$;

create function continuity_api.get_confirmed(p_course uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor_role text := private.mx_continuity_role(p_course, false);
declare opening uuid;
begin
  select id into opening from private.mx_financial_openings where course_id=p_course and confirmed_at is not null;
  return case when opening is null then null else private.mx_continuity_snapshot(opening) end;
end;
$$;

-- Review the actual historical assignments and attribution without exposing the
-- tables or names/emails of students. Cursor pagination by immutable row ID.
create function continuity_api.allocations(p_course uuid, p_opening uuid, p_after uuid, p_limit integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor_role text := private.mx_continuity_role(p_course, false);
begin
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Límite de consulta inválido.' using errcode = '22023';
  end if;
  if not exists (select 1 from private.mx_financial_openings
    where id=p_opening and course_id=p_course and confirmed_at is not null) then
    raise exception 'Apertura confirmada no disponible.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.id) from (
      select a.id, a.member_id, a.plan_id, a.debt, a.credit, a.historical_paid,
        b.actor_id, b.actor_role, b.recorded_at, b.request_id
      from private.mx_financial_allocations a
      join private.mx_financial_allocation_batches b on b.id=a.batch_id and b.opening_id=a.opening_id
      where a.opening_id=p_opening and (p_after is null or a.id>p_after)
      order by a.id limit p_limit
    ) x
  ),'[]'::jsonb);
end;
$$;

-- Follow existing guardian_api convention: the exposed public wrappers are
-- SECURITY INVOKER; privileged implementation lives in a non-exposed schema.
create function public.mx_continuity_prepare(p_course uuid,p_request uuid,p_payload jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select continuity_api.prepare(p_course,p_request,p_payload);
$$;
create function public.mx_continuity_confirm(p_course uuid,p_opening uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select continuity_api.confirm(p_course,p_opening);
$$;
create function public.mx_continuity_allocate(p_course uuid,p_opening uuid,p_request uuid,p_rows jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select continuity_api.allocate(p_course,p_opening,p_request,p_rows);
$$;
create function public.mx_continuity_get(p_course uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select continuity_api.get_confirmed(p_course);
$$;

create function public.mx_continuity_allocations(p_course uuid,p_opening uuid,p_after uuid,p_limit integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select continuity_api.allocations(p_course,p_opening,p_after,p_limit);
$$;

revoke all on function private.mx_continuity_role(uuid,boolean),
  private.mx_continuity_amount(jsonb,boolean), private.mx_continuity_date(jsonb),
  private.mx_continuity_snapshot(uuid), private.mx_continuity_require_external_course(uuid)
  from public, anon, authenticated, service_role;
revoke all on all functions in schema continuity_api from public, anon, authenticated, service_role;
grant execute on function continuity_api.prepare(uuid,uuid,jsonb), continuity_api.confirm(uuid,uuid),
  continuity_api.allocate(uuid,uuid,uuid,jsonb), continuity_api.get_confirmed(uuid), continuity_api.allocations(uuid,uuid,uuid,integer) to authenticated;
revoke all on function public.mx_continuity_prepare(uuid,uuid,jsonb), public.mx_continuity_confirm(uuid,uuid),
  public.mx_continuity_allocate(uuid,uuid,uuid,jsonb), public.mx_continuity_get(uuid), public.mx_continuity_allocations(uuid,uuid,uuid,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.mx_continuity_prepare(uuid,uuid,jsonb), public.mx_continuity_confirm(uuid,uuid),
  public.mx_continuity_allocate(uuid,uuid,uuid,jsonb), public.mx_continuity_get(uuid), public.mx_continuity_allocations(uuid,uuid,uuid,integer) to authenticated;

commit;
