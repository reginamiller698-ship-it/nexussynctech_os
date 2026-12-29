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

revoke all on function public.cancel_paystack_payment(text) from public, anon, authenticated;
grant execute on function public.cancel_paystack_payment(text) to service_role;
