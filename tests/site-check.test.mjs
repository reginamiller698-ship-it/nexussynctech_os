import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyHttpStatus, isManualWebsiteStatus, validatePublicHttpsUrl } from '../server/site-check.mjs';

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

test('accepts HTTPS URLs whose DNS results are public', async () => {
  const target = await validatePublicHttpsUrl('https://example.com/health?full=1', publicDns);
  assert.equal(target.url.hostname, 'example.com');
  assert.equal(target.address.address, '93.184.216.34');
});

test('rejects non-HTTPS, alternate-port, credentialed, and malformed targets', async () => {
  for (const value of [
    'http://example.com',
    'https://example.com:8443',
    'https://user:pass@example.com',
    'not a url',
  ]) {
    await assert.rejects(() => validatePublicHttpsUrl(value, publicDns));
  }
});

test('rejects private, loopback, link-local, and mixed public/private DNS answers', async () => {
  for (const address of ['127.0.0.1', '10.0.0.5', '169.254.10.20', '::1', 'fd00::5']) {
    await assert.rejects(
      () => validatePublicHttpsUrl('https://example.com', async () => [{ address, family: address.includes(':') ? 6 : 4 }]),
    );
  }
  await assert.rejects(() =>
    validatePublicHttpsUrl('https://example.com', async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ]),
  );
});

test('HTTP client responses classify reachable sites even when protected or missing', async () => {
  for (const statusCode of [200, 301, 401, 403, 404]) {
    assert.equal(classifyHttpStatus(statusCode), true);
  }
  for (const statusCode of [500, 502, 503, 504]) {
    assert.equal(classifyHttpStatus(statusCode), false);
  }
});

test('recognizes only matching admin-set website statuses', () => {
  assert.equal(isManualWebsiteStatus('online', 'Manual status set to online by administrator'), true);
  assert.equal(isManualWebsiteStatus('offline', 'Manual status set to offline by administrator'), true);
  assert.equal(isManualWebsiteStatus('online', 'HTTP 200'), false);
  assert.equal(isManualWebsiteStatus('offline', 'Manual status set to online by administrator'), false);
  assert.equal(isManualWebsiteStatus('unknown', 'Manual status set to unknown by administrator'), false);
});
