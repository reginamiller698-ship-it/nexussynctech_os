import type { ApiRequest, ApiResponse } from '../server/vercel';
import { handleError, requireMethod } from '../server/supabase';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    requireMethod(req, 'GET');
    res.status(200).json({
      status: 'ok',
      supabaseUrl: Boolean(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL),
      supabasePublishableKey: Boolean(
        process.env.SUPABASE_PUBLISHABLE_KEY ||
        process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
        process.env.SUPABASE_ANON_KEY
      ),
      supabaseServiceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
      paystackSecret: Boolean(process.env.PAYSTACK_SECRET_KEY),
      appBaseUrl: Boolean(process.env.APP_BASE_URL),
      cronSecret: Boolean(process.env.CRON_SECRET),
    });
  } catch (error) {
    handleError(res, error);
  }
}
