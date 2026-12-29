import { randomUUID } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../../server/vercel.js';
import {
  HttpError,
  authenticate,
  bodyObject,
  env,
  handleError,
  publicAppUrl,
  requireMethod,
  serviceClient,
} from '../../server/supabase.mjs';
import { initializeTransaction, markPaymentFailed, PaystackRejectedError } from '../../server/paystack.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  let reference: string | undefined;
  try {
    requireMethod(req, 'POST');
    const { user } = await authenticate(req);
    const body = bodyObject(req.body);
    const invoiceId = typeof body.invoiceId === 'string' ? body.invoiceId : '';
    const months = body.months === undefined ? 1 : body.months;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(invoiceId)) {
      throw new HttpError(400, 'Choose a valid invoice to pay.');
    }
    if (!Number.isSafeInteger(months) || typeof months !== 'number' || months < 1 || months > 12) {
      throw new HttpError(400, 'Choose between 1 and 12 months.');
    }
    if (!user.email) throw new HttpError(400, 'Your account needs an email address before you can pay.');
    env('PAYSTACK_SECRET_KEY');
    const callbackUrl = `${publicAppUrl()}/?payment=callback#Payments`;

    reference = `NST-${randomUUID()}`;
    const admin = serviceClient();
    const { data: paymentId, error: createError } = await admin.rpc('create_pending_payment', {
      p_user_id: user.id,
      p_invoice_id: invoiceId,
      p_reference: reference,
      p_months: months,
    });
    if (createError || !paymentId) {
      if (createError?.code === 'P0001') throw new HttpError(409, 'This invoice cannot be paid right now.');
      console.error('Could not create pending payment:', createError);
      throw new HttpError(503, 'Could not prepare the payment. Please retry.');
    }

    const { data: payment, error: paymentError } = await admin
      .from('payments')
      .select('amount_minor, currency, invoice_id')
      .eq('id', paymentId)
      .single();
    if (paymentError || !payment) {
      console.error('Could not load pending payment:', paymentError);
      await markPaymentFailed(reference);
      throw new HttpError(503, 'Could not prepare the payment. Please retry.');
    }

    try {
      const authorizationUrl = await initializeTransaction({
        email: user.email,
        reference,
        amount: payment.amount_minor,
        currency: payment.currency,
        callbackUrl,
        invoiceId: payment.invoice_id,
      });
      res.status(200).json({ authorizationUrl, reference });
    } catch (error) {
      if (error instanceof PaystackRejectedError) await markPaymentFailed(reference);
      else if (error instanceof HttpError) {
        throw new HttpError(
          error.status,
          `${error.message} The pending attempt is kept to prevent duplicate charges; check its status before retrying.`,
        );
      }
      throw error;
    }
  } catch (error) {
    handleError(res, error);
  }
}
