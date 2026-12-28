import assert from 'node:assert/strict';
import test from 'node:test';
import { publicAppUrl } from '../server/supabase.mjs';

function preserveEnvironment(t) {
  const keys = [
    'APP_BASE_URL',
    'VERCEL_ENV',
    'VERCEL_PROJECT_PRODUCTION_URL',
    'VERCEL_URL',
  ];
  const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
}

test('hosted invitations do not redirect to a local APP_BASE_URL', (t) => {
  preserveEnvironment(t);
  process.env.VERCEL_ENV = 'production';
  process.env.APP_BASE_URL = 'http://127.0.0.1:5173';
  process.env.VERCEL_PROJECT_PRODUCTION_URL = 'nexussynctech-os-phi.vercel.app';
  delete process.env.VERCEL_URL;

  assert.equal(publicAppUrl(), 'https://nexussynctech-os-phi.vercel.app');
});

test('local development can use its loopback APP_BASE_URL', (t) => {
  preserveEnvironment(t);
  process.env.VERCEL_ENV = 'development';
  process.env.APP_BASE_URL = 'http://127.0.0.1:5173';
  delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
  delete process.env.VERCEL_URL;

  assert.equal(publicAppUrl(), 'http://127.0.0.1:5173');
});
