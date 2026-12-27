import type { ApiRequest, ApiResponse } from './vercel';

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string);
}

export type Principal = {
  user: { id: string; email?: string };
  role: 'admin' | 'client';
};

export function env(name: string): string;
export function envFallback(names: string[]): string;
export function serviceClient(): any;
export function authenticate(req: ApiRequest): Promise<Principal>;
export function handleError(res: ApiResponse, error: unknown): void;
export function requireMethod(req: ApiRequest, method: string): void;
export function requireAdmin(role: Principal['role']): void;
export function bodyObject(body: unknown): Record<string, unknown>;
export function publicAppUrl(): string;
