import { randomUUID } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../../server/vercel.js';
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

    let paid = 0;
    let insufficient = 0;
    let failed = 0;
    for (const service of dueServices ?? []) {
      if (service.expires_on && service.expires_on <= today) {
        const { error } = await admin
          .from('services')
          .update({ active: false })
          .eq('id', service.id);
        if (error) failed += 1;
        continue;
      }

      const { data: client, error: clientError } = await admin
        .from('clients')
        .select('wallet_auto_pay_enabled')
        .eq('id', service.client_id)
        .maybeSingle();
      if (clientError) {
        console.error('Could not load wallet auto-pay preference:', clientError);
        failed += 1;
        continue;
      }
      if (!client?.wallet_auto_pay_enabled) continue;

      let { data: invoice, error: invoiceError } = await admin
        .from('invoices')
        .select('id, status')
        .eq('service_id', service.id)
        .eq('status', 'open')
        .maybeSingle();
      if (invoiceError) {
        console.error('Could not load the due invoice:', invoiceError);
        failed += 1;
        continue;
      }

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
          console.error('Could not create the due invoice:', inserted.error);
          failed += 1;
          continue;
        }
        invoice = inserted.data;
      }
      if (!invoice) continue;

      const { data: result, error: settleError } = await admin.rpc('settle_invoice_from_wallet', {
        p_invoice_id: invoice.id,
        p_reference: `NST-WALLET-${randomUUID()}`,
        p_months: 1,
        p_require_auto_pay: true,
      });
      if (settleError) {
        console.error('Could not settle invoice from wallet:', settleError);
        failed += 1;
        continue;
      }
      if (result === 'paid') paid += 1;
      else if (result === 'insufficient') insufficient += 1;
      else if (!['disabled', 'payment_pending', 'already_paid', 'not_open'].includes(result)) failed += 1;
    }

    res.status(200).json({ paid, insufficient, failed });
  } catch (error) {
    handleError(res, error);
  }
}
