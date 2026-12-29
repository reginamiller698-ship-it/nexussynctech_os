import { randomUUID } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../../server/vercel';
import { initializeTransaction, PaystackRejectedError } from '../../server/paystack.mjs';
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

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const { user, role } = await authenticate(req);
    if (role !== 'client') throw new HttpError(403, 'Only client accounts can top up a wallet.');
    if (!user.email) throw new HttpError(400, 'Your account needs an email address before you can top up.');

    const body = bodyObject(req.body);
    const amountMinor = body.amountMinor;
    if (!Number.isSafeInteger(amountMinor) || typeof amountMinor !== 'number' || amountMinor < 100) {
      throw new HttpError(400, 'Enter a top-up amount of at least GH₵1.00.');
    }

    env('PAYSTACK_SECRET_KEY');
    const reference = `NST-TOPUP-${randomUUID()}`;
    const callbackUrl = `${publicAppUrl()}/?payment=wallet-topup&reference=${encodeURIComponent(reference)}#Profile`;
    const admin = serviceClient();
    const { data: client, error: clientError } = await admin
      .from('clients')
      .select('id')
      .eq('auth_user_id', user.id)
      .maybeSingle();
    if (clientError) throw new HttpError(503, 'Could not find your client account.');
    if (!client) throw new HttpError(403, 'Your account is not linked to a client.');

    const { data: topupId, error: topupError } = await admin.rpc('create_wallet_topup', {
      p_user_id: user.id,
      p_reference: reference,
      p_amount_minor: amountMinor,
    });
    if (topupError || typeof topupId !== 'string') {
      console.error('Could not create pending wallet top-up:', topupError);
      throw new HttpError(503, 'Could not prepare the wallet top-up.');
    }

    try {
      const authorizationUrl = await initializeTransaction({
        email: user.email,
        reference,
        amount: amountMinor,
        currency: 'GHS',
        callbackUrl,
        invoiceId: '',
        purpose: 'wallet_topup',
        channels: ['card', 'mobile_money'],
        metadata: {
          purpose: 'wallet_topup',
          wallet_topup_id: topupId,
          client_id: client.id,
        },
      });
      res.status(200).json({ authorizationUrl, reference });
    } catch (error) {
      if (error instanceof PaystackRejectedError) {
        const { error: updateError } = await admin.rpc('mark_wallet_topup_failed', {
          p_reference: reference,
        });
        if (updateError) {
          console.error('Could not mark rejected wallet top-up failed:', updateError);
          throw new HttpError(503, 'Paystack rejected the request and its pending top-up could not be updated.');
        }
      } else if (error instanceof HttpError) {
        throw new HttpError(
          error.status,
          `${error.message} The pending top-up is kept for verification; check your wallet before retrying.`,
        );
      }
      throw error;
    }
  } catch (error) {
    handleError(res, error);
  }
}
