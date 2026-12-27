import type { ApiRequest, ApiResponse } from '../../server/vercel';
import { HttpError, authenticate, bodyObject, handleError, requireMethod, serviceClient } from '../../server/supabase.mjs';
import { verifyTransaction } from '../../server/paystack.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const { user } = await authenticate(req);
    const body = bodyObject(req.body);
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!/^NST-CARD-[0-9a-f-]{36}$/i.test(reference)) {
      throw new HttpError(400, 'Enter a valid card-authorization reference.');
    }

    const transaction = await verifyTransaction(reference);
    const authorization = transaction.authorization;
    if (
      !authorization?.authorization_code ||
      authorization.reusable !== true
    ) {
      throw new HttpError(409, 'Paystack did not return a reusable card authorization.');
    }

    const admin = serviceClient();
    const { data: client, error: clientError } = await admin
      .from('clients')
      .select('id')
      .eq('auth_user_id', user.id)
      .maybeSingle();
    if (clientError) throw new HttpError(503, 'Could not find your client account.');
    if (!client) throw new HttpError(403, 'Your account is not linked to a client.');

    const { error: saveError } = await admin
      .from('payment_authorizations')
      .upsert({
        client_id: client.id,
        authorization_code: authorization.authorization_code,
        reusable: true,
        card_type: authorization.card_type ?? null,
        last4: authorization.last4 ?? null,
        exp_month: authorization.exp_month ?? null,
        exp_year: authorization.exp_year ?? null,
        bank: authorization.bank ?? null,
        account_name: authorization.account_name ?? null,
        email: transaction.customer?.email ?? user.email ?? null,
        active: true,
      }, { onConflict: 'client_id,authorization_code' });
    if (saveError) throw new HttpError(503, 'The card authorization was verified but could not be saved.');

    res.status(200).json({ status: 'authorized', card: `${authorization.card_type ?? 'Card'} **** ${authorization.last4 ?? '----'}` });
  } catch (error) {
    handleError(res, error);
  }
}
