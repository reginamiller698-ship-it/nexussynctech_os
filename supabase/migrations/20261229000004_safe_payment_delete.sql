create or replace function public.delete_payment_as_admin(p_payment_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.payments%rowtype;
begin
  if not public.is_admin() then
    raise exception 'administrator access required' using errcode = '42501';
  end if;

  select * into v_payment
  from public.payments
  where id = p_payment_id
  for update;
  if not found then
    raise exception 'payment not found' using errcode = 'P0001';
  end if;
  if v_payment.status = 'paid' then
    raise exception 'paid payment records cannot be deleted' using errcode = 'P0001';
  end if;
  if v_payment.status not in ('failed', 'pending') then
    raise exception 'only failed or pending payment records can be deleted' using errcode = 'P0001';
  end if;

  delete from public.payments
  where id = p_payment_id
    and status in ('failed', 'pending');
end;
$$;

revoke all on function public.delete_payment_as_admin(uuid) from public, anon, authenticated;
grant execute on function public.delete_payment_as_admin(uuid) to authenticated;
