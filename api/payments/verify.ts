import type { ApiRequest, ApiResponse } from '../../server/vercel.js';
import { HttpError, authenticate, bodyObject, handleError, serviceClient, requireMethod } from '../../server/supabase.mjs';
import { lookupTransaction, markPaymentFailed } from '../../server/paystack.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const { user, role } = await authenticate(req);
    const body = bodyObject(req.body);
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!/^NST-[0-9a-f-]{36}$/i.test(reference)) throw new HttpError(400, 'Enter a valid payment reference.');
    const action = body.action === 'cancel' ? 'cancel' : 'verify';

    const admin = serviceClient();
    const { data: payment, error: paymentError } = await admin
      .from('payments')
      .select('id, client_id, invoice_id, reference, amount_minor, currency, status')
      .eq('reference', reference)
      .maybeSingle();
    if (paymentError) throw new HttpError(503, 'Could not load the payment record.');
    if (!payment) throw new HttpError(404, 'Payment reference was not found.');
    if (role !== 'admin') {
      const { data: client, error: clientError } = await admin
        .from('clients')
        .select('id')
        .eq('auth_user_id', user.id)
        .maybeSingle();
      if (clientError) throw new HttpError(503, 'Could not verify payment ownership.');
      if (!client || client.id !== payment.client_id) throw new HttpError(403, 'You cannot view this payment.');
    }
    if (payment.status === 'paid') {
      res.status(200).json({ status: 'paid' });
      return;
    }
    if (action === 'cancel') {
      if (payment.status !== 'pending') throw new HttpError(409, 'Only pending payment attempts can be cancelled.');
      const { error: cancelError } = await admin.rpc('cancel_paystack_payment', { p_reference: reference });
      if (cancelError) throw new HttpError(503, 'Could not cancel the pending payment attempt.');
      res.status(200).json({ status: 'failed' });
      return;
    }

    const transaction = await lookupTransaction(reference);
    if (transaction.status === 'failed' || transaction.status === 'abandoned') {
      await markPaymentFailed(reference);
      res.status(200).json({ status: 'failed' });
      return;
    }
    if (transaction.status !== 'success') {
      res.status(200).json({ status: 'pending' });
      return;
    }
    if (
      typeof transaction.amount !== 'number' ||
      typeof transaction.currency !== 'string' ||
      transaction.amount !== payment.amount_minor ||
      transaction.currency !== payment.currency
    ) {
      console.error('Paystack payment amount or currency did not match the invoice:', reference);
      throw new HttpError(409, 'The payment details do not match this invoice. Contact support.');
    }

    const { error: confirmError } = await admin.rpc('confirm_paystack_payment', {
      p_reference: reference,
      p_amount_minor: transaction.amount,
      p_currency: transaction.currency,
    });
    if (confirmError) {
      console.error('Could not confirm verified Paystack payment:', confirmError);
      throw new HttpError(503, 'Paystack confirmed the payment, but the portal could not update it yet.');
    }
    res.status(200).json({ status: 'paid' });
  } catch (error) {
    handleError(res, error);
  }
}
