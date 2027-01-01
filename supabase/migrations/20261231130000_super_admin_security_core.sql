-- Candidate. Do not apply until Auth TOTP MFA, mail, UI and full admin API
-- inventory have been tested. No existing administrator or account is deleted.
begin;
create schema if not exists private;
create schema admin_security_api;
revoke all on schema admin_security_api from public, anon, authenticated, service_role;
grant usage on schema admin_security_api to authenticated,service_role;

create table private.mx_admin_transition (
  singleton boolean primary key default true check(singleton),
  completed_at timestamptz, completed_by uuid,
  check((completed_at is null)=(completed_by is null))
);
insert into private.mx_admin_transition(singleton) values(true);

create table private.mx_admin_principals (
  user_id uuid primary key references auth.users(id) on delete restrict,
  role text not null check(role in ('super_admin','operaciones','finanzas','soporte','agente')),
  primary_email text not null,
  recovery_email text not null,
  factor_id uuid not null,
  password_fingerprint bytea not null check(octet_length(password_fingerprint)=32),
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  agent_id uuid references public.agentes(id) on delete restrict,
  check((role='agente')=(agent_id is not null)),
  check(primary_email<>recovery_email)
);
create unique index mx_admin_single_owner on private.mx_admin_principals(role) where role='super_admin' and active;

create table private.mx_admin_invitations (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  primary_email text not null,
  recovery_email text not null,
  role text not null check(role in ('super_admin','operaciones','finanzas','soporte','agente')),
  agent_id uuid references public.agentes(id) on delete restrict,
  issued_by uuid,
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default(clock_timestamp()+interval '48 hours'),
  claimed_by uuid,
  accepted_at timestamptz,
  cancelled_at timestamptz,
  bootstrap_mail_claimed_at timestamptz,
  bootstrap_mail_finished_at timestamptz,
  bootstrap_mail_accepted boolean,
  check((role='agente')=(agent_id is not null)),
  check(primary_email<>recovery_email),
  check(accepted_at is null or (claimed_by is not null and cancelled_at is null))
);
create unique index mx_admin_invited_email on private.mx_admin_invitations(primary_email)
  where accepted_at is null and cancelled_at is null;

create table private.mx_admin_recovery_challenges (
  user_id uuid primary key references auth.users(id) on delete restrict,
  invitation_id uuid references private.mx_admin_invitations(id) on delete restrict,
  token_hash bytea not null check(octet_length(token_hash)=32),
  password_fingerprint bytea not null,
  sent_at timestamptz not null,
  expires_at timestamptz not null,
  hour_start timestamptz not null,
  send_count int not null check(send_count between 1 and 5),
  failures int not null default 0 check(failures between 0 and 5),
  verified_at timestamptz,
  verified_session_id uuid,
  verified_factor_id uuid,
  consumed_at timestamptz
);
-- Operator-approved lost-device recovery. Open requests fail closed even after
-- expiry, until explicitly restarted by the platform operator or completed.
create table private.mx_admin_factor_recoveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references private.mx_admin_principals(user_id) on delete restrict,
  previous_factor_id uuid not null,
  case_ref text not null check(length(case_ref) between 8 and 100),
  opened_at timestamptz not null,
  expires_at timestamptz not null,
  completed_at timestamptz,
  replacement_factor_id uuid,
  superseded_at timestamptz,
  check((completed_at is null)=(replacement_factor_id is null)),
  check(completed_at is null or superseded_at is null)
);
create unique index mx_admin_factor_recovery_open on private.mx_admin_factor_recoveries(user_id)
  where completed_at is null and superseded_at is null;
alter table private.mx_admin_factor_recoveries enable row level security;
revoke all on private.mx_admin_factor_recoveries from public,anon,authenticated,service_role;

create table private.mx_admin_security_events (
  id bigint generated always as identity primary key,
  actor_id uuid,
  subject_id uuid,
  event_type text not null,
  created_at timestamptz not null default clock_timestamp(),
  invitation_id uuid
);
alter table private.mx_admin_transition enable row level security;
alter table private.mx_admin_principals enable row level security;
alter table private.mx_admin_invitations enable row level security;
alter table private.mx_admin_recovery_challenges enable row level security;
alter table private.mx_admin_security_events enable row level security;
revoke all on private.mx_admin_transition,private.mx_admin_principals,private.mx_admin_invitations,
 private.mx_admin_recovery_challenges,private.mx_admin_security_events from public,anon,authenticated,service_role;
revoke all on sequence private.mx_admin_security_events_id_seq from public,anon,authenticated,service_role;

