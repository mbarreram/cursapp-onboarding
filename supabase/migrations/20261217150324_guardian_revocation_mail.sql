-- Transactional, single-recipient notification for future guardian revocations.
-- Loaded as a staged migration in isolated CI; register its version when deployed.
begin;

create table private.mx_guardian_revocation_mail (
  link_id uuid primary key references private.mx_guardian_links(id) on delete cascade,
  recipient_email text,
  recipient_name text,
  student_name text not null,
  school_name text not null,
  course_name text not null,
  revoked_at timestamptz not null,
  status text not null check (status in ('pending','reserved','sending','accepted','failed','no_recipient')),
  attempts integer not null default 0 check (attempts between 0 and 8),
  next_attempt_at timestamptz not null default clock_timestamp(),
  token_hash bytea unique,
  token_expires_at timestamptz,
  accepted_at timestamptz,
  provider_id text,
  last_error text,
  check ((token_hash is null) = (token_expires_at is null))
);
create index mx_guardian_revocation_mail_due on private.mx_guardian_revocation_mail(next_attempt_at, link_id)
  where status in ('pending','reserved','sending');
alter table private.mx_guardian_revocation_mail enable row level security;
revoke all on private.mx_guardian_revocation_mail from public, anon, authenticated, service_role;

create function private.mx_guardian_enqueue_revocation_mail()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  destination text;
  adult text;
  pupil text;
  school text;
  course text;
begin
  select case when u.email_confirmed_at is not null and u.email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
      then lower(btrim(u.email)) end,
    nullif(btrim(p.nombre), ''),
    coalesce(nullif(btrim(m.nombre_alumno), ''), 'Alumno/a'),
    coalesce(nullif(btrim(s.nombre_oficial), ''), nullif(btrim(s.nombre), ''), 'Colegio'),
    coalesce(nullif(btrim(c.nombre), ''), 'Curso')
  into destination, adult, pupil, school, course
  from private.mx_guardian_links l
  join public.miembros_curso m on m.id = l.member_id
  join public.cursos c on c.id = m.curso_id
  left join public.colegios s on s.id = c.colegio_id
  left join auth.users u on u.id = l.user_id
  left join public.usuarios p on p.id = l.user_id
  where l.id = new.id;
  if starts_with(course, school || ' · ') then
    course := substr(course, length(school || ' · ') + 1);
  end if;
  insert into private.mx_guardian_revocation_mail(link_id,recipient_email,recipient_name,student_name,school_name,course_name,revoked_at,status)
  values(new.id,destination,adult,pupil,school,course,new.revoked_at,
    case when destination is null then 'no_recipient' else 'pending' end)
  on conflict(link_id) do nothing;
  return new;
end;
$$;
revoke all on function private.mx_guardian_enqueue_revocation_mail() from public, anon, authenticated, service_role;
create trigger mx_guardian_enqueue_revocation_mail
  after update of revoked_at on private.mx_guardian_links
  for each row when (old.revoked_at is null and new.revoked_at is not null)
  execute function private.mx_guardian_enqueue_revocation_mail();

-- Only the database scheduler can reserve tokens; no exposed/client path.
create function private.mx_guardian_reserve_revocation_mail(p_limit integer default 10)
returns table(event_id uuid, token text) language plpgsql set search_path = '' as $$
declare item record;
begin
  -- Stay inside the provider's idempotency window, and stop exhausted retries.
  update private.mx_guardian_revocation_mail
  set status='failed', token_hash=null, token_expires_at=null, last_error='retry_limit'
  where status in ('pending','reserved','sending')
    and (attempts >= 8 or revoked_at <= clock_timestamp() - interval '20 hours')
    and (token_expires_at is null or token_expires_at <= clock_timestamp());
  for item in
    select q.link_id from private.mx_guardian_revocation_mail q
    where q.status in ('pending','reserved','sending')
      and q.attempts < 8 and q.revoked_at > clock_timestamp() - interval '20 hours'
      and q.next_attempt_at <= clock_timestamp()
      and (q.token_expires_at is null or q.token_expires_at <= clock_timestamp())
    order by q.next_attempt_at,q.link_id
    limit greatest(0,least(coalesce(p_limit,0),20))
    for update skip locked
  loop
    event_id := item.link_id;
    token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    update private.mx_guardian_revocation_mail q
      set status='reserved',attempts=q.attempts+1,
        token_hash=sha256(convert_to(token,'UTF8')),
        token_expires_at=clock_timestamp()+interval '90 seconds',
        next_attempt_at=clock_timestamp()+interval '2 minutes'
      where q.link_id=item.link_id;
    return next;
  end loop;
