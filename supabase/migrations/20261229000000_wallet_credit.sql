alter table public.clients
  add column if not exists wallet_auto_pay_enabled boolean not null default false;

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'clients'
      and column_name = 'auto_charge_enabled'
  ) then
    execute 'update public.clients set auto_charge_enabled = false';
  end if;
end;
$$;

drop function if exists public.set_client_auto_charge(boolean);

do $$
begin
  if to_regclass('public.payment_authorizations') is not null then
    execute 'delete from public.payment_authorizations';
    execute 'drop table public.payment_authorizations';
  end if;
end;
$$;

alter table public.clients drop column if exists auto_charge_enabled;

create table public.wallet_accounts (
  client_id uuid primary key references public.clients (id) on delete cascade,
  balance_minor bigint not null default 0 check (balance_minor >= 0),
  currency text not null default 'GHS' check (currency = 'GHS'),
  updated_at timestamptz not null default now()
);

create table public.wallet_topups (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  reference text not null unique,
  amount_minor bigint not null check (amount_minor >= 100),
  currency text not null default 'GHS' check (currency = 'GHS'),
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  paid_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete restrict,
  topup_id uuid references public.wallet_topups (id) on delete restrict,
  invoice_id uuid references public.invoices (id) on delete restrict,
  entry_type text not null check (entry_type in ('top_up', 'invoice_payment')),
  reference text not null unique,
  amount_minor bigint not null,
  currency text not null default 'GHS' check (currency = 'GHS'),
  description text not null,
  created_at timestamptz not null default now(),
  constraint wallet_transaction_shape check (
    (entry_type = 'top_up' and amount_minor > 0 and topup_id is not null and invoice_id is null)
    or
    (entry_type = 'invoice_payment' and amount_minor < 0 and topup_id is null and invoice_id is not null)
  )
);

create unique index wallet_transactions_topup_idx
  on public.wallet_transactions (topup_id)
  where topup_id is not null;
create unique index wallet_transactions_invoice_idx
  on public.wallet_transactions (invoice_id)
  where entry_type = 'invoice_payment';
create index wallet_topups_client_created_idx
  on public.wallet_topups (client_id, created_at desc);
create index wallet_transactions_client_created_idx
  on public.wallet_transactions (client_id, created_at desc);

insert into public.wallet_accounts (client_id)
select id from public.clients
on conflict (client_id) do nothing;

alter table public.wallet_accounts enable row level security;
alter table public.wallet_topups enable row level security;
alter table public.wallet_transactions enable row level security;

revoke all on public.wallet_accounts, public.wallet_topups, public.wallet_transactions from anon, authenticated;
grant select on public.wallet_accounts, public.wallet_topups, public.wallet_transactions to authenticated;
grant all on public.wallet_accounts, public.wallet_topups, public.wallet_transactions to service_role;

create policy wallet_accounts_read
  on public.wallet_accounts for select to authenticated
  using ((select public.can_access_client(client_id)));
create policy wallet_topups_read
  on public.wallet_topups for select to authenticated
  using ((select public.can_access_client(client_id)));
create policy wallet_transactions_read
  on public.wallet_transactions for select to authenticated
  using ((select public.can_access_client(client_id)));

