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
    if (role !== 'client') throw new HttpError(403, 'Only client accounts can cancel their payment attempts.');

    const body = bodyObject(req.body);
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!/^NST-[0-9a-f-]{36}$/i.test(reference)) {
      throw new HttpError(400, 'Enter a valid payment reference.');
    }

    const admin = serviceClient();
    const { data: payment, error: paymentError } = await admin
      .from('payments')
      .select('id, reference, status, client_id')
      .eq('reference', reference)
      .maybeSingle();
    if (paymentError) throw new HttpError(503, 'Could not load the payment attempt.');
    if (!payment) throw new HttpError(404, 'Payment attempt was not found.');

    const { data: client, error: clientError } = await admin
      .from('clients')
      .select('id')
      .eq('auth_user_id', user.id)
      .maybeSingle();
    if (clientError || !client || payment.client_id !== client.id) {
      throw new HttpError(403, 'You cannot cancel this payment attempt.');
    }
    if (payment.status !== 'pending') {
      throw new HttpError(409, 'Only pending payment attempts can be cancelled.');
    }

    const { error: cancelError } = await admin.rpc('cancel_paystack_payment', {
      p_reference: reference,
    });
    if (cancelError) throw new HttpError(503, 'Could not cancel the pending payment attempt.');

    res.status(200).json({ status: 'failed', reference });
  } catch (error) {
    handleError(res, error);
  }
}
