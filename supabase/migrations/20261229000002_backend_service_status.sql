alter table public.services
  add column if not exists service_type text not null default 'standard'
    check (service_type in ('standard', 'backend_hosting')),
  add column if not exists backend_status text not null default 'unknown'
    check (backend_status in ('unknown', 'online', 'degraded', 'offline')),
  add column if not exists api_status text not null default 'unknown'
    check (api_status in ('unknown', 'online', 'degraded', 'offline')),
  add column if not exists paystack_api_status text not null default 'unknown'
    check (paystack_api_status in ('unknown', 'online', 'degraded', 'offline')),
  add column if not exists sms_api_status text not null default 'unknown'
    check (sms_api_status in ('unknown', 'online', 'degraded', 'offline')),
  add column if not exists status_checked_at timestamptz;
