import type { IncomingMessage, ServerResponse } from 'node:http';
import { createClient } from '@supabase/supabase-js';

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

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let migrations = {
    profiles: false,
    clients: false,
    paymentAuthorizations: false,
  };
  let migrationError: string | null = null;
  let keyRole = 'unknown';

  if (supabaseUrl && serviceRole) {
    try {
      if (serviceRole.startsWith('eyJ')) {
        const payloadPart = serviceRole.split('.')[1];
        if (payloadPart) {
          const normalized = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
          const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
          const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as { role?: string };
          keyRole = payload.role === 'service_role' ? 'service_role'
            : payload.role === 'authenticated' ? 'publishable_or_authenticated'
            : payload.role ?? 'unknown';
        }
      } else if (serviceRole.startsWith('sb_secret_')) {
        keyRole = 'service_role_or_secret';
      } else if (serviceRole.startsWith('sb_publishable_')) {
        keyRole = 'publishable';
      }
    } catch {
      keyRole = 'unknown';
    }
    const admin = createClient(supabaseUrl, serviceRole, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const [profiles, clients, authorizations] = await Promise.all([
      admin.from('profiles').select('id').limit(1),
      admin.from('clients').select('id').limit(1),
      admin.from('payment_authorizations').select('id').limit(1),
    ]);
    migrations = {
      profiles: !profiles.error,
      clients: !clients.error,
      paymentAuthorizations: !authorizations.error,
    };
    const firstError = profiles.error || clients.error || authorizations.error;
    if (firstError) migrationError = firstError.code || firstError.message;
  }

  res.status(200).json({
    status: 'ok',
    supabaseUrl: Boolean(supabaseUrl),
    supabasePublishableKey: Boolean(
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_ANON_KEY
    ),
    supabaseServiceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    paystackSecret: Boolean(process.env.PAYSTACK_SECRET_KEY),
    appBaseUrl: Boolean(process.env.APP_BASE_URL),
    cronSecret: Boolean(process.env.CRON_SECRET),
    migrations,
    migrationError,
    keyRole,
  });
}
