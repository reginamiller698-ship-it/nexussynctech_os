import type { ApiRequest, ApiResponse } from '../../server/vercel.js';
import { checkWebsite, isManualWebsiteStatus, NON_MANUAL_WEBSITE_STATUS_FILTER, UnsafeWebsiteUrlError } from '../../server/site-check.mjs';
import { HttpError, env, handleError, requireMethod, serviceClient } from '../../server/supabase.mjs';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'GET');
    const authorization = req.headers.authorization;
    const cronSecret = env('CRON_SECRET');
    if (typeof authorization !== 'string' || authorization !== `Bearer ${cronSecret}`) {
      throw new HttpError(401, 'Invalid cron authorization.');
    }

    const admin = serviceClient();
    const { data: websites, error } = await admin
      .from('websites')
      .select('id, url, status, check_message')
      .not('url', 'is', null)
      .limit(500);
    if (error) throw new HttpError(503, 'Could not load websites for scheduled checks.');

    let checked = 0;
    let failed = 0;
    let skippedManual = 0;
    for (const website of websites ?? []) {
      if (isManualWebsiteStatus(website.status, website.check_message)) {
        skippedManual += 1;
        continue;
      }
      let result: Awaited<ReturnType<typeof checkWebsite>>;
      try {
        result = await checkWebsite(website.url);
        const { error: updateError } = await admin
          .from('websites')
          .update({
            status: result.online ? 'online' : 'offline',
            checked_at: new Date().toISOString(),
            check_message: result.message,
          })
          .eq('id', website.id)
          .or(NON_MANUAL_WEBSITE_STATUS_FILTER);
        if (updateError) {
          failed += 1;
          continue;
        }
        checked += 1;
      } catch (error) {
        failed += 1;
        if (error instanceof UnsafeWebsiteUrlError) {
          await admin
            .from('websites')
            .update({
              status: 'offline',
              checked_at: new Date().toISOString(),
              check_message: error.message,
            })
            .eq('id', website.id)
            .or(NON_MANUAL_WEBSITE_STATUS_FILTER);
        }
      }
    }
    res.status(200).json({ checked, failed, skippedManual });
  } catch (error) {
    handleError(res, error);
  }
}
