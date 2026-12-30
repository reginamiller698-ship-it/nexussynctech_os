export class UnsafeWebsiteUrlError extends Error {}

export const NON_MANUAL_WEBSITE_STATUS_FILTER: string;
export function isManualWebsiteStatus(status: string, checkMessage: string | null): boolean;

export function validatePublicHttpsUrl(
  value: string,
  resolveHost?: (hostname: string, options: { all: true; verbatim: true }) => Promise<Array<{ address: string; family: number }>>,
): Promise<{ url: URL; address: { address: string; family: number } | null }>;

export function checkWebsite(value: string): Promise<{ online: boolean; message: string }>;
export function classifyHttpStatus(statusCode: number): boolean;
