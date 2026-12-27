alter table public.services
  add column if not exists expires_on date;

update public.services
set expires_on = null
where expires_on is not null
  and expires_on < '1900-01-01';

create index if not exists services_expiration_idx
  on public.services (active, expires_on);

alter table public.services
  drop constraint if exists services_expiry_after_due_check;

alter table public.services
  add constraint services_expiry_after_due_check
  check (expires_on is null or expires_on >= next_due_on);
