create or replace function public.create_invoice_for_service(p_service_id uuid, p_due_on date default null)
returns setof public.invoices
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_service public.services%rowtype;
  v_invoice public.invoices%rowtype;
begin
  if not public.is_admin() then
    raise exception 'administrator access required' using errcode = '42501';
  end if;

  select * into v_service
  from public.services
  where id = p_service_id and active
  for update;
  if not found then
    raise exception 'active service not found' using errcode = 'P0001';
  end if;

  select * into v_invoice
  from public.invoices
  where service_id = v_service.id and status = 'open'
  limit 1
  for update;
  if found then
    return next v_invoice;
    return;
  end if;

  insert into public.invoices (client_id, service_id, amount_minor, currency, due_on)
  values (v_service.client_id, v_service.id, v_service.amount_minor, v_service.currency, coalesce(p_due_on, v_service.next_due_on))
  on conflict (service_id) where status = 'open' do nothing
  returning * into v_invoice;

  if not found then
    select * into v_invoice
    from public.invoices
    where service_id = v_service.id and status = 'open'
    limit 1;
  end if;

  return next v_invoice;
end;
$$;

create or replace function public.delete_service_as_admin(p_service_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_service_id uuid;
begin
  if not public.is_admin() then
    raise exception 'administrator access required' using errcode = '42501';
  end if;

  select id into v_service_id
  from public.services
  where id = p_service_id
  for update;
  if not found then
    raise exception 'service not found' using errcode = 'P0001';
  end if;

  perform 1
  from public.payments p
  join public.invoices i on i.id = p.invoice_id
  where i.service_id = p_service_id
  for update of p;

  perform 1
  from public.invoices
  where service_id = p_service_id
  for update;

  if exists (
    select 1
    from public.invoices
    where service_id = p_service_id and status = 'paid'
  ) or exists (
    select 1
    from public.payments p
    join public.invoices i on i.id = p.invoice_id
    where i.service_id = p_service_id and p.status = 'paid'
  ) then
    raise exception 'paid service history cannot be deleted' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.payments p
    join public.invoices i on i.id = p.invoice_id
    where i.service_id = p_service_id and p.status = 'pending'
  ) then
    raise exception 'service has unresolved payment attempts' using errcode = 'P0001';
  end if;

  delete from public.payments
  where invoice_id in (
    select id
    from public.invoices
    where service_id = p_service_id
  ) and status = 'failed';

  delete from public.invoices
  where service_id = p_service_id
    and status in ('open', 'cancelled');

  delete from public.services
  where id = p_service_id;
end;
$$;

revoke all on function public.create_invoice_for_service(uuid, date) from public, anon;
grant execute on function public.create_invoice_for_service(uuid, date) to authenticated;

revoke delete on public.services from authenticated;
revoke all on function public.delete_service_as_admin(uuid) from public, anon, authenticated;
grant execute on function public.delete_service_as_admin(uuid) to authenticated;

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

  perform 1
  from public.clients
  where id = p_client_id
  for update;
  if not found then
    raise exception 'client not found' using errcode = 'P0001';
  end if;

  perform 1
  from public.payments p
  where p.client_id = p_client_id
     or p.invoice_id in (select id from public.invoices where client_id = p_client_id)
  for update;

  perform 1
  from public.invoices
  where client_id = p_client_id
  for update;

  if exists (
    select 1
    from public.invoices
    where client_id = p_client_id and status = 'paid'
  ) or exists (
    select 1
    from public.payments
    where (client_id = p_client_id
      or invoice_id in (select id from public.invoices where client_id = p_client_id))
      and status = 'paid'
  ) then
    raise exception 'paid client history cannot be deleted' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.payments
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

  delete from public.invoices
  where client_id = p_client_id;

  delete from public.services
  where client_id = p_client_id;

  delete from public.websites
  where client_id = p_client_id;

  delete from public.clients
  where id = p_client_id;
end;
$$;

revoke all on function public.delete_client_as_admin(uuid) from public, anon, authenticated;
grant execute on function public.delete_client_as_admin(uuid) to authenticated;
