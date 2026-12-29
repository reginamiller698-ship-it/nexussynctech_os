import type { ApiRequest, ApiResponse } from '../../server/vercel.js';
import { lookupTransaction } from '../../server/paystack.mjs';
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
    if (role !== 'client') throw new HttpError(403, 'Only client accounts can verify wallet top-ups.');

    const body = bodyObject(req.body);
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!/^NST-TOPUP-[0-9a-f-]{36}$/i.test(reference)) {
      throw new HttpError(400, 'Enter a valid wallet top-up reference.');
    }

    const admin = serviceClient();
    const { data: client, error: clientError } = await admin
      .from('clients')
      .select('id')
      .eq('auth_user_id', user.id)
      .maybeSingle();
    if (clientError) throw new HttpError(503, 'Could not verify wallet ownership.');
    if (!client) throw new HttpError(403, 'Your account is not linked to a client.');

    const { data: topup, error: topupError } = await admin
      .from('wallet_topups')
      .select('id, client_id, reference, amount_minor, currency, status')
      .eq('reference', reference)
      .maybeSingle();
    if (topupError) throw new HttpError(503, 'Could not load the wallet top-up.');
    if (!topup) throw new HttpError(404, 'Wallet top-up was not found.');
    if (topup.client_id !== client.id) throw new HttpError(403, 'You cannot verify this wallet top-up.');
    if (topup.status === 'paid') {
      res.status(200).json({ status: 'paid', amountMinor: topup.amount_minor });
      return;
    }

    const transaction = await lookupTransaction(reference);
    if (transaction.status === 'failed' || transaction.status === 'abandoned') {
      const { error } = await admin.rpc('mark_wallet_topup_failed', { p_reference: reference });
      if (error) throw new HttpError(503, 'Could not update the failed wallet top-up.');
      res.status(200).json({ status: 'failed', amountMinor: topup.amount_minor });
      return;
    }
    if (transaction.status !== 'success') {
      res.status(200).json({ status: 'pending', amountMinor: topup.amount_minor });
      return;
    }

    if (
      transaction.reference !== reference ||
      transaction.amount !== topup.amount_minor ||
      transaction.currency !== topup.currency ||
      transaction.metadata?.purpose !== 'wallet_topup' ||
      transaction.metadata?.wallet_topup_id !== topup.id ||
      transaction.metadata?.client_id !== client.id ||
      !user.email ||
      !transaction.customer?.email ||
      transaction.customer.email.toLowerCase() !== user.email.toLowerCase()
    ) {
      throw new HttpError(409, 'Verified payment details did not match this wallet top-up.');
    }

    const { error: creditError } = await admin.rpc('confirm_wallet_topup', {
      p_reference: reference,
      p_amount_minor: transaction.amount,
      p_currency: transaction.currency,
    });
    if (creditError) {
      console.error('Could not credit verified wallet top-up:', creditError);
      throw new HttpError(503, 'Paystack confirmed the top-up, but the wallet could not be updated yet.');
    }

    res.status(200).json({ status: 'paid', amountMinor: topup.amount_minor });
  } catch (error) {
    handleError(res, error);
  }
}
