-- A disposable database reflecting the Supabase tables and types used by the migration.
select 'create role ' || role_name
from (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name)
where not exists (select 1 from pg_roles where rolname = role_name) \gexec
\if :{?guardian_real_auth}
create extension if not exists pgcrypto;
\else
create schema auth;
create function auth.uid() returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, created_at timestamptz default now());
\endif
create table public.colegios(id uuid primary key, nombre text, nombre_oficial text);
create table public.cursos(id uuid primary key, colegio_id uuid references public.colegios, nombre text, course_key text);
create table public.usuarios(id uuid primary key, email text unique, estado text default 'activo', nombre text, telefono text, created_at timestamptz default now(), avatar_url text);
create table public.consentimientos_usuario(usuario_id uuid, version text, terminos_aceptados boolean,
  privacidad_aceptada boolean, mercado_aceptado boolean, navegador text);
create table public.miembros_curso(
  id uuid primary key, curso_id uuid references public.cursos,
  usuario_id uuid references public.usuarios, rol text, estado text default 'aprobado', nombre_alumno text
);
create table public.campanas(
  id uuid primary key, curso_id uuid references public.cursos, titulo text, monto numeric, goal_total numeric,
  obligatoria boolean, fecha_vencimiento date
);
create table public.pagos(
  id uuid primary key, miembro_id uuid references public.miembros_curso, curso_id uuid references public.cursos,
  campana_id uuid references public.campanas, periodo text, fecha_vencimiento date, estado text,
  monto numeric, monto_pagado numeric default 0, concepto text, paid_at timestamptz, created_at timestamptz default now()
);
create table public.avisos_curso(
  id uuid default gen_random_uuid(), curso_id uuid references public.cursos, titulo text, mensaje text,
  visible boolean, expira_en timestamptz, created_at timestamptz default now()
);
create table public.informes(
  id uuid default gen_random_uuid(), curso_id uuid references public.cursos, titulo text, periodo text,
  contenido text, publicado boolean, publicado_at timestamptz, actualizado_at timestamptz default now(),
  created_at timestamptz default now()
);
create table public.notifications(
  user_id uuid, curso_id uuid, rol_destino text, category text, title text, message text,
  url_destino text, payload jsonb, delivery_state text
);

alter table public.cursos add column total_alumnos integer, add column invite_code text,
  add column nivel text, add column letra text, add column anio integer;
alter table public.pagos add column metodo_pago text, add column conciliacion_estado text,
  add column canal_recaudacion text, add column comprobante_url text;
alter table public.campanas add column created_at timestamptz default now(), add column estado text;
alter table public.avisos_curso add column prioridad text, add column requiere_confirmacion boolean,
  add column tipo text;
create table public.curso_pizarron_posts(id uuid primary key, curso_id uuid, titulo text, activo boolean default true);
create table public.curso_pizarron_colaboraciones(id uuid primary key, curso_id uuid, post_id uuid);
alter table public.curso_pizarron_posts enable row level security;
alter table public.curso_pizarron_colaboraciones enable row level security;
alter table public.campanas enable row level security;
alter table public.avisos_curso enable row level security;
grant select on public.campanas, public.avisos_curso, public.curso_pizarron_posts, public.curso_pizarron_colaboraciones to authenticated;
alter table public.miembros_curso add column email text, add column nombre_apoderado text,
  add column created_at timestamptz default now();
create unique index fixture_member_identity on public.miembros_curso
  (curso_id, lower(coalesce(email, '')), rol, lower(coalesce(nombre_alumno, '')));
create unique index fixture_member_user on public.miembros_curso(curso_id, usuario_id, rol, nombre_alumno)
  where usuario_id is not null and rol = 'apoderado';
create function public.test_id(p_int integer) returns uuid language sql immutable
as $$ select ('b1000000-0000-4000-8000-' || lpad(p_int::text, 12, '0'))::uuid $$;
create function public.test_assert(p_value boolean, p_label text) returns void language plpgsql as $$
begin
  if p_value is distinct from true then raise exception 'Failed: %', p_label; end if;
end;
$$;

create schema private;
create function private.has_course_role(p_course uuid, p_roles text[])
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.miembros_curso m where m.curso_id=p_course and
    m.usuario_id=auth.uid() and m.estado='aprobado' and m.rol=any(p_roles))
