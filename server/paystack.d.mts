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
  authorization_url?: string;
  access_code?: string;
  authorization?: {
    authorization_code?: string;
    reusable?: boolean;
    card_type?: string;
    last4?: string;
    exp_month?: string;
    exp_year?: string;
    bank?: string;
    account_name?: string;
  };
  customer?: { email?: string };
};

export function initializeTransaction(input: {
  email: string;
  reference: string;
  amount: number;
  currency: 'GHS';
  callbackUrl: string;
  invoiceId: string;
}): Promise<string>;
export function lookupTransaction(reference: string): Promise<PaystackTransaction>;
export function verifyTransaction(reference: string): Promise<PaystackTransaction>;
export function chargeAuthorization(input: {
  email: string;
  authorizationCode: string;
  reference: string;
  amount: number;
  currency: 'GHS';
  invoiceId: string;
}): Promise<PaystackTransaction>;
export function markPaymentFailed(reference: string): Promise<void>;
