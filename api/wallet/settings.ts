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
    if (role !== 'client') throw new HttpError(403, 'Only client accounts can update wallet payment settings.');

    const body = bodyObject(req.body);
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'Choose whether wallet auto-pay is enabled.');

    const { data: client, error } = await serviceClient()
      .from('clients')
      .update({ wallet_auto_pay_enabled: body.enabled })
      .eq('auth_user_id', user.id)
      .select('id')
      .maybeSingle();
    if (error) throw new HttpError(503, 'Could not update your wallet auto-pay setting.');
    if (!client) throw new HttpError(403, 'Your account is not linked to a client.');

    res.status(200).json({ enabled: body.enabled });
  } catch (error) {
    handleError(res, error);
  }
}
