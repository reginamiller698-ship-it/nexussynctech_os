# Nexus Sync Tech Client Portal

The portal uses a Vite frontend on Vercel, Supabase Auth and Postgres for real accounts and records, Vercel Node functions for privileged operations, and Paystack-hosted checkout for GHS payments. It does not seed or fall back to demo customer or payment data.

## Local setup

1. Install Node.js 20 or newer and run `npm install`.
2. Create a Supabase project. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Set the server-side `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` as well. Never prefix a secret or service-role key with `VITE_`.
3. Apply migrations in timestamp order: `20261224000000_initial_schema.sql`, `20261227000000_recurring_card_authorizations.sql`, `20261227000001_service_expiration.sql`, `20261228000000_safe_admin_deletes.sql`, `20261229000000_wallet_credit.sql`, `20261229000001_multi_month_payments.sql`, `20261229000002_backend_service_status.sql`, `20261229000003_safe_invoice_delete.sql`, `20261229000004_safe_payment_delete.sql`, `20261229000005_wallet_invoice_payment_choice.sql`, and `20261229000006_cancel_pending_invoice_payment.sql`, using the Supabase SQL Editor or Supabase CLI. For an existing project that already has the earlier migrations, apply only the outstanding migrations; do not rerun the initial schema. The wallet migration removes stored card authorizations and replaces card auto-charge with wallet credit. The multi-month migration adds prepayment support and wallet credits for periods beyond the invoiced month.
4. In Supabase Auth, disable public sign-ups and create the initial administrator account. Promote that account once in the SQL Editor:

   ```sql
   update public.profiles p
   set role = 'admin'
   from auth.users u
   where p.id = u.id
     and lower(u.email) = lower('your-admin@example.com');
   ```

5. Add Paystack test credentials to `.env.local`: `PAYSTACK_SECRET_KEY` and (when enabled for the integration) `PAYSTACK_WEBHOOK_SECRET`. Set `APP_BASE_URL` to the Vercel app origin, or `http://localhost:3000` when testing with `vercel dev`.
6. Generate a separate `CRON_SECRET` and add it to `.env.local` and Vercel. Vercel Cron sends this value as a bearer token to the scheduled website-check and wallet-payment endpoints.
7. Run `npm run check-env` to validate configuration names and URL formats. It never prints secret values.
8. Run `npm run dev` for the Vite UI. To exercise Vercel API functions locally, install/use the Vercel CLI and run `vercel dev` from the project root.
9. Run `npm test`, `npm run typecheck`, and `npm run build`.

Supabase's default email sender is intended for testing. Configure a production SMTP provider before inviting real clients. In Supabase Auth URL Configuration, set **Site URL** to the deployed HTTPS portal origin and add that origin (plus any local development URL you use) under **Redirect URLs**. Invitations redirect to the portal root; the invitation type is carried in the URL fragment. Invite links are single-use and expire; after changing these settings, send a fresh invitation and open the newest email link.

## Vercel deployment

Import the project into Vercel with the repository root as the project root. The Vite build produces `dist/`; API handlers in `api/` become Vercel Functions. Add all variables from `.env.example` to Vercel's production environment. Set `APP_BASE_URL` to the production HTTPS origin and register `https://<your-domain>/api/payments/webhook` in the Paystack dashboard. Do not deploy with test credentials when accepting live payments.

The portal is installable as a PWA from its HTTPS production origin. Its service worker caches the app shell and static assets for offline startup, but never caches API responses or Supabase data; sign-in, wallet, invoice, and payment operations require a network connection.

Vercel Node Functions support the Paystack API and webhook flow. Supabase Free is suitable for initial setup, but its projects can pause after a week without activity and include 500 MB of database storage; use an always-on paid Supabase plan and configure backups before relying on the portal for business operations.

## Initial data and workflow

- Admins invite clients from **Clients**; the invited client accepts the Supabase Auth email before signing in.
- Admins add websites and recurring services to a client. Website checks are on demand and only allow HTTPS hosts resolving exclusively to public IP addresses. Supabase Realtime publishes record changes to connected portal sessions.
- Backend-hosting services can expose backend, API, Paystack API, and SMS API health statuses. Admins update these statuses from the service detail view; clients see the latest recorded status from the same view.
- Admins issue an invoice from a service. The invoice amount is snapshotted from that service when issued.
- A client starts payment from an open invoice. The server loads the invoice and authenticated client from Supabase, creates a pending payment, and initializes Paystack in minor currency units. The browser is redirected to Paystack's hosted checkout.
- The Paystack callback is verified against Paystack's API, and signed webhooks are checked against the raw request body. Database functions reconcile payments idempotently and mark invoices paid only after Paystack confirms the amount and currency.
- Clients can add GHS invoice credit from Profile through Paystack checkout. A signed webhook or server-side verification credits the wallet only after Paystack confirms the exact amount, currency, top-up reference, and client. The wallet is an auditable Supabase ledger; it is not a card vault or a cash-withdrawal facility.
- Clients may opt in to automatic wallet payments. The daily Vercel recurring job creates due invoices as needed and atomically debits sufficient wallet credit, records the payment and ledger entry, and advances the service renewal date. If the balance is insufficient, the invoice remains due. The job is authorized with `CRON_SECRET`.
- Before accepting live top-ups, confirm with Paystack and a qualified local adviser that the invoice-credit model is permitted for the business, and reconcile wallet liabilities against settled funds.

Keep the Paystack secret, webhook signing secret, and Supabase service-role key in server-side Vercel environment variables only. The webhook endpoint is public by design; it rejects unsigned requests.
