import { randomUUID } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../../server/vercel';
import { chargeAuthorization, markPaymentFailed } from '../../server/paystack.mjs';
import { HttpError, env, handleError, requireMethod, serviceClient } from '../../server/supabase.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'GET');
    const authorization = req.headers.authorization;
    if (typeof authorization !== 'string' || authorization !== `Bearer ${env('CRON_SECRET')}`) {
      throw new HttpError(401, 'Invalid cron authorization.');
    }

    const admin = serviceClient();
    const today = new Date().toISOString().slice(0, 10);
    const { data: dueServices, error: serviceError } = await admin
      .from('services')
      .select('id, client_id, name, amount_minor, currency, next_due_on, expires_on')
      .eq('active', true)
      .lte('next_due_on', today);
    if (serviceError) throw new HttpError(503, 'Could not load due services.');

    let charged = 0;
    let failed = 0;
    for (const service of dueServices ?? []) {
      if (service.expires_on && service.expires_on <= today) {
        await admin
          .from('services')
          .update({ active: false })
          .eq('id', service.id);
        continue;
      }
      const { data: client } = await admin
        .from('clients')
        .select('auth_user_id, email, auto_charge_enabled')
        .eq('id', service.client_id)
        .maybeSingle();
      if (!client?.auto_charge_enabled) continue;

      const { data: authorization } = await admin
        .from('payment_authorizations')
        .select('authorization_code')
        .eq('client_id', service.client_id)
        .eq('active', true)
        .eq('reusable', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!authorization) continue;

      let { data: invoice } = await admin
        .from('invoices')
        .select('id, status')
        .eq('service_id', service.id)
        .eq('status', 'open')
        .maybeSingle();
      if (!invoice) {
        const inserted = await admin
          .from('invoices')
          .insert({
            client_id: service.client_id,
            service_id: service.id,
            amount_minor: service.amount_minor,
            currency: service.currency,
            due_on: today,
            status: 'open',
          })
          .select('id, status')
          .maybeSingle();
        if (inserted.error) {
          failed += 1;
          continue;
        }
        invoice = inserted.data;
      }
      if (!invoice) continue;

      const reference = `NST-AUTO-${randomUUID()}`;
      const created = await admin
        .from('payments')
        .insert({
          client_id: service.client_id,
          invoice_id: invoice.id,
          reference,
          amount_minor: service.amount_minor,
          currency: service.currency,
          status: 'pending',
        })
        .select('id')
        .maybeSingle();
      if (created.error) continue;

      try {
        const transaction = await chargeAuthorization({
          email: client.email,
          authorizationCode: authorization.authorization_code,
          reference,
          amount: service.amount_minor,
          currency: service.currency,
          invoiceId: invoice.id,
        });
        if (
          transaction.status === 'success' &&
          transaction.reference === reference &&
          transaction.amount === service.amount_minor &&
          transaction.currency === service.currency
        ) {
          const confirmed = await admin.rpc('confirm_paystack_payment', {
            p_reference: reference,
            p_amount_minor: transaction.amount,
            p_currency: transaction.currency,
          });
          if (!confirmed.error) {
            charged += 1;
            const { data: billingResult } = await admin
              .from('services')
              .select('billing_interval')
              .eq('id', service.id)
              .maybeSingle();
            const billing_interval = billingResult?.billing_interval;
            if (billing_interval) {
              const due = new Date(`${service.next_due_on}T00:00:00`);
              if (billing_interval === 'monthly') due.setMonth(due.getMonth() + 1);
              if (billing_interval === 'yearly') due.setFullYear(due.getFullYear() + 1);
              if (billing_interval !== 'one-time') {
                await admin
                  .from('services')
                  .update({ next_due_on: due.toISOString().slice(0, 10) })
                  .eq('id', service.id);
              }
            }
          } else {
            failed += 1;
          }
        } else {
          await markPaymentFailed(reference);
          failed += 1;
        }
      } catch {
        await markPaymentFailed(reference);
        failed += 1;
      }
    }
    res.status(200).json({ charged, failed });
  } catch (error) {
    handleError(res, error);
  }
}
