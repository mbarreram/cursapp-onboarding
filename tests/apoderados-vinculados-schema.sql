-- Isolated candidate; not a production migration.
create table public.apoderados_vinculados (
 miembro_id uuid not null references public.miembros_curso(id) on delete restrict,
 usuario_id uuid not null references public.usuarios(id) on delete restrict,
 aprobado_por uuid not null references public.usuarios(id) on delete restrict,
 aprobado_at timestamptz not null default now(),
 revocado_por uuid references public.usuarios(id) on delete restrict,
 revocado_at timestamptz,
 primary key (miembro_id, usuario_id),
 check ((revocado_at is null) = (revocado_por is null)),
 check (revocado_at is null or revocado_at >= aprobado_at)
);
create index apoderados_vinculados_usuario_idx on public.apoderados_vinculados(usuario_id) where revocado_at is null;
alter table public.apoderados_vinculados enable row level security;
revoke all on public.apoderados_vinculados from public, anon, authenticated;
grant select, insert, update on public.apoderados_vinculados to service_role;
-- No client policies yet: authorization workflow must be implemented and tested before exposing access.
-- Existing financial policies remain unchanged.
