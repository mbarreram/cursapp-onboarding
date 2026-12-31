\set ON_ERROR_STOP on
-- Disposable database only, minimal production-shaped dependencies.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid;
$$;
grant usage on schema auth to authenticated, anon, service_role;
create table public.cursos (
  id uuid primary key, nombre text, anio integer, total_alumnos integer
);
create table public.miembros_curso (
  id uuid primary key, curso_id uuid not null references public.cursos,
  usuario_id uuid, rol text, estado text, nombre_alumno text
);
create table public.campanas (
  id uuid primary key, curso_id uuid not null references public.cursos, titulo text
);
create table public.pagos (
  id uuid primary key, curso_id uuid not null references public.cursos,
  campana_id uuid references public.campanas, miembro_id uuid references public.miembros_curso,
  monto numeric, monto_pagado numeric, estado text, paid_at timestamptz, periodo text
);
create table public.gastos (
  id uuid primary key, curso_id uuid not null references public.cursos, monto numeric
);
create table public.rendiciones (
  id uuid primary key, curso_id uuid not null references public.cursos, gasto_id uuid references public.gastos
);
insert into public.cursos values
 ('10000000-0000-0000-0000-000000000001','Curso nuevo sin alumnos',2026,30),
 ('10000000-0000-0000-0000-000000000002','Otro colegio',2026,25),
 ('10000000-0000-0000-0000-000000000003','Curso con contabilidad nativa',2026,40),
 ('10000000-0000-0000-0000-000000000004','Curso prueba simultánea',2026,30),
 ('10000000-0000-0000-0000-000000000005','Curso con actividad entre borrador y confirmación',2026,25);
insert into public.miembros_curso values
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','presidente','aprobado',null),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000002','tesorero','aprobado',null),
 ('20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000003','presidente','aprobado',null),
 ('20000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000004','presidente','pendiente',null),
 ('20000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000003','30000000-0000-0000-0000-000000000001','presidente','aprobado',null),
 ('20000000-0000-0000-0000-000000000006','10000000-0000-0000-0000-000000000004','30000000-0000-0000-0000-000000000001','presidente','aprobado',null),
 ('20000000-0000-0000-0000-000000000007','10000000-0000-0000-0000-000000000005','30000000-0000-0000-0000-000000000001','presidente','aprobado',null),
 ('20000000-0000-0000-0000-000000000008','10000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000008','apoderado','aprobado','Alumno otro colegio');
insert into public.campanas values ('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003','Campaña real simulada');
insert into public.pagos values
 ('50000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003','40000000-0000-0000-0000-000000000001',null,15000,15000,'pagado','2025-12-30','2025-12');
insert into public.gastos values ('60000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003',5000);
insert into public.rendiciones values ('70000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003','60000000-0000-0000-0000-000000000001');

\ir ../supabase/migrations/20261231120000_financial_continuity_core.sql
