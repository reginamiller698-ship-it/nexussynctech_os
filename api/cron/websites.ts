import type { ApiRequest, ApiResponse } from '../../server/vercel.js';
import { checkWebsite, UnsafeWebsiteUrlError } from '../../server/site-check.mjs';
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
      .select('id, url')
      .not('url', 'is', null)
      .limit(500);
    if (error) throw new HttpError(503, 'Could not load websites for scheduled checks.');

    let checked = 0;
    let failed = 0;
    for (const website of websites ?? []) {
      let result: Awaited<ReturnType<typeof checkWebsite>>;
      try {
        result = await checkWebsite(website.url);
        await admin
          .from('websites')
          .update({
            status: result.online ? 'online' : 'offline',
            checked_at: new Date().toISOString(),
            check_message: result.message,
          })
          .eq('id', website.id);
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
            .eq('id', website.id);
        }
      }
    }
    res.status(200).json({ checked, failed });
  } catch (error) {
    handleError(res, error);
  }
}
