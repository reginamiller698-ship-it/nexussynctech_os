import { HttpError } from './supabase';

export class PaystackRejectedError extends HttpError {
  readonly status: number;
  constructor();
}

export type PaystackTransaction = {
  status?: string;
  reference?: string;
  amount?: number;
  currency?: string;
  customer?: { email?: string };
  metadata?: { purpose?: string; wallet_topup_id?: string; client_id?: string };
};

export function initializeTransaction(input: {
  email: string;
  reference: string;
  amount: number;
  currency: 'GHS';
  callbackUrl: string;
  invoiceId: string;
  purpose?: string;
  channels?: Array<'card' | 'mobile_money'>;
  metadata?: Record<string, string>;
}): Promise<string>;
export function lookupTransaction(reference: string): Promise<PaystackTransaction>;
export function verifyTransaction(reference: string): Promise<PaystackTransaction>;
export function markPaymentFailed(reference: string): Promise<void>;
