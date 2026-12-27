import type { IncomingMessage, ServerResponse } from 'node:http';

type HealthRequest = IncomingMessage;
type HealthResponse = ServerResponse & {
  status(statusCode: number): HealthResponse;
  json(body: unknown): HealthResponse;
};

export default async function handler(req: HealthRequest, res: HealthResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Use GET for this endpoint.' });
    return;
  }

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
}
