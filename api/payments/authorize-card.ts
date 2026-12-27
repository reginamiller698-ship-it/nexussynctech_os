import { randomUUID } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../../server/vercel';
import { initializeTransaction } from '../../server/paystack.mjs';
import { HttpError, authenticate, handleError, publicAppUrl, requireMethod, serviceClient } from '../../server/supabase.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const { user } = await authenticate(req);
    if (!user.email) throw new HttpError(400, 'Your account needs an email address.');

    const admin = serviceClient();
    const { data: client, error } = await admin
      .from('clients')
      .select('id')
      .eq('auth_user_id', user.id)
      .maybeSingle();
    if (error) throw new HttpError(503, 'Could not find your client account.');
    if (!client) throw new HttpError(403, 'Your account is not linked to a client.');

    const reference = `NST-CARD-${randomUUID()}`;
    const authorizationUrl = await initializeTransaction({
      email: user.email,
      reference,
      amount: 100,
      currency: 'GHS',
      callbackUrl: `${publicAppUrl()}/?payment=card-authorization&reference=${encodeURIComponent(reference)}#Profile`,
      invoiceId: '',
    });
    res.status(200).json({ authorizationUrl, reference, clientId: client.id });
  } catch (error) {
    handleError(res, error);
  }
}
