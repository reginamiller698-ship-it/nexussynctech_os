create or replace function public.delete_invoice_as_admin(p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice public.invoices%rowtype;
begin
  if not public.is_admin() then
    raise exception 'administrator access required' using errcode = '42501';
  end if;

  select * into v_invoice
  from public.invoices
  where id = p_invoice_id
  for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'P0001';
  end if;
  if v_invoice.status = 'paid' then
    raise exception 'paid invoices cannot be deleted' using errcode = 'P0001';
  end if;
  if v_invoice.status <> 'open' then
    raise exception 'only open invoices can be deleted' using errcode = 'P0001';
  end if;
  if exists (
    select 1
    from public.payments
    where invoice_id = p_invoice_id
      and status = 'pending'
  ) then
    raise exception 'invoice has unresolved payment attempts' using errcode = 'P0001';
  end if;

  delete from public.payments
  where invoice_id = p_invoice_id
    and status = 'failed';

  delete from public.invoices
  where id = p_invoice_id
    and status = 'open';
end;
$$;

revoke all on function public.delete_invoice_as_admin(uuid) from public, anon, authenticated;
grant execute on function public.delete_invoice_as_admin(uuid) to authenticated;