create function private.mx_admin_hash(p_value text)
returns bytea language sql immutable strict set search_path='' as $$
  select sha256(convert_to(p_value,'UTF8'));
$$;
-- No JWT metadata-based role, no client-supplied identity, and no secret
-- returned by this helper. AAL2 must be backed by the live Auth session and the
-- verified TOTP factor. The initial activation pins the live session's
-- exact factor UUID. A later factor cannot replace it implicitly.
create function private.mx_admin_totp_factor(p_recent boolean default false)
returns uuid language sql stable security definer set search_path='' as $$
  select f.id from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id
    where auth.jwt()->>'aal'='aal2'
      and s.id::text=auth.jwt()->>'session_id' and s.user_id=auth.uid()
      and s.aal::text='aal2' and (s.not_after is null or s.not_after>statement_timestamp())
      and f.status::text='verified' and f.factor_type::text='totp'
      and (not p_recent or exists (
        select 1 from auth.mfa_amr_claims a where a.session_id=s.id
          and a.authentication_method in ('totp','mfa/totp')
          and a.updated_at>=statement_timestamp()-interval '5 minutes'
      ));
$$;
create function private.mx_admin_principal_valid(p_recent boolean default false)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from private.mx_admin_principals a join auth.users u on u.id=a.user_id
    where a.user_id=auth.uid() and a.active and u.email_confirmed_at is not null
      and lower(u.email)=a.primary_email
      and (u.banned_until is null or u.banned_until<=statement_timestamp())
      and a.password_fingerprint=private.mx_admin_hash(nullif(u.encrypted_password,''))
      and a.factor_id=private.mx_admin_totp_factor(p_recent)
      and not exists(select 1 from private.mx_admin_factor_recoveries r
        where r.user_id=a.user_id and r.completed_at is null and r.superseded_at is null)
  );
$$;
create function private.mx_admin_owner(p_recent boolean default false)
returns boolean language sql stable security definer set search_path='' as $$
  select private.mx_admin_principal_valid(p_recent) and exists(
    select 1 from private.mx_admin_principals a where a.user_id=auth.uid() and a.role='super_admin' and a.active);
$$;

-- Preserve the historic global permission until the new owner explicitly cuts
-- over. Delegated roles NEVER receive a row in admin_users; their capabilities
-- may be consumed only by individually scoped future APIs.
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path='' as $$
  select (private.mx_admin_owner(false) and exists(
    select 1 from public.admin_users a where a.user_id=auth.uid() and a.role='super_admin' and a.active))
    or (not exists(select 1 from private.mx_admin_transition where completed_at is not null)
      and exists(select 1 from public.admin_users a where a.user_id=auth.uid() and a.active and a.role='admin'));
$$;
revoke all on function public.is_admin() from public,anon;
grant execute on function public.is_admin() to authenticated;
-- Covers legacy policies referencing admin_users directly rather than is_admin().
create policy mx_admin_users_mfa_gate on public.admin_users as restrictive for select to authenticated
  using (user_id=auth.uid() and public.is_admin());
revoke insert,update,delete,truncate on public.admin_users from public,anon,authenticated;

