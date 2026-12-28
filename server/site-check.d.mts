export class UnsafeWebsiteUrlError extends Error {}

export function validatePublicHttpsUrl(
  value: string,
  resolveHost?: (hostname: string, options: { all: true; verbatim: true }) => Promise<Array<{ address: string; family: number }>>,
): Promise<{ url: URL; address: { address: string; family: number } | null }>;

export function checkWebsite(value: string): Promise<{ online: boolean; message: string }>;
export function classifyHttpStatus(statusCode: number): boolean;
