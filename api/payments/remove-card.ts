import type { ApiRequest, ApiResponse } from '../../server/vercel';
import { HttpError, authenticate, bodyObject, handleError, requireMethod, serviceClient } from '../../server/supabase.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const { user } = await authenticate(req);
    const body = bodyObject(req.body);
    const authorizationId = typeof body.authorizationId === 'string' ? body.authorizationId : '';
    if (!authorizationId) throw new HttpError(400, 'Choose a saved card.');

    const admin = serviceClient();
    const { data: client, error: clientError } = await admin
      .from('clients')
      .select('id')
      .eq('auth_user_id', user.id)
      .maybeSingle();
    if (clientError) throw new HttpError(503, 'Could not find your client account.');
    if (!client) throw new HttpError(403, 'Your account is not linked to a client.');

    const { error: removeError } = await admin
      .from('payment_authorizations')
      .update({ active: false })
      .eq('id', authorizationId)
      .eq('client_id', client.id);
    if (removeError) throw new HttpError(503, 'Could not remove the saved card.');

    await admin
      .from('clients')
      .update({ auto_charge_enabled: false })
      .eq('id', client.id);

    res.status(200).json({ removed: true });
  } catch (error) {
    handleError(res, error);
  }
}
