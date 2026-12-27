import type { ApiRequest, ApiResponse } from '../../server/vercel';
import { HttpError, authenticate, bodyObject, handleError, requireMethod, serviceClient } from '../../server/supabase.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const { user } = await authenticate(req);
    const body = bodyObject(req.body);
    const enabled = body.enabled === true;

    const admin = serviceClient();
    const { data: client, error: clientError } = await admin
      .from('clients')
      .select('id')
      .eq('auth_user_id', user.id)
      .maybeSingle();
    if (clientError) throw new HttpError(503, 'Could not find your client account.');
    if (!client) throw new HttpError(403, 'Your account is not linked to a client.');

    if (enabled) {
      const { count, error: cardError } = await admin
        .from('payment_authorizations')
        .select('id', { count: 'exact', head: true })
        .eq('client_id', client.id)
        .eq('active', true)
        .eq('reusable', true);
      if (cardError) throw new HttpError(503, 'Could not verify your saved card.');
      if (!count) throw new HttpError(409, 'Add a reusable card before enabling automatic charging.');
    }

    const { error: updateError } = await admin
      .from('clients')
      .update({ auto_charge_enabled: enabled })
      .eq('id', client.id);
    if (updateError) throw new HttpError(503, 'Could not update your automatic-charging setting.');
    res.status(200).json({ enabled });
  } catch (error) {
    handleError(res, error);
  }
}
