-- Candidate for isolated validation; not applied to production.
create table public.apoderados_vinculados_invitaciones (
 id uuid primary key default gen_random_uuid(),
 miembro_id uuid not null references public.miembros_curso(id) on delete restrict,
 email_destino text not null check (email_destino = lower(btrim(email_destino)) and length(email_destino) between 3 and 254),
 token_hash bytea not null unique check (octet_length(token_hash)=32),
 creado_por uuid not null references public.usuarios(id) on delete restrict,
 creado_at timestamptz not null default now(),
 vence_at timestamptz not null default (now()+interval '48 hours'),
 aceptado_at timestamptz,
 aceptado_por uuid references public.usuarios(id) on delete restrict,
 cancelado_at timestamptz,
 check (vence_at > creado_at and vence_at <= creado_at + interval '7 days'),
 check ((aceptado_at is null) = (aceptado_por is null)),
 check (aceptado_at is null or (aceptado_at >= creado_at and aceptado_at < vence_at)),
 check (cancelado_at is null or (cancelado_at >= creado_at and aceptado_at is null))
);
create index apoderados_vinculados_invitaciones_miembro_idx on public.apoderados_vinculados_invitaciones(miembro_id);
alter table public.apoderados_vinculados_invitaciones enable row level security;
revoke all on public.apoderados_vinculados_invitaciones from public, anon, authenticated, service_role;
grant select,insert,update on public.apoderados_vinculados_invitaciones to service_role;
-- Only a trusted backend may issue or consume invitations.
-- Issuance must verify active president membership in the target course.
-- Consumption must verify authenticated, confirmed recipient email and atomically
-- lock invitation, check expiry and cancellation, and create the guardian link.
-- Neither operation is exposed by this candidate schema alone.