create function private.mx_admin_new_invitation(p_email text,p_recovery text,p_role text,p_agent uuid,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare v_email text:=lower(btrim(p_email)); rescue text:=lower(btrim(p_recovery)); tok text; inv uuid;
begin
  if v_email is null or rescue is null or length(v_email)>254 or length(rescue)>254 or v_email=rescue
     or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or rescue !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or p_role is null or p_role not in ('super_admin','operaciones','finanzas','soporte','agente')
     or ((p_role='agente')<>(p_agent is not null)) then
    raise exception 'Datos de invitación inválidos.' using errcode='22023';
  end if;
  -- Serialize all invitations (including the one-time bootstrap).
  perform 1 from private.mx_admin_transition where singleton for update;
  if p_role='super_admin' and (p_actor is not null or exists(
    select 1 from private.mx_admin_principals where role='super_admin' and active)) then
    raise exception 'Ya existe un Súper Administrador.' using errcode='23505';
  end if;
  if exists(select 1 from auth.users u join public.admin_users a on a.user_id=u.id where lower(u.email)=v_email and a.active
      and not (p_role='super_admin' and a.role='admin' and not exists(select 1 from private.mx_admin_transition where completed_at is not null)))
    or exists(select 1 from private.mx_admin_principals where primary_email=v_email and active) then
    raise exception 'La cuenta ya tiene un permiso administrativo no compatible.' using errcode='23505';
  end if;
  if p_agent is not null and not exists(select 1 from public.agentes a where a.id=p_agent and lower(a.email)=v_email and lower(a.estado)='activo') then
    raise exception 'Agente activo no asociado al correo.' using errcode='22023';
  end if;
  update private.mx_admin_invitations set cancelled_at=clock_timestamp()
    where accepted_at is null and cancelled_at is null
    and (primary_email=v_email or (p_role='super_admin' and role='super_admin'));
  tok:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into private.mx_admin_invitations(token_hash,primary_email,recovery_email,role,agent_id,issued_by)
    values(private.mx_admin_hash(tok),v_email,rescue,p_role,p_agent,p_actor) returning id into inv;
  insert into private.mx_admin_security_events(actor_id,event_type,invitation_id)
    values(p_actor,'invitation_issued',inv);
  return jsonb_build_object('invitation_id',inv,'email',v_email,'token',tok);
end;
$$;
create function admin_security_api.issue_owner(p_email text,p_recovery text)
returns jsonb language sql security definer set search_path='' as $$
  select private.mx_admin_new_invitation(p_email,p_recovery,'super_admin',null,null);
$$;
-- Operator-only: enqueue a private invitation through pg_net, without ever
-- returning the bearer or invitation code to the console or its logs.
create function admin_security_api.queue_owner(p_email text,p_recovery text,p_project_ref text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare i jsonb; request_id bigint;
begin
  if p_project_ref is null or p_project_ref !~ '^[a-z0-9]{20}$' then raise exception 'Proyecto inválido.' using errcode='22023'; end if;
  i:=admin_security_api.issue_owner(p_email,p_recovery);
  select net.http_post(
    url:='https://'||p_project_ref||'.supabase.co/functions/v1/admin-security',
    body:=jsonb_build_object('action','bootstrap_delivery','token',i->>'token'),
    params:='{}'::jsonb,headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=20000
  ) into request_id;
  return jsonb_build_object('invitation_id',i->>'invitation_id','request_id',request_id);
end;
$$;
-- The public Edge route cannot generate invitations. It only claims a
-- previously queued, single-use owner invitation generated by the DB operator.
create function admin_security_api.claim_owner_mail(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare i private.mx_admin_invitations%rowtype;
begin
  update private.mx_admin_invitations set bootstrap_mail_claimed_at=clock_timestamp()
    where token_hash=private.mx_admin_hash(p_token) and role='super_admin'
      and bootstrap_mail_claimed_at is null and accepted_at is null and cancelled_at is null
      and expires_at>clock_timestamp() returning * into i;
  if not found then raise exception 'Envío no disponible.' using errcode='42501'; end if;
  return jsonb_build_object('email',i.primary_email);
end;
$$;
create function admin_security_api.finish_owner_mail(p_token text,p_accepted boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare inv uuid;
begin
  update private.mx_admin_invitations set bootstrap_mail_finished_at=clock_timestamp(),bootstrap_mail_accepted=p_accepted
    where token_hash=private.mx_admin_hash(p_token) and role='super_admin' and bootstrap_mail_claimed_at is not null
      and bootstrap_mail_finished_at is null and p_accepted is not null returning id into inv;
  if not found then return false; end if;
  insert into private.mx_admin_security_events(event_type,invitation_id)
    values(case when p_accepted then 'bootstrap_mail_accepted' else 'bootstrap_mail_failed' end,inv);
  return true;
end;
$$;
create function admin_security_api.issue_delegate(p_email text,p_recovery text,p_role text,p_agent uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not private.mx_admin_owner(true) or p_role is null or p_role='super_admin' then
    raise exception 'Acceso denegado o requiere OTP reciente.' using errcode='42501';
  end if;
  return private.mx_admin_new_invitation(p_email,p_recovery,p_role,p_agent,auth.uid());
end;
$$;
create function private.mx_admin_claimed_invitation(p_token text,p_user uuid)
returns private.mx_admin_invitations language plpgsql set search_path='' as $$
declare i private.mx_admin_invitations%rowtype;
begin
  select * into i from private.mx_admin_invitations where token_hash=private.mx_admin_hash(p_token)
    and accepted_at is null and cancelled_at is null and expires_at>clock_timestamp() for update;
  if not found or (i.claimed_by is not null and i.claimed_by<>p_user) or not exists(
    select 1 from auth.users u where u.id=p_user and u.email_confirmed_at is not null
    and lower(u.email)=i.primary_email and nullif(u.encrypted_password,'') is not null
    and (u.banned_until is null or u.banned_until<=clock_timestamp())) then
    raise exception 'Invitación no disponible para esta cuenta.' using errcode='42501';
  end if;
  update private.mx_admin_invitations set claimed_by=p_user where id=i.id;
  return i;
end;
$$;
create function admin_security_api.claim(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare i private.mx_admin_invitations := private.mx_admin_claimed_invitation(p_token,auth.uid());
begin
  return jsonb_build_object('role',i.role,'primary_email',i.primary_email,'recovery_email',i.recovery_email);
end;
$$;

-- Only the trusted email worker receives the code and address. Browser receives
-- success/failure only. Rate limit state is durable and codes are hashed.
create function admin_security_api.issue_recovery(p_user uuid,p_invite_token text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare i private.mx_admin_invitations%rowtype;
declare a private.mx_admin_principals%rowtype;
declare previous private.mx_admin_recovery_challenges%rowtype;
declare rescue text; fingerprint bytea; tok text; sent timestamptz:=clock_timestamp();
declare v_hour_start timestamptz; sends int;
begin
  if p_invite_token is not null then
    i:=private.mx_admin_claimed_invitation(p_invite_token,p_user); rescue:=i.recovery_email;
  else
    select * into a from private.mx_admin_principals where user_id=p_user and active for update;
    if not found then raise exception 'Cuenta no disponible.' using errcode='42501'; end if;
    if not exists(select 1 from auth.users u where u.id=p_user and lower(u.email)=a.primary_email and u.email_confirmed_at is not null) then
      raise exception 'Cuenta no disponible.' using errcode='42501';
    end if;
    rescue:=a.recovery_email;
  end if;
  select private.mx_admin_hash(nullif(u.encrypted_password,'')) into fingerprint from auth.users u where u.id=p_user for update;
  if fingerprint is null then raise exception 'Contraseña requerida.' using errcode='42501'; end if;
  select * into previous from private.mx_admin_recovery_challenges where user_id=p_user for update;
  if found and previous.sent_at>sent-interval '60 seconds' then raise exception 'Espera un minuto antes de reenviar.' using errcode='22023'; end if;
  v_hour_start:=case when previous.hour_start>sent-interval '1 hour' then previous.hour_start else sent end;
  sends:=case when previous.hour_start>sent-interval '1 hour' then previous.send_count+1 else 1 end;
  if sends>5 then raise exception 'Límite de reenvíos alcanzado.' using errcode='22023'; end if;
  tok:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into private.mx_admin_recovery_challenges(user_id,invitation_id,token_hash,password_fingerprint,sent_at,expires_at,hour_start,send_count)
    values(p_user,i.id,private.mx_admin_hash(tok),fingerprint,sent,sent+interval '10 minutes',v_hour_start,sends)
    on conflict(user_id) do update set invitation_id=excluded.invitation_id, token_hash=excluded.token_hash,
      password_fingerprint=excluded.password_fingerprint,sent_at=excluded.sent_at,expires_at=excluded.expires_at,
      hour_start=excluded.hour_start,send_count=excluded.send_count,failures=0,verified_at=null,verified_session_id=null,verified_factor_id=null,consumed_at=null;
  return jsonb_build_object('email',rescue,'code',tok);
end;
$$;
create function admin_security_api.verify_recovery(p_code text)
returns boolean language plpgsql security definer set search_path='' as $$
declare c private.mx_admin_recovery_challenges%rowtype;
begin
  if private.mx_admin_totp_factor(true) is null then return false; end if;
  select * into c from private.mx_admin_recovery_challenges where user_id=auth.uid() for update;
  if not found or c.expires_at<=clock_timestamp() or c.consumed_at is not null or c.verified_at is not null or c.failures>=5 then return false; end if;
  if p_code is null or p_code !~ '^[0-9a-f]{64}$' or c.token_hash<>private.mx_admin_hash(p_code) then
    update private.mx_admin_recovery_challenges set failures=failures+1 where user_id=auth.uid(); return false;
  end if;
  if not exists(select 1 from auth.sessions s where s.user_id=auth.uid() and s.id::text=auth.jwt()->>'session_id'
    and (s.not_after is null or s.not_after>clock_timestamp())) then return false; end if;
  update private.mx_admin_recovery_challenges set verified_at=clock_timestamp(),verified_session_id=(auth.jwt()->>'session_id')::uuid,verified_factor_id=private.mx_admin_totp_factor(true) where user_id=auth.uid();
  return true;
end;
$$;
create function private.mx_admin_consume_recovery(p_invite uuid)
returns bytea language plpgsql set search_path='' as $$
declare fp bytea; c private.mx_admin_recovery_challenges%rowtype;
begin
  select private.mx_admin_hash(nullif(u.encrypted_password,'')) into fp from auth.users u where u.id=auth.uid() for update;
  select * into c from private.mx_admin_recovery_challenges where user_id=auth.uid() for update;
  if fp is null or not found or c.invitation_id is distinct from p_invite
    or c.verified_at is null or c.verified_factor_id is distinct from private.mx_admin_totp_factor(true) or c.verified_session_id::text is distinct from auth.jwt()->>'session_id' or c.expires_at<=clock_timestamp() or c.consumed_at is not null or c.password_fingerprint<>fp then
    raise exception 'Verifica el correo de rescate para la contraseña actual.' using errcode='42501';
  end if;
  update private.mx_admin_recovery_challenges set consumed_at=clock_timestamp() where user_id=auth.uid();
  return fp;
end;
$$;
create function admin_security_api.activate(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare i private.mx_admin_invitations%rowtype; fp bytea; v_factor uuid;
begin
  perform 1 from private.mx_admin_transition where singleton for update;
  i:=private.mx_admin_claimed_invitation(p_token,auth.uid());
  v_factor:=private.mx_admin_totp_factor(true);
  if v_factor is null then
    raise exception 'Verifica el código del autenticador.' using errcode='42501';
  end if;
  if i.role='super_admin' and exists(select 1 from private.mx_admin_principals where role='super_admin' and active) then
    raise exception 'Ya existe un Súper Administrador.' using errcode='23505';
  end if;
  fp:=private.mx_admin_consume_recovery(i.id);
  insert into private.mx_admin_principals(user_id,role,primary_email,recovery_email,factor_id,password_fingerprint,created_by,agent_id)
    values(auth.uid(),i.role,i.primary_email,i.recovery_email,v_factor,fp,i.issued_by,i.agent_id)
    on conflict(user_id) do update set role=excluded.role,primary_email=excluded.primary_email,recovery_email=excluded.recovery_email,
      factor_id=excluded.factor_id,password_fingerprint=excluded.password_fingerprint,created_by=excluded.created_by,agent_id=excluded.agent_id,
      active=true,revoked_at=null,created_at=clock_timestamp()
    where not private.mx_admin_principals.active and private.mx_admin_principals.role<>'super_admin';
  if not found then raise exception 'La cuenta ya tiene un permiso activo.' using errcode='23505'; end if;
  if i.role='super_admin' then
    -- In-place upgrade of the existing administrator, without changing the Auth
    -- user ID or login credentials. Legacy access ends for this identity only
    -- after the two independent proofs and all DB changes have succeeded.
    insert into public.admin_users(user_id,role,active) values(auth.uid(),'super_admin',true)
      on conflict(user_id) do update set role='super_admin', active=true, updated_at=clock_timestamp()
      where public.admin_users.role='admin' and public.admin_users.active
        and not exists(select 1 from private.mx_admin_transition where completed_at is not null);
    if not found then raise exception 'No se pudo convertir el administrador existente.' using errcode='42501'; end if;
  elsif exists(select 1 from public.admin_users a where a.user_id=auth.uid() and a.active) then
    raise exception 'Un administrador global no puede recibir un rol delegado.' using errcode='42501';
  end if;
  update private.mx_admin_invitations set accepted_at=clock_timestamp() where id=i.id;
  insert into private.mx_admin_security_events(actor_id,subject_id,event_type,invitation_id)
    values(auth.uid(),auth.uid(),'principal_activated',i.id);
  return jsonb_build_object('role',i.role,'active',true);
end;
$$;
-- Any password change via Auth (even outside the page) invalidates the stored
-- fingerprint and admin permission. Reactivation requires BOTH rescue email
-- and the original verified TOTP factor, with a recent challenge.
create function admin_security_api.rebind_password()
returns boolean language plpgsql security definer set search_path='' as $$
declare a private.mx_admin_principals%rowtype; fp bytea;
begin
  select * into a from private.mx_admin_principals where user_id=auth.uid() and active for update;
  if not found or a.factor_id is distinct from private.mx_admin_totp_factor(true)
    or exists(select 1 from private.mx_admin_factor_recoveries r where r.user_id=a.user_id and r.completed_at is null and r.superseded_at is null)
    or not exists(select 1 from auth.users u where u.id=auth.uid() and lower(u.email)=a.primary_email and u.email_confirmed_at is not null) then
    raise exception 'Verifica el autenticador y la cuenta original.' using errcode='42501';
  end if;
  fp:=private.mx_admin_consume_recovery(null);
  update private.mx_admin_principals set password_fingerprint=fp where user_id=auth.uid();
  insert into private.mx_admin_security_events(actor_id,subject_id,event_type) values(auth.uid(),auth.uid(),'password_reverified');
  return true;
end;
$$;
-- Only an independent platform DBA may open or restart an emergency case
-- after verifying the person's identity out of band. This function has NO
-- grants to service_role or browser roles; no public RPC wrapper.
create function admin_security_api.open_factor_recovery(p_user uuid,p_case text)
returns uuid language plpgsql security definer set search_path='' as $$
declare a private.mx_admin_principals%rowtype; rid uuid; t timestamptz:=clock_timestamp();
begin
  if p_case is null or p_case !~ '^[A-Za-z0-9_-]{8,100}$' then
    raise exception 'Referencia de caso requerida.' using errcode='22023';
  end if;
  select * into a from private.mx_admin_principals where user_id=p_user and active for update;
  if not found then raise exception 'Cuenta no disponible.' using errcode='42501'; end if;
  update private.mx_admin_factor_recoveries set superseded_at=t where user_id=p_user
    and completed_at is null and superseded_at is null;
  -- Discard any earlier proof; require a fresh code after authorisation.
  delete from private.mx_admin_recovery_challenges where user_id=p_user;
  insert into private.mx_admin_factor_recoveries(user_id,previous_factor_id,case_ref,opened_at,expires_at)
    values(p_user,a.factor_id,p_case,t,t+interval '30 minutes') returning id into rid;
  insert into private.mx_admin_security_events(subject_id,event_type) values(p_user,'factor_recovery_opened');
  return rid;
end;
$$;

create function admin_security_api.complete_factor_recovery()
returns boolean language plpgsql security definer set search_path='' as $$
declare a private.mx_admin_principals%rowtype; r private.mx_admin_factor_recoveries%rowtype; f uuid; fp bytea;
begin
  select * into a from private.mx_admin_principals where user_id=auth.uid() and active for update;
  if not found then raise exception 'Cuenta no disponible.' using errcode='42501'; end if;
  select * into r from private.mx_admin_factor_recoveries where user_id=a.user_id
    and completed_at is null and superseded_at is null for update;
  f:=private.mx_admin_totp_factor(true);
  if not found or r.expires_at<=clock_timestamp() or r.previous_factor_id<>a.factor_id
    or f is null or f=a.factor_id
    or exists(select 1 from auth.mfa_factors old where old.id=a.factor_id)
    or not exists(select 1 from auth.mfa_factors n where n.id=f and n.user_id=a.user_id and n.created_at>=r.opened_at)
    or not exists(select 1 from auth.users u where u.id=a.user_id and lower(u.email)=a.primary_email
      and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=clock_timestamp()))
    or not exists(select 1 from private.mx_admin_recovery_challenges c where c.user_id=a.user_id and c.sent_at>=r.opened_at) then
    raise exception 'Recuperación no autorizada, vencida o incompleta.' using errcode='42501';
  end if;
  fp:=private.mx_admin_consume_recovery(null);
  update private.mx_admin_principals set factor_id=f,password_fingerprint=fp where user_id=a.user_id;
  update private.mx_admin_factor_recoveries set completed_at=clock_timestamp(),replacement_factor_id=f where id=r.id;
  insert into private.mx_admin_security_events(actor_id,subject_id,event_type) values(auth.uid(),auth.uid(),'factor_recovery_completed');
  return true;
end;
$$;

create function admin_security_api.status()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('role',coalesce(
    (select a.role from private.mx_admin_principals a where a.user_id=auth.uid() and a.active),
    case when public.is_admin() then 'legacy_admin' else 'none' end),
    'authorized',private.mx_admin_principal_valid(false),'global_admin',public.is_admin(),
    'transition_completed',exists(select 1 from private.mx_admin_transition where completed_at is not null),
    'factor_id',(select a.factor_id from private.mx_admin_principals a where a.user_id=auth.uid() and a.active),
    'factor_available',exists(select 1 from private.mx_admin_principals a join auth.mfa_factors f on f.id=a.factor_id and f.user_id=a.user_id
      where a.user_id=auth.uid() and a.active and f.status::text='verified' and f.factor_type::text='totp'),
    'factor_recovery_pending',exists(select 1 from private.mx_admin_factor_recoveries r
      where r.user_id=auth.uid() and r.completed_at is null and r.superseded_at is null),
    'factor_recovery_ready',exists(select 1 from private.mx_admin_factor_recoveries r
      join private.mx_admin_principals a on a.user_id=r.user_id and a.factor_id=r.previous_factor_id and a.active
      where r.user_id=auth.uid() and r.completed_at is null and r.superseded_at is null
        and r.expires_at>statement_timestamp() and not exists(select 1 from auth.mfa_factors f where f.id=r.previous_factor_id)),
    'factor_recovery_started_at',(select r.opened_at from private.mx_admin_factor_recoveries r
      where r.user_id=auth.uid() and r.completed_at is null and r.superseded_at is null),
    'needs_recovery',exists(select 1 from private.mx_admin_principals a join auth.users u on u.id=a.user_id
      where a.user_id=auth.uid() and a.active and a.password_fingerprint is distinct from private.mx_admin_hash(nullif(u.encrypted_password,''))));
$$;
create function admin_security_api.cutover()
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if not private.mx_admin_owner(true) or not public.is_admin() then raise exception 'Requiere Súper Administrador y OTP reciente.' using errcode='42501'; end if;
  perform 1 from private.mx_admin_transition where singleton for update;
  if not exists(select 1 from private.mx_admin_transition where completed_at is not null) then
    update private.mx_admin_transition set completed_at=clock_timestamp(),completed_by=auth.uid() where singleton;
    update public.admin_users set active=false,updated_at=clock_timestamp() where user_id<>auth.uid() and active;
    insert into private.mx_admin_security_events(actor_id,event_type) values(auth.uid(),'legacy_cutover');
  end if;
  return true;
end;
$$;
create function admin_security_api.revoke_delegate(p_user uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if not private.mx_admin_owner(true) then raise exception 'Requiere Súper Administrador y OTP reciente.' using errcode='42501'; end if;
  update private.mx_admin_principals set active=false,revoked_at=clock_timestamp()
    where user_id=p_user and role<>'super_admin' and active;
  if not found then return false; end if;
  insert into private.mx_admin_security_events(actor_id,subject_id,event_type) values(auth.uid(),p_user,'delegate_revoked');
  return true;
end;
$$;
create function admin_security_api.list_delegates()
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not private.mx_admin_owner(false) then raise exception 'Acceso denegado.' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('user_id',a.user_id,'email',a.primary_email,'role',a.role,'active',a.active,'agent_id',a.agent_id) order by a.created_at)
    from private.mx_admin_principals a where a.role<>'super_admin'),'[]'::jsonb);
end;
$$;
-- Capability contract for future scoped APIs; no delegate obtains global admin.
create function admin_security_api.has_capability(p_capability text,p_school uuid default null)
returns boolean language sql stable security definer set search_path='' as $$
  select private.mx_admin_principal_valid(false) and exists(
    select 1 from private.mx_admin_principals a where a.user_id=auth.uid() and a.active
    and p_capability in ('operations','finance_read','support','agent_school','manage_access')
    and (a.role='super_admin' or (a.role='operaciones' and p_capability='operations')
      or (a.role='finanzas' and p_capability='finance_read')
      or (a.role='soporte' and p_capability='support')
      or (a.role='agente' and p_capability='agent_school' and p_school is not null and exists(
        select 1 from public.agent_school_assignments x join public.agentes g on g.id=x.agent_id
        where x.agent_id=a.agent_id and x.colegio_id=p_school and x.active and lower(g.estado)='activo' and lower(g.email)=a.primary_email
      )))
  );
$$;

-- Public wrappers use invoker privileges. The service-only endpoints are never
-- granted to authenticated users. Internal privileged helpers stay private.
create function public.mx_admin_issue_owner(p_email text,p_recovery text)
returns jsonb language sql security invoker set search_path='' as $$select admin_security_api.issue_owner(p_email,p_recovery)$$;
create function public.mx_admin_claim_owner_mail(p_token text)
returns jsonb language sql security invoker set search_path='' as $$select admin_security_api.claim_owner_mail(p_token)$$;
create function public.mx_admin_finish_owner_mail(p_token text,p_accepted boolean)
returns boolean language sql security invoker set search_path='' as $$select admin_security_api.finish_owner_mail(p_token,p_accepted)$$;
create function public.mx_admin_issue_delegate(p_email text,p_recovery text,p_role text,p_agent uuid)
returns jsonb language sql security invoker set search_path='' as $$select admin_security_api.issue_delegate(p_email,p_recovery,p_role,p_agent)$$;
create function public.mx_admin_claim(p_token text)
returns jsonb language sql security invoker set search_path='' as $$select admin_security_api.claim(p_token)$$;
create function public.mx_admin_issue_recovery(p_user uuid,p_invite_token text default null)
returns jsonb language sql security invoker set search_path='' as $$select admin_security_api.issue_recovery(p_user,p_invite_token)$$;
create function public.mx_admin_verify_recovery(p_code text)
returns boolean language sql security invoker set search_path='' as $$select admin_security_api.verify_recovery(p_code)$$;
create function public.mx_admin_activate(p_token text)
returns jsonb language sql security invoker set search_path='' as $$select admin_security_api.activate(p_token)$$;
create function public.mx_admin_rebind_password()
returns boolean language sql security invoker set search_path='' as $$select admin_security_api.rebind_password()$$;
create function public.mx_admin_complete_factor_recovery()
returns boolean language sql security invoker set search_path='' as $$select admin_security_api.complete_factor_recovery()$$;
create function public.mx_admin_status()
returns jsonb language sql security invoker set search_path='' as $$select admin_security_api.status()$$;
create function public.mx_admin_cutover()
returns boolean language sql security invoker set search_path='' as $$select admin_security_api.cutover()$$;
create function public.mx_admin_revoke_delegate(p_user uuid)
returns boolean language sql security invoker set search_path='' as $$select admin_security_api.revoke_delegate(p_user)$$;
create function public.mx_admin_list_delegates()
returns jsonb language sql security invoker set search_path='' as $$select admin_security_api.list_delegates()$$;
create function public.mx_admin_has_capability(p_capability text,p_school uuid default null)
returns boolean language sql security invoker set search_path='' as $$select admin_security_api.has_capability(p_capability,p_school)$$;

revoke all on function private.mx_admin_hash(text),private.mx_admin_totp_factor(boolean),private.mx_admin_principal_valid(boolean),private.mx_admin_owner(boolean),
 private.mx_admin_new_invitation(text,text,text,uuid,uuid),private.mx_admin_claimed_invitation(text,uuid),private.mx_admin_consume_recovery(uuid)
 from public,anon,authenticated,service_role;
revoke all on all functions in schema admin_security_api from public,anon,authenticated,service_role;
revoke all on function public.mx_admin_issue_owner(text,text),public.mx_admin_issue_recovery(uuid,text),
 public.mx_admin_claim_owner_mail(text),public.mx_admin_finish_owner_mail(text,boolean),
 public.mx_admin_issue_delegate(text,text,text,uuid),public.mx_admin_claim(text),public.mx_admin_verify_recovery(text),
 public.mx_admin_activate(text),public.mx_admin_rebind_password(),public.mx_admin_complete_factor_recovery(),public.mx_admin_status(),public.mx_admin_cutover(),
 public.mx_admin_revoke_delegate(uuid),public.mx_admin_list_delegates(),public.mx_admin_has_capability(text,uuid)
 from public,anon,authenticated,service_role;
grant execute on function admin_security_api.issue_owner(text,text),admin_security_api.issue_recovery(uuid,text),
 admin_security_api.claim_owner_mail(text),admin_security_api.finish_owner_mail(text,boolean),
 public.mx_admin_claim_owner_mail(text),public.mx_admin_finish_owner_mail(text,boolean),
 public.mx_admin_issue_owner(text,text),public.mx_admin_issue_recovery(uuid,text) to service_role;
grant execute on function admin_security_api.issue_delegate(text,text,text,uuid),admin_security_api.claim(text),
 admin_security_api.verify_recovery(text),admin_security_api.activate(text),admin_security_api.rebind_password(),admin_security_api.complete_factor_recovery(),
 admin_security_api.status(),admin_security_api.cutover(),admin_security_api.revoke_delegate(uuid),
 admin_security_api.list_delegates(),admin_security_api.has_capability(text,uuid),
 public.mx_admin_issue_delegate(text,text,text,uuid),public.mx_admin_claim(text),public.mx_admin_verify_recovery(text),
 public.mx_admin_activate(text),public.mx_admin_rebind_password(),public.mx_admin_complete_factor_recovery(),public.mx_admin_status(),public.mx_admin_cutover(),
 public.mx_admin_revoke_delegate(uuid),public.mx_admin_list_delegates(),public.mx_admin_has_capability(text,uuid) to authenticated;
commit;
