import { randomUUID } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../../server/vercel.js';
import {
  HttpError,
  authenticate,
  bodyObject,
  handleError,
  requireMethod,
  serviceClient,
} from '../../server/supabase.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const { user, role } = await authenticate(req);
    if (role !== 'client') throw new HttpError(403, 'Only client accounts can pay from a wallet.');

    const body = bodyObject(req.body);
    const invoiceId = typeof body.invoiceId === 'string' ? body.invoiceId : '';
    const months = body.months === undefined ? 1 : body.months;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(invoiceId)) {
      throw new HttpError(400, 'Choose a valid invoice to pay.');
    }
    if (typeof months !== 'number' || !Number.isSafeInteger(months) || months < 1 || months > 12) {
      throw new HttpError(400, 'Choose between 1 and 12 months.');
    }

    const admin = serviceClient();
    const { data: client, error: clientError } = await admin
      .from('clients')
      .select('id')
      .eq('auth_user_id', user.id)
      .maybeSingle();
    if (clientError || !client) throw new HttpError(403, 'Your account is not linked to a client.');

    const { data: invoice, error: invoiceError } = await admin
      .from('invoices')
      .select('id, client_id, service_id, amount_minor, currency, status')
      .eq('id', invoiceId)
      .eq('client_id', client.id)
      .eq('status', 'open')
      .maybeSingle();
    if (invoiceError) throw new HttpError(503, 'Could not load the invoice.');
    if (!invoice) throw new HttpError(409, 'This invoice cannot be paid right now.');

    const { data: service, error: serviceError } = await admin
      .from('services')
      .select('billing_interval')
      .eq('id', invoice.service_id)
      .maybeSingle();
    if (serviceError || !service) throw new HttpError(503, 'Could not load the service.');
    if (months > 1 && service.billing_interval !== 'monthly') {
      throw new HttpError(400, 'Multi-month wallet payments are only available for monthly services.');
    }

    const chargeMinor = invoice.amount_minor * months;
    const { data: result, error: settleError } = await admin.rpc('settle_invoice_from_wallet', {
      p_invoice_id: invoice.id,
      p_reference: `NST-WALLET-${randomUUID()}`,
      p_months: months,
      p_require_auto_pay: false,
    });
    if (settleError) throw new HttpError(503, 'Could not charge the wallet.');
    if (result !== 'paid') {
      if (result === 'insufficient') throw new HttpError(409, 'Your wallet balance is not enough for this invoice.');
      if (result === 'disabled') throw new HttpError(409, 'Wallet auto-pay is disabled. Enable it or pay with Paystack.');
      if (result === 'payment_pending') throw new HttpError(409, 'This invoice already has a pending payment attempt.');
      throw new HttpError(409, 'This invoice cannot be paid from the wallet right now.');
    }

    res.status(200).json({ status: 'paid', amountMinor: chargeMinor });
  } catch (error) {
    handleError(res, error);
  }
}
