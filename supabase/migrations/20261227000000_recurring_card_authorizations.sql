alter table public.clients
  add column if not exists auto_charge_enabled boolean not null default false;

create table if not exists public.payment_authorizations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  authorization_code text not null,
  reusable boolean not null default false,
  card_type text,
  last4 text,
  exp_month text,
  exp_year text,
  bank text,
  account_name text,
  email text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (client_id, authorization_code)
);

create index if not exists payment_authorizations_active_idx
  on public.payment_authorizations (client_id, active);

create unique index if not exists invoices_one_open_per_service_idx
  on public.invoices (service_id)
  where status = 'open';

alter table public.payment_authorizations enable row level security;

revoke all on public.payment_authorizations from anon, authenticated;
grant select on public.payment_authorizations to authenticated;

create policy payment_authorizations_read
  on public.payment_authorizations
  for select
  to authenticated
  using ((select public.can_access_client(client_id)));

create or replace function public.set_client_auto_charge(p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.clients
  set auto_charge_enabled = p_enabled
  where auth_user_id = (select auth.uid());
end;
$$;

revoke all on function public.set_client_auto_charge(boolean) from public, anon;
grant execute on function public.set_client_auto_charge(boolean) to authenticated;