create or replace function public.create_wallet_topup(
  p_user_id uuid,
  p_reference text,
  p_amount_minor bigint
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_client_id uuid;
  v_topup_id uuid;
begin
  if p_reference !~ '^NST-TOPUP-[0-9a-f-]{36}$' or p_amount_minor < 100 then
    raise exception 'invalid wallet top-up details' using errcode = '22023';
  end if;

  select id into v_client_id
  from public.clients
  where auth_user_id = p_user_id
  for update;
  if not found then
    raise exception 'client account not found' using errcode = 'P0001';
  end if;

  insert into public.wallet_accounts (client_id)
  values (v_client_id)
  on conflict (client_id) do nothing;

  insert into public.wallet_topups (client_id, reference, amount_minor, currency)
  values (v_client_id, p_reference, p_amount_minor, 'GHS')
  returning id into v_topup_id;

  return v_topup_id;
end;
$$;

create or replace function public.confirm_wallet_topup(
  p_reference text,
  p_amount_minor bigint,
  p_currency text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_topup public.wallet_topups%rowtype;
begin
  select * into v_topup
  from public.wallet_topups
  where reference = p_reference
  for update;
  if not found then
    raise exception 'wallet top-up not found' using errcode = 'P0001';
  end if;
  if v_topup.amount_minor <> p_amount_minor or v_topup.currency <> p_currency then
    raise exception 'wallet top-up amount or currency mismatch' using errcode = 'P0001';
  end if;
  if v_topup.status = 'paid' then
    return false;
  end if;

  perform 1
  from public.wallet_accounts
  where client_id = v_topup.client_id
  for update;
  if not found then
    insert into public.wallet_accounts (client_id)
    values (v_topup.client_id)
    on conflict (client_id) do nothing;
    perform 1
    from public.wallet_accounts
    where client_id = v_topup.client_id
    for update;
  end if;

  update public.wallet_accounts
  set balance_minor = balance_minor + v_topup.amount_minor,
      updated_at = now()
  where client_id = v_topup.client_id;

  insert into public.wallet_transactions (
    client_id, topup_id, entry_type, reference, amount_minor, currency, description
  )
  values (
    v_topup.client_id,
    v_topup.id,
    'top_up',
    v_topup.reference,
    v_topup.amount_minor,
    v_topup.currency,
    'Wallet top-up'
  );

  update public.wallet_topups
  set status = 'paid', paid_at = now()
  where id = v_topup.id;

  return true;
end;
$$;

create or replace function public.mark_wallet_topup_failed(p_reference text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.wallet_topups
  set status = 'failed'
  where reference = p_reference and status = 'pending';
$$;

create or replace function public.settle_invoice_from_wallet(
  p_invoice_id uuid,
  p_reference text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice public.invoices%rowtype;
  v_service public.services%rowtype;
  v_balance bigint;
  v_auto_pay boolean;
begin
  if p_reference !~ '^NST-WALLET-[0-9a-f-]{36}$' then
    raise exception 'invalid wallet payment reference' using errcode = '22023';
  end if;

  select * into v_invoice
  from public.invoices
  where id = p_invoice_id
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_invoice.status = 'paid' then
    return 'already_paid';
  end if;
  if v_invoice.status <> 'open' then
    return 'not_open';
  end if;
  if exists (
    select 1 from public.payments
    where invoice_id = v_invoice.id and status = 'pending'
  ) then
    return 'payment_pending';
  end if;

  select wallet_auto_pay_enabled into v_auto_pay
  from public.clients
  where id = v_invoice.client_id;
  if not coalesce(v_auto_pay, false) then
    return 'disabled';
  end if;

  select balance_minor into v_balance
  from public.wallet_accounts
  where client_id = v_invoice.client_id
  for update;
  if not found or v_balance < v_invoice.amount_minor then
    return 'insufficient';
  end if;

  select * into v_service
  from public.services
  where id = v_invoice.service_id
  for update;
  if not found then
    raise exception 'invoice service not found' using errcode = 'P0001';
  end if;

  update public.wallet_accounts
  set balance_minor = balance_minor - v_invoice.amount_minor,
      updated_at = now()
  where client_id = v_invoice.client_id;

  insert into public.payments (
    client_id, invoice_id, reference, amount_minor, currency, status, paid_at
  )
  values (
    v_invoice.client_id,
    v_invoice.id,
    p_reference,
    v_invoice.amount_minor,
    v_invoice.currency,
    'paid',
    now()
  );

  insert into public.wallet_transactions (
    client_id, invoice_id, entry_type, reference, amount_minor, currency, description
  )
  values (
    v_invoice.client_id,
    v_invoice.id,
    'invoice_payment',
    p_reference,
    -v_invoice.amount_minor,
    v_invoice.currency,
    'Automatic invoice payment from wallet'
  );

  update public.invoices
  set status = 'paid'
  where id = v_invoice.id;

  if v_service.billing_interval = 'one-time' then
    update public.services set active = false where id = v_service.id;
  elsif v_service.billing_interval = 'monthly' then
    update public.services
    set next_due_on = (next_due_on + interval '1 month')::date
    where id = v_service.id;
  elsif v_service.billing_interval = 'yearly' then
    update public.services
    set next_due_on = (next_due_on + interval '1 year')::date
    where id = v_service.id;
  end if;

  return 'paid';
end;
$$;

create or replace function public.delete_client_as_admin(p_client_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_admin() then
    raise exception 'administrator access required' using errcode = '42501';
  end if;

  perform 1 from public.clients where id = p_client_id for update;
  if not found then
    raise exception 'client not found' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.wallet_accounts
    where client_id = p_client_id and balance_minor > 0
  ) then
    raise exception 'client has remaining wallet credit' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.wallet_topups
    where client_id = p_client_id and status = 'pending'
  ) then
    raise exception 'client has unresolved wallet top-ups' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.wallet_transactions
    where client_id = p_client_id
  ) then
    raise exception 'client has wallet transaction history' using errcode = 'P0001';
  end if;

  perform 1
  from public.payments
  where client_id = p_client_id
     or invoice_id in (select id from public.invoices where client_id = p_client_id)
  for update;
  perform 1
  from public.invoices
  where client_id = p_client_id
  for update;

  if exists (
    select 1 from public.invoices
    where client_id = p_client_id and status = 'paid'
  ) or exists (
    select 1 from public.payments
    where (client_id = p_client_id
      or invoice_id in (select id from public.invoices where client_id = p_client_id))
      and status = 'paid'
  ) then
    raise exception 'paid client history cannot be deleted' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.payments
    where (client_id = p_client_id
      or invoice_id in (select id from public.invoices where client_id = p_client_id))
      and status = 'pending'
  ) then
    raise exception 'client has unresolved payment attempts' using errcode = 'P0001';
  end if;

  delete from public.payments
  where (
    client_id = p_client_id
    or invoice_id in (select id from public.invoices where client_id = p_client_id)
  ) and status = 'failed';
  delete from public.invoices where client_id = p_client_id;
  delete from public.services where client_id = p_client_id;
  delete from public.websites where client_id = p_client_id;
  delete from public.clients where id = p_client_id;
end;
$$;

revoke all on function public.create_wallet_topup(uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.confirm_wallet_topup(text, bigint, text) from public, anon, authenticated;
revoke all on function public.mark_wallet_topup_failed(text) from public, anon, authenticated;
revoke all on function public.settle_invoice_from_wallet(uuid, text) from public, anon, authenticated;
revoke all on function public.delete_client_as_admin(uuid) from public, anon, authenticated;

grant execute on function public.create_wallet_topup(uuid, text, bigint) to service_role;
grant execute on function public.confirm_wallet_topup(text, bigint, text) to service_role;
grant execute on function public.mark_wallet_topup_failed(text) to service_role;
grant execute on function public.settle_invoice_from_wallet(uuid, text) to service_role;
grant execute on function public.delete_client_as_admin(uuid) to authenticated;

alter publication supabase_realtime
  add table public.wallet_accounts, public.wallet_topups, public.wallet_transactions;
