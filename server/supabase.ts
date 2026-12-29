import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { Database } from '../src/lib/database.types.js';
import type { ApiRequest, ApiResponse } from './vercel.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Principal = {
  user: User;
  role: 'admin' | 'client';
};

export function env(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new HttpError(503, `Server configuration is missing ${name}.`);
  return value;
}

export function envFallback(names: string[]): string {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  throw new HttpError(503, `Server configuration is missing ${names.join(' or ')}.`);
}

export function serviceClient(): SupabaseClient<Database> {
  return createClient<Database>(
    envFallback(['SUPABASE_URL', 'VITE_SUPABASE_URL']),
    env('SUPABASE_SERVICE_ROLE_KEY'),
    {
    auth: { autoRefreshToken: false, persistSession: false },
    },
  );
}

export async function authenticate(req: ApiRequest): Promise<Principal> {
  const authorization = req.headers.authorization;
  const match = typeof authorization === 'string' ? /^Bearer ([^\s]+)$/.exec(authorization) : null;
  if (!match) throw new HttpError(401, 'Sign in to continue.');

  const authClient = createClient<Database>(
    envFallback(['SUPABASE_URL', 'VITE_SUPABASE_URL']),
    envFallback(['SUPABASE_PUBLISHABLE_KEY', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY']),
    {
    auth: { autoRefreshToken: false, persistSession: false },
    },
  );
  const { data, error } = await authClient.auth.getUser(match[1]);
  if (error || !data.user) throw new HttpError(401, 'Your session is invalid or expired. Sign in again.');

  const { data: profile, error: profileError } = await serviceClient()
    .from('profiles')
    .select('role')
    .eq('id', data.user.id)
    .maybeSingle();
  if (profileError) throw new HttpError(503, 'Could not verify your account permissions.');
  if (!profile) throw new HttpError(403, 'This account has not been set up for the portal.');

  return { user: data.user, role: profile.role };
}

export function handleError(res: ApiResponse, error: unknown): void {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }

  console.error('Portal API request failed:', error);
  res.status(500).json({ error: 'The request could not be completed. Please try again.' });
}

export function requireMethod(req: ApiRequest, method: string): void {
  if (req.method !== method) {
    throw new HttpError(405, `Use ${method} for this endpoint.`);
  }
}

export function requireAdmin(role: Principal['role']): void {
  if (role !== 'admin') throw new HttpError(403, 'Administrator access is required.');
}

export function bodyObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Send a valid JSON object.');
  }
  return body as Record<string, unknown>;
}

export function publicAppUrl(): string {
  const hosted = process.env.VERCEL_ENV === 'production' || process.env.VERCEL_ENV === 'preview';
  const isLocalHost = (hostname: string): boolean => (
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
  );
  const parse = (configured: string): URL => {
    try {
      return new URL(/^https?:\/\//.test(configured) ? configured : `https://${configured}`);
    } catch {
      throw new HttpError(503, 'APP_BASE_URL must be a valid public URL.');
    }
  };
  const configuredAppUrl = process.env.APP_BASE_URL?.trim();

  if (configuredAppUrl) {
    const url = parse(configuredAppUrl);
    if (!hosted || !isLocalHost(url.hostname)) {
      if (url.protocol !== 'https:' && !isLocalHost(url.hostname)) {
        throw new HttpError(503, 'APP_BASE_URL must use HTTPS outside local development.');
      }
      return url.origin;
    }
  }

  for (const name of ['VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL_URL']) {
    const configured = process.env[name]?.trim();
    if (!configured) continue;
    const url = parse(configured);
    if (isLocalHost(url.hostname)) continue;
    if (url.protocol !== 'https:') {
      throw new HttpError(503, `${name} must use HTTPS.`);
    }
    return url.origin;
  }

  throw new HttpError(
    503,
    hosted
      ? 'Set APP_BASE_URL to the public HTTPS address of the deployed portal.'
      : 'Server configuration is missing APP_BASE_URL or a Vercel deployment URL.',
  );
}
