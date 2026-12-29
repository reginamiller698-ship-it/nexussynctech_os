create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  role text not null default 'client' check (role in ('admin', 'client')),
  phone text,
  created_at timestamptz not null default now()
);

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  email text not null unique check (char_length(email) <= 254),
  phone text,
  created_at timestamptz not null default now()
);

create table public.websites (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  url text not null check (url ~* '^https://'),
  status text not null default 'unknown' check (status in ('unknown', 'online', 'offline')),
  checked_at timestamptz,
  check_message text,
  created_at timestamptz not null default now()
);

create table public.services (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  website_id uuid references public.websites (id) on delete set null,
  name text not null check (char_length(name) between 2 and 120),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null default 'GHS' check (currency = 'GHS'),
  billing_interval text not null check (billing_interval in ('monthly', 'yearly', 'one-time')),
  next_due_on date not null,
  expires_on date,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  service_id uuid not null references public.services (id) on delete restrict,
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null default 'GHS' check (currency = 'GHS'),
  due_on date not null,
  status text not null default 'open' check (status in ('open', 'paid', 'cancelled')),
  created_at timestamptz not null default now()
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete restrict,
  invoice_id uuid not null references public.invoices (id) on delete restrict,
  reference text not null unique,
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null default 'GHS' check (currency = 'GHS'),
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  paid_at timestamptz,
  created_at timestamptz not null default now()
);

create index websites_client_id_idx on public.websites (client_id);
create index services_client_id_idx on public.services (client_id);
create index invoices_client_status_due_idx on public.invoices (client_id, status, due_on);
create index payments_client_created_idx on public.payments (client_id, created_at desc);
create index payments_invoice_idx on public.payments (invoice_id);
create unique index payments_one_pending_per_invoice_idx
  on public.payments (invoice_id)
  where status = 'pending';

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'admin'
  );
$$;

create or replace function public.can_access_client(p_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.is_admin() or exists (
    select 1
    from public.clients
    where id = p_client_id
      and auth_user_id = (select auth.uid())
  );
$$;

alter table public.profiles enable row level security;
alter table public.clients enable row level security;
alter table public.websites enable row level security;
alter table public.services enable row level security;
alter table public.invoices enable row level security;
alter table public.payments enable row level security;

revoke all on public.profiles, public.clients, public.websites, public.services, public.invoices, public.payments from anon;
revoke all on public.profiles, public.clients, public.websites, public.services, public.invoices, public.payments from authenticated;

grant select on public.profiles, public.clients, public.websites, public.services, public.invoices, public.payments to authenticated;
grant update (full_name, phone) on public.profiles to authenticated;
grant insert, update, delete on public.websites, public.services, public.invoices to authenticated;

create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy clients_read on public.clients for select to authenticated
  using (auth_user_id = (select auth.uid()) or (select public.is_admin()));
create policy clients_admin_write on public.clients for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy websites_read on public.websites for select to authenticated
  using ((select public.can_access_client(client_id)));
create policy websites_admin_write on public.websites for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy services_read on public.services for select to authenticated
  using ((select public.can_access_client(client_id)));
create policy services_admin_write on public.services for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy invoices_read on public.invoices for select to authenticated
  using ((select public.can_access_client(client_id)));
create policy invoices_admin_write on public.invoices for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy payments_read on public.payments for select to authenticated
  using ((select public.can_access_client(client_id)));

revoke all on function public.is_admin() from public;
revoke all on function public.can_access_client(uuid) from public;
grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.can_access_client(uuid) to authenticated, service_role;

create or replace function public.create_invoice_for_service(p_service_id uuid, p_due_on date default null)
returns setof public.invoices
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_service public.services%rowtype;
begin
  if not public.is_admin() then
    raise exception 'administrator access required' using errcode = '42501';
  end if;
  select * into v_service
  from public.services
  where id = p_service_id and active
  for share;
  if not found then
    raise exception 'active service not found' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.invoices
    where service_id = v_service.id
      and status = 'open'
  ) then
    return query
      select *
      from public.invoices
      where service_id = v_service.id
        and status = 'open'
      limit 1;
    return;
  end if;

  return query
    insert into public.invoices (client_id, service_id, amount_minor, currency, due_on)
    values (v_service.client_id, v_service.id, v_service.amount_minor, v_service.currency, coalesce(p_due_on, v_service.next_due_on))
    returning *;
end;
$$;

create or replace function public.create_pending_payment(p_user_id uuid, p_invoice_id uuid, p_reference text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice public.invoices%rowtype;
  v_payment_id uuid;
begin
  select i.* into v_invoice
  from public.invoices i
  join public.clients c on c.id = i.client_id
  where i.id = p_invoice_id
    and c.auth_user_id = p_user_id
    and i.status = 'open'
  for update of i;
  if not found then
    raise exception 'invoice unavailable' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.payments
    where invoice_id = v_invoice.id
      and status = 'pending'
  ) then
    raise exception 'an earlier payment attempt must be resolved first' using errcode = 'P0001';
  end if;
  insert into public.payments (client_id, invoice_id, reference, amount_minor, currency)
  values (v_invoice.client_id, v_invoice.id, p_reference, v_invoice.amount_minor, v_invoice.currency)
  returning id into v_payment_id;
  return v_payment_id;
end;
$$;

create or replace function public.confirm_paystack_payment(p_reference text, p_amount_minor bigint, p_currency text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.payments%rowtype;
  v_invoice public.invoices%rowtype;
begin
  select * into v_payment
  from public.payments
  where reference = p_reference
  for update;
  if not found then
    raise exception 'payment reference not found' using errcode = 'P0001';
  end if;
  if v_payment.amount_minor <> p_amount_minor or v_payment.currency <> p_currency then
    raise exception 'payment amount or currency mismatch' using errcode = 'P0001';
  end if;
  if v_payment.status = 'paid' then
    return false;
  end if;
  select * into v_invoice
  from public.invoices
  where id = v_payment.invoice_id
  for update;
  if not found or v_invoice.status <> 'open' then
    raise exception 'invoice is not open' using errcode = 'P0001';
  end if;
  update public.invoices set status = 'paid' where id = v_invoice.id;
  update public.payments
  set status = 'paid', paid_at = now()
  where id = v_payment.id;
  return true;
end;
$$;

create or replace function public.mark_paystack_payment_failed(p_reference text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.payments
  set status = 'failed'
  where reference = p_reference and status = 'pending';
$$;

create or replace function public.cancel_paystack_payment(p_reference text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.payments%rowtype;
begin
  select * into v_payment
  from public.payments
  where reference = p_reference
  for update;
  if not found or v_payment.status <> 'pending' then
    return false;
  end if;
  update public.payments
  set status = 'failed'
  where id = v_payment.id;
  return true;
end;
$$;

revoke all on function public.create_pending_payment(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.confirm_paystack_payment(text, bigint, text) from public, anon, authenticated;
revoke all on function public.mark_paystack_payment_failed(text) from public, anon, authenticated;
revoke all on function public.cancel_paystack_payment(text) from public, anon, authenticated;
revoke all on function public.create_invoice_for_service(uuid, date) from public, anon;
grant execute on function public.create_pending_payment(uuid, uuid, text) to service_role;
grant execute on function public.confirm_paystack_payment(text, bigint, text) to service_role;
grant execute on function public.mark_paystack_payment_failed(text) to service_role;
grant execute on function public.cancel_paystack_payment(text) to service_role;

grant execute on function public.create_invoice_for_service(uuid, date) to authenticated;

alter publication supabase_realtime add table public.clients, public.websites, public.services, public.invoices, public.payments;