$$;
create function private.is_course_member(p_course uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.has_course_role(p_course, array['presidente','tesorero','apoderado'])
$$;
create policy fixture_campaign_member on public.campanas for select to authenticated using (private.is_course_member(curso_id));
create policy fixture_notice_member on public.avisos_curso for select to authenticated using (private.is_course_member(curso_id));
grant usage on schema auth, private to authenticated;
grant select on public.pagos to anon, authenticated;
grant select on public.colegios to authenticated;
-- President roster access mirrors the deployed policy for the browser regression.
create policy fixture_members_president_select on public.miembros_curso for select to authenticated
  using (private.has_course_role(curso_id, array['presidente']));
grant update on public.pagos to authenticated;
alter table public.pagos enable row level security;
create policy pagos_directiva_select on public.pagos for select to authenticated
using (private.has_course_role(curso_id, array['presidente','tesorero']));

\if :{?guardian_real_auth}
insert into auth.users(id, instance_id, email, email_confirmed_at, aud, role, encrypted_password,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token,
  recovery_token, email_change, email_change_token_new, email_change_token_current, reauthentication_token)
select test_id(n), '00000000-0000-0000-0000-000000000000', 'persona'||n||'@example.test', now(),
  'authenticated', 'authenticated', crypt(:'guardian_password', gen_salt('bf')),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '', '', ''
from generate_series(1,7) n;
\else
insert into auth.users(id,email,email_confirmed_at)
select test_id(n), 'persona' || n || '@example.test', case when n <> 9 then now() end
from generate_series(1,9) n;
\endif
-- Person 7 has an existing account. Person 8 has no operational profile.
insert into public.usuarios(id,email) select id,email from auth.users where id <> test_id(8);
insert into public.colegios select test_id(10+n), 'Colegio '||n, null from generate_series(1,3) n;
insert into public.cursos(id,colegio_id,nombre,course_key) select test_id(20+n), test_id(10+n), 'Curso '||n, 'curso-'||n from generate_series(1,3) n;
insert into public.miembros_curso select test_id(30+n), test_id(20+n), test_id(n), 'apoderado','aprobado','Alumno '||n
from generate_series(1,3) n;
insert into public.miembros_curso values
  (test_id(41),test_id(21),test_id(4),'presidente','aprobado',null),
  (test_id(42),test_id(22),test_id(4),'presidente','aprobado',null),
  (test_id(43),test_id(23),test_id(5),'presidente','aprobado',null),
  (test_id(44),test_id(21),test_id(6),'tesorero','aprobado',null);
\if :{?guardian_real_auth}
insert into public.miembros_curso values (test_id(45),test_id(23),test_id(7),'tesorero','aprobado',null);
\endif

insert into public.campanas select test_id(50+n),test_id(20+n),'Cuota '||n,1000*n,1000*n,true,current_date+7
from generate_series(1,3) n;
insert into public.pagos(id,miembro_id,curso_id,campana_id,periodo,fecha_vencimiento,estado,monto,monto_pagado,paid_at)
select test_id(60+n),test_id(30+n),test_id(20+n),test_id(50+n),'2026-12',current_date+7,
  case when n=1 then 'pagado' else 'pendiente' end, 1000*n, case when n=1 then 1000 else 0 end,
  case when n=1 then now() end
from generate_series(1,3) n;
insert into public.avisos_curso(curso_id,titulo,mensaje,visible,expira_en) values
  (test_id(21),'Aviso visible','Texto para las familias',true,null),
  (test_id(21),'Oculto','privado',false,null),
  (test_id(21),'Vencido','privado',true,now()-interval '1 hour'),
  (test_id(22),'Otro curso','privado',true,null);
insert into public.informes(curso_id,titulo,periodo,contenido,publicado,publicado_at) values
  (test_id(21),'Informe visible','2026-12','{"recaudadoCurso":1000,"gastadoCurso":250,"disponibleCurso":750,"ps":[{"nombre":"dato sensible"}]}',true,now()),
  (test_id(21),'Borrador','2026-12','{}',false,null),
  (test_id(21),'Informe histórico','2026-11','no es json',true,now()),
  (test_id(22),'Otro curso','2026-12','{}',true,now());

\if :{?guardian_real_auth}
update public.cursos set invite_code = 'QA2026';
-- The same adult has one primary membership and accepts two additional links.
update public.miembros_curso set usuario_id=test_id(7) where id=test_id(32);
\endif
