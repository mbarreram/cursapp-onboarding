\set ON_ERROR_STOP on
-- Minimal representative application tables, on a fresh LOCAL Supabase stack.
create table public.admin_users(user_id uuid primary key references auth.users(id),role text not null default 'admin',active boolean not null default true,created_at timestamptz default now(),updated_at timestamptz default now());
alter table public.admin_users enable row level security;
create policy self_read on public.admin_users for select to authenticated using(user_id=auth.uid());
grant select,insert,update,delete on public.admin_users to authenticated;
create function public.is_admin() returns boolean language sql stable security definer as $$select exists(select 1 from public.admin_users where user_id=auth.uid() and active)$$;
create table public.agentes(id uuid primary key,email text,estado text);
create table public.agent_school_assignments(agent_id uuid references public.agentes(id),colegio_id uuid,active boolean);
create extension if not exists pg_net with schema extensions;
\ir ../supabase/migrations/20261231130000_super_admin_security_core.sql
notify pgrst, 'reload schema';