end;
$$;
revoke all on function private.mx_guardian_reserve_revocation_mail(integer) from public, anon, authenticated, service_role;

-- Claims and completion use service-role-only wrappers. The token is short-lived,
-- unguessable and usable exactly once for a single event.
create function guardian_api.mx_guardian_claim_revocation_mail(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item private.mx_guardian_revocation_mail;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  update private.mx_guardian_revocation_mail q set status='sending'
  where q.token_hash=sha256(convert_to(p_token,'UTF8')) and q.status='reserved'
    and q.token_expires_at > clock_timestamp()
  returning * into item;
  if not found then return null; end if;
  return jsonb_build_object('event_id', item.link_id, 'recipient_email', item.recipient_email,
    'recipient_name', item.recipient_name, 'student_name', item.student_name,
    'school_name', item.school_name, 'course_name', item.course_name, 'revoked_at', item.revoked_at);
end;
$$;
create function guardian_api.mx_guardian_finish_revocation_mail(p_token text,p_result text,p_provider_id text,p_error text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' or p_result is null or p_result not in ('accepted','retry','failed')
    or (p_result='accepted' and (p_provider_id is null or length(p_provider_id) not between 1 and 128))
  then return false; end if;
  update private.mx_guardian_revocation_mail q
  set status=case when p_result='accepted' then 'accepted'
      when p_result='retry' and q.attempts<8 and q.revoked_at>clock_timestamp()-interval '20 hours' then 'pending'
      else 'failed' end,
    accepted_at=case when p_result='accepted' then clock_timestamp() end,
    provider_id=case when p_result='accepted' then p_provider_id end,
    last_error=case when p_result='accepted' then null
      when p_error ~ '^[a-z0-9_]{1,40}$' then p_error else 'delivery_error' end,
    token_hash=null,token_expires_at=null,next_attempt_at=clock_timestamp()+interval '2 minutes'
  where q.token_hash=sha256(convert_to(p_token,'UTF8')) and q.status='sending'
    and q.token_expires_at > clock_timestamp();
  return found;
end;
$$;
create function public.mx_guardian_claim_revocation_mail(p_token text)
returns jsonb language sql security invoker set search_path='' as $$
  select guardian_api.mx_guardian_claim_revocation_mail(p_token)
$$;
create function public.mx_guardian_finish_revocation_mail(p_token text,p_result text,p_provider_id text,p_error text)
returns boolean language sql security invoker set search_path='' as $$
  select guardian_api.mx_guardian_finish_revocation_mail(p_token,p_result,p_provider_id,p_error)
$$;
revoke all on function guardian_api.mx_guardian_claim_revocation_mail(text),
  guardian_api.mx_guardian_finish_revocation_mail(text,text,text,text),
  public.mx_guardian_claim_revocation_mail(text),
  public.mx_guardian_finish_revocation_mail(text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function guardian_api.mx_guardian_claim_revocation_mail(text),
  guardian_api.mx_guardian_finish_revocation_mail(text,text,text,text),
  public.mx_guardian_claim_revocation_mail(text),
  public.mx_guardian_finish_revocation_mail(text,text,text,text) to service_role;

-- Install the cron job only after the Edge Function has been deployed.
-- pg_net starts HTTP requests after this transaction commits.
create function private.mx_guardian_dispatch_revocation_mail(p_endpoint text)
returns integer language plpgsql set search_path='' as $$
declare item record; total integer := 0;
begin
  if p_endpoint is null or p_endpoint !~ '^https://[a-z0-9]+[.]supabase[.]co/functions/v1/guardian-revocation-mail$' then
    raise exception 'Invalid guardian mail endpoint';
  end if;
  for item in select * from private.mx_guardian_reserve_revocation_mail(10) loop
    perform net.http_post(url=>p_endpoint,
      headers=>jsonb_build_object('Content-Type','application/json'),
      body=>jsonb_build_object('token',item.token),timeout_milliseconds=>30000);
    total := total+1;
  end loop;
  return total;
end;
$$;
revoke all on function private.mx_guardian_dispatch_revocation_mail(text) from public,anon,authenticated,service_role;
commit;
