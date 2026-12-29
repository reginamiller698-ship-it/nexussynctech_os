alter table public.payments
  add column if not exists paid_months integer not null default 1
  check (paid_months between 1 and 120);

alter table public.wallet_transactions
  drop constraint if exists wallet_transactions_entry_type_check;

alter table public.wallet_transactions
  add constraint wallet_transactions_entry_type_check
  check (entry_type in ('top_up', 'invoice_payment', 'prepaid_credit'));

alter table public.wallet_transactions
  drop constraint if exists wallet_transaction_shape;

alter table public.wallet_transactions
  add constraint wallet_transaction_shape check (
    (entry_type = 'top_up' and amount_minor > 0 and topup_id is not null and invoice_id is null)
    or
    (entry_type = 'invoice_payment' and amount_minor < 0 and topup_id is null and invoice_id is not null)
    or
    (entry_type = 'prepaid_credit' and amount_minor > 0 and topup_id is null and invoice_id is not null)
  );

create or replace function public.create_pending_payment(
  p_user_id uuid,
  p_invoice_id uuid,
  p_reference text,
  p_months integer default 1
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice public.invoices%rowtype;
  v_service public.services%rowtype;
  v_payment_id uuid;
begin
  if p_months < 1 or p_months > 120 then
    raise exception 'invalid payment month count' using errcode = '22023';
  end if;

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

  select * into v_service
  from public.services
  where id = v_invoice.service_id
  for share;
  if not found then
    raise exception 'invoice service not found' using errcode = 'P0001';
  end if;
  if p_months > 1 and v_service.billing_interval <> 'monthly' then
    raise exception 'multi-month payment is only available for monthly services' using errcode = 'P0001';
  end if;
  if p_months > 12 then
    raise exception 'you can pay at most 12 months at once' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.payments
    where invoice_id = v_invoice.id and status = 'pending'
  ) then
    raise exception 'an earlier payment attempt must be resolved first' using errcode = 'P0001';
  end if;

  insert into public.payments (
    client_id, invoice_id, reference, amount_minor, currency, paid_months
  )
  values (
    v_invoice.client_id,
    v_invoice.id,
    p_reference,
    v_invoice.amount_minor * p_months,
    v_invoice.currency,
    p_months
  )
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
  v_service public.services%rowtype;
  v_credit_minor bigint;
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
  select * into v_service
  from public.services
  where id = v_invoice.service_id
  for update;
  if not found then
    raise exception 'invoice service not found' using errcode = 'P0001';
  end if;

  update public.invoices set status = 'paid' where id = v_invoice.id;
  update public.payments
  set status = 'paid', paid_at = now()
  where id = v_payment.id;

  if v_service.billing_interval = 'monthly' then
    update public.services
    set next_due_on = (next_due_on + interval '1 month')::date
    where id = v_service.id;
  elsif v_service.billing_interval = 'yearly' then
    update public.services
    set next_due_on = (next_due_on + interval '1 year')::date
    where id = v_service.id;
  elsif v_service.billing_interval = 'one-time' then
    update public.services set active = false where id = v_service.id;
  end if;

  v_credit_minor := v_invoice.amount_minor * greatest(v_payment.paid_months - 1, 0);
  if v_credit_minor > 0 then
    insert into public.wallet_accounts (client_id)
    values (v_payment.client_id)
    on conflict (client_id) do nothing;

    update public.wallet_accounts
    set balance_minor = balance_minor + v_credit_minor,
        updated_at = now()
    where client_id = v_payment.client_id;

    insert into public.wallet_transactions (
      client_id, invoice_id, entry_type, reference, amount_minor, currency, description
    )
    values (
      v_payment.client_id,
      v_invoice.id,
      'prepaid_credit',
      p_reference,
      v_credit_minor,
      v_invoice.currency,
      'Credit remaining from multi-month service payment'
    );
  end if;

  return true;
end;
$$;

revoke all on function public.create_pending_payment(uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.confirm_paystack_payment(text, bigint, text) from public, anon, authenticated;
grant execute on function public.create_pending_payment(uuid, uuid, text, integer) to service_role;
grant execute on function public.confirm_paystack_payment(text, bigint, text) to service_role;
