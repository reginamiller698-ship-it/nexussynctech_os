import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import ipaddr from 'ipaddr.js';

const TIMEOUT_MS = 8_000;

export class UnsafeWebsiteUrlError extends Error {}

export const NON_MANUAL_WEBSITE_STATUS_FILTER = 'check_message.is.null,and(check_message.neq."Manual status set to online by administrator",check_message.neq."Manual status set to offline by administrator")';

export function isManualWebsiteStatus(status, checkMessage) {
  return (status === 'online' || status === 'offline')
    && checkMessage === `Manual status set to ${status} by administrator`;
}

function publicAddress(address) {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}

export async function validatePublicHttpsUrl(value, resolveHost = lookup) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new UnsafeWebsiteUrlError('Website URL is not valid.');
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443')
  ) {
    throw new UnsafeWebsiteUrlError('Website checks require a public HTTPS URL on port 443.');
  }

  let addresses;
  try {
    addresses = await resolveHost(url.hostname, { all: true, verbatim: true });
  } catch {
    return { url, address: null };
  }
  if (
    !Array.isArray(addresses) ||
    addresses.length === 0 ||
    addresses.some((entry) => !publicAddress(entry.address))
  ) {
    throw new UnsafeWebsiteUrlError('Website hostname must resolve only to public IP addresses.');
  }
  return { url, address: addresses[0] };
}

function requestStatus(url, address, method) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(
      {
        hostname: url.hostname,
        port: 443,
        method,
        path: `${url.pathname}${url.search}`,
        servername: url.hostname,
        headers: { 'User-Agent': 'NexusSyncTech-Website-Monitor/1.0' },
        lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
        timeout: TIMEOUT_MS,
      },
      (response) => {
        const statusCode = response.statusCode ?? 0;
        response.destroy();
        resolve(statusCode);
      },
    );
    request.once('timeout', () => request.destroy(new Error('Website check timed out.')));
    request.once('error', reject);
    request.end();
  });
}

export function classifyHttpStatus(statusCode) {
  return Number.isInteger(statusCode) && statusCode >= 100 && statusCode < 500;
}

export async function checkWebsite(value) {
  const { url, address } = await validatePublicHttpsUrl(value);
  if (!address) return { online: false, message: 'Website hostname could not be resolved.' };
  let statusCode;
  try {
    statusCode = await requestStatus(url, address, 'HEAD');
    if ([401, 403, 404, 405, 501].includes(statusCode)) {
      statusCode = await requestStatus(url, address, 'GET');
    }

  } catch {
    return { online: false, message: 'Website did not respond before the check timed out.' };
  }
  const reachedServer = classifyHttpStatus(statusCode);
  return {
    online: reachedServer,
    message: statusCode ? `HTTP ${statusCode}` : 'The website returned no HTTP status.',
  };
}
