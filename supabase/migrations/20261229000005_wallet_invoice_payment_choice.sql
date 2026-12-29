drop function if exists public.settle_invoice_from_wallet(uuid, text);
drop function if exists public.settle_invoice_from_wallet(uuid, text, integer);
drop function if exists public.settle_invoice_from_wallet(uuid, text, integer, boolean);

create or replace function public.settle_invoice_from_wallet(
  p_invoice_id uuid,
  p_reference text,
  p_months integer default 1,
  p_require_auto_pay boolean default true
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
  v_charge_minor bigint;
  v_auto_pay boolean;
begin
  if p_reference !~ '^NST-WALLET-[0-9a-f-]{36}$' then
    raise exception 'invalid wallet payment reference' using errcode = '22023';
  end if;
  if p_months is null or p_months < 1 or p_months > 12 then
    raise exception 'invalid wallet payment month count' using errcode = '22023';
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

  if coalesce(p_require_auto_pay, true) then
    select wallet_auto_pay_enabled into v_auto_pay
    from public.clients
    where id = v_invoice.client_id;
    if not coalesce(v_auto_pay, false) then
      return 'disabled';
    end if;
  end if;

  select balance_minor into v_balance
  from public.wallet_accounts
  where client_id = v_invoice.client_id
  for update;
  v_charge_minor := v_invoice.amount_minor * p_months;
  if not found or v_balance < v_charge_minor then
    return 'insufficient';
  end if;

  select * into v_service
  from public.services
  where id = v_invoice.service_id
  for update;
  if not found then
    raise exception 'invoice service not found' using errcode = 'P0001';
  end if;
  if p_months > 1 and v_service.billing_interval <> 'monthly' then
    raise exception 'multi-month wallet payment is only available for monthly services' using errcode = 'P0001';
  end if;

  update public.wallet_accounts
  set balance_minor = balance_minor - v_charge_minor,
      updated_at = now()
  where client_id = v_invoice.client_id;

  insert into public.payments (
    client_id, invoice_id, reference, amount_minor, currency, status, paid_at, paid_months
  )
  values (
    v_invoice.client_id,
    v_invoice.id,
    p_reference,
    v_charge_minor,
    v_invoice.currency,
    'paid',
    now(),
    p_months
  );

  insert into public.wallet_transactions (
    client_id, invoice_id, entry_type, reference, amount_minor, currency, description
  )
  values (
    v_invoice.client_id,
    v_invoice.id,
    'invoice_payment',
    p_reference,
    -v_charge_minor,
    v_invoice.currency,
    'Invoice payment from wallet'
  );

  update public.invoices
  set status = 'paid'
  where id = v_invoice.id;

  if v_service.billing_interval = 'one-time' then
    update public.services set active = false where id = v_service.id;
  elsif v_service.billing_interval = 'monthly' then
    update public.services
    set next_due_on = (next_due_on + (p_months || ' month')::interval)::date
    where id = v_service.id;
  elsif v_service.billing_interval = 'yearly' then
    update public.services
    set next_due_on = (next_due_on + interval '1 year')::date
    where id = v_service.id;
  end if;

  return 'paid';
end;
$$;

revoke all on function public.settle_invoice_from_wallet(uuid, text, integer, boolean) from public, anon, authenticated;
grant execute on function public.settle_invoice_from_wallet(uuid, text, integer, boolean) to service_role;
