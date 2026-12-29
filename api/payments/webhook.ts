import type { ApiRequest, ApiResponse } from '../../server/vercel.js';
import { verifyPaystackSignature } from '../../server/paystack-signature.mjs';
import { HttpError, env, handleError, serviceClient, requireMethod } from '../../server/supabase.mjs';
import { markPaymentFailed, verifyTransaction } from '../../server/paystack.mjs';

export const config = { api: { bodyParser: false } };

async function readRawBody(req: ApiRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 1_048_576) throw new HttpError(413, 'Webhook request is too large.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const rawBody = await readRawBody(req);
    const validSignature = verifyPaystackSignature(
      rawBody,
      {
        'paystack-signature': headerValue(req.headers['paystack-signature']),
        'x-paystack-signature': headerValue(req.headers['x-paystack-signature']),
      },
      {
        webhookSecret: process.env.PAYSTACK_WEBHOOK_SECRET,
        secretKey: env('PAYSTACK_SECRET_KEY'),
      },
    );
    if (!validSignature) throw new HttpError(401, 'Webhook signature is invalid or expired.');

    let event: { event?: unknown; data?: { reference?: unknown } };
    try {
      event = JSON.parse(rawBody.toString('utf8')) as typeof event;
    } catch {
      throw new HttpError(400, 'Webhook body is not valid JSON.');
    }

    const reference = typeof event.data?.reference === 'string' ? event.data.reference : '';
    if (!reference) {
      res.status(200).json({ received: true });
      return;
    }

    if (event.event === 'charge.success') {
      const admin = serviceClient();
      if (reference.startsWith('NST-TOPUP-')) {
        const { data: topup, error: topupError } = await admin
          .from('wallet_topups')
          .select('id, client_id, amount_minor, currency, status')
          .eq('reference', reference)
          .maybeSingle();
        if (topupError) throw new HttpError(503, 'Could not load the wallet top-up.');
        if (!topup || topup.status === 'paid') {
          res.status(200).json({ received: true });
          return;
        }

        const transaction = await verifyTransaction(reference);
        if (
          transaction.reference !== reference ||
          transaction.amount !== topup.amount_minor ||
          transaction.currency !== topup.currency ||
          transaction.metadata?.purpose !== 'wallet_topup' ||
          transaction.metadata?.wallet_topup_id !== topup.id ||
          transaction.metadata?.client_id !== topup.client_id
        ) {
          console.error('Verified Paystack top-up did not match its wallet record:', reference);
          res.status(200).json({ received: true });
          return;
        }

        const { error: creditError } = await admin.rpc('confirm_wallet_topup', {
          p_reference: reference,
          p_amount_minor: transaction.amount,
          p_currency: transaction.currency,
        });
        if (creditError) {
          console.error('Could not credit verified wallet top-up:', creditError);
          throw new HttpError(503, 'The wallet top-up could not be credited yet.');
        }
        res.status(200).json({ received: true });
        return;
      }

      const { data: payment, error: paymentError } = await admin
        .from('payments')
        .select('amount_minor, currency, status')
        .eq('reference', reference)
        .maybeSingle();
      if (paymentError) throw new HttpError(503, 'Could not load the payment record.');
      if (!payment || payment.status === 'paid') {
        res.status(200).json({ received: true });
        return;
      }

      const transaction = await verifyTransaction(reference);
      if (typeof transaction.amount !== 'number' || typeof transaction.currency !== 'string') {
        throw new HttpError(502, 'Paystack returned incomplete payment details.');
      }
      if (transaction.amount !== payment.amount_minor || transaction.currency !== payment.currency) {
        console.error('Verified Paystack webhook did not match the invoice amount or currency:', reference);
        res.status(200).json({ received: true });
        return;
      }
      const { error } = await admin.rpc('confirm_paystack_payment', {
        p_reference: reference,
        p_amount_minor: transaction.amount,
        p_currency: transaction.currency,
      });
      if (error) {
        console.error('Could not apply verified Paystack webhook:', error);
        throw new HttpError(503, 'The payment record could not be updated yet.');
      }
    } else if (event.event === 'charge.failed') {
      if (reference.startsWith('NST-TOPUP-')) {
        const { error } = await serviceClient().rpc('mark_wallet_topup_failed', {
          p_reference: reference,
        });
        if (error) throw new HttpError(503, 'Could not update the failed wallet top-up.');
      } else {
        await markPaymentFailed(reference);
      }
    }

    res.status(200).json({ received: true });
  } catch (error) {
    handleError(res, error);
  }
}
