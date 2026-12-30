import type { ApiRequest, ApiResponse } from '../../server/vercel.js';
import { checkWebsite, isManualWebsiteStatus, NON_MANUAL_WEBSITE_STATUS_FILTER, UnsafeWebsiteUrlError } from '../../server/site-check.mjs';
import { HttpError, authenticate, bodyObject, handleError, requireMethod, serviceClient } from '../../server/supabase.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'POST');
    const { user, role } = await authenticate(req);
    const body = bodyObject(req.body);
    const websiteId = typeof body.websiteId === 'string' ? body.websiteId : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(websiteId)) {
      throw new HttpError(400, 'Choose a valid website.');
    }

    const admin = serviceClient();
    const { data: website, error: websiteError } = await admin
      .from('websites')
      .select('id, client_id, url, status, checked_at, check_message')
      .eq('id', websiteId)
      .maybeSingle();
    if (websiteError) throw new HttpError(503, 'Could not load the website record.');
    if (!website) throw new HttpError(404, 'Website was not found.');
    if (role !== 'admin') {
      const { data: client, error: clientError } = await admin
        .from('clients')
        .select('id')
        .eq('auth_user_id', user.id)
        .maybeSingle();
      if (clientError) throw new HttpError(503, 'Could not verify website ownership.');
      if (!client || client.id !== website.client_id) throw new HttpError(403, 'You cannot check this website.');
    }

    if (isManualWebsiteStatus(website.status, website.check_message)) {
      res.status(200).json({
        status: website.status,
        checkedAt: website.checked_at,
        message: website.check_message,
        source: 'manual',
      });
      return;
    }

    const checkedAt = website.checked_at ? Date.parse(website.checked_at) : 0;
    if (checkedAt && Date.now() - checkedAt < 30_000) {
      res.status(200).json({ status: 'cached', checkedAt: website.checked_at });
      return;
    }

    let result: Awaited<ReturnType<typeof checkWebsite>>;
    try {
      result = await checkWebsite(website.url);
    } catch (checkError) {
      if (checkError instanceof UnsafeWebsiteUrlError) throw new HttpError(400, checkError.message);
      throw checkError;
    }
    const checkedAtNow = new Date().toISOString();
    const { data: updatedWebsite, error: updateError } = await admin
      .from('websites')
      .update({
        status: result.online ? 'online' : 'offline',
        checked_at: checkedAtNow,
        check_message: result.message,
      })
      .eq('id', website.id)
      .or(NON_MANUAL_WEBSITE_STATUS_FILTER)
      .select('id')
      .maybeSingle();
    if (updateError) {
      console.error('Could not update website check result:', updateError);
      throw new HttpError(503, 'The website was checked, but its status could not be saved.');
    }
    if (!updatedWebsite) {
      const { data: latestWebsite, error: latestError } = await admin
        .from('websites')
        .select('status, checked_at, check_message')
        .eq('id', website.id)
        .maybeSingle();
      if (latestError) throw new HttpError(503, 'Could not load the latest website status.');
      if (!latestWebsite) throw new HttpError(404, 'Website was removed during the check.');
      if (!isManualWebsiteStatus(latestWebsite.status, latestWebsite.check_message)) {
        throw new HttpError(503, 'The website status changed while it was being checked. Try again.');
      }
      res.status(200).json({
        status: latestWebsite.status,
        checkedAt: latestWebsite.checked_at,
        message: latestWebsite.check_message,
        source: 'manual',
      });
      return;
    }

    res.status(200).json({
      status: result.online ? 'online' : 'offline',
      checkedAt: checkedAtNow,
      message: result.message,
    });
  } catch (error) {
    handleError(res, error);
  }
}
