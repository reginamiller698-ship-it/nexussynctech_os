import type { ApiRequest, ApiResponse } from '../../server/vercel';
import {
  HttpError,
  authenticate,
  bodyObject,
  handleError,
  publicAppUrl,
  requireAdmin,
  requireMethod,
  serviceClient,
} from '../../server/supabase.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const { role } = await authenticate(req);
    requireAdmin(role);
    const body = bodyObject(req.body);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim() : null;

    if (name.length < 2 || name.length > 120) {
      throw new HttpError(400, 'Business name must be between 2 and 120 characters.');
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpError(400, 'Enter a valid client email address.');
    }
    if (phone && phone.length > 32) throw new HttpError(400, 'Phone number is too long.');

    const admin = serviceClient();
    const { data: existingClient, error: lookupError } = await admin
      .from('clients')
      .select('id')
      .eq('email', email)
      .maybeSingle();
    if (lookupError) throw new HttpError(503, 'Could not check whether this client already exists.');
    if (existingClient) throw new HttpError(409, 'A client account with that email already exists.');

    const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { full_name: name, account_setup_complete: false },
      redirectTo: `${publicAppUrl()}/?setup=invite`,
    });
    if (inviteError || !invited.user) {
      console.error('Supabase client invitation failed:', inviteError);
      throw new HttpError(502, 'Supabase could not send the client invitation.');
    }

    const { data: client, error: insertError } = await admin
      .from('clients')
      .insert({
        auth_user_id: invited.user.id,
        name,
        email,
        phone: phone || null,
      })
      .select('id, auth_user_id, name, email, phone, created_at')
      .single();

    if (insertError) {
      const { error: cleanupError } = await admin.auth.admin.deleteUser(invited.user.id);
      if (cleanupError) console.error('Could not clean up invited user after client creation failed:', cleanupError);
      if (insertError.code === '23505') throw new HttpError(409, 'A client account with that email already exists.');
      console.error('Supabase client record creation failed:', insertError);
      throw new HttpError(503, 'The client record could not be saved.');
    }

    res.status(201).json({ client });
  } catch (error) {
    handleError(res, error);
  }
}
