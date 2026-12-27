import { HttpError, env, serviceClient } from './supabase.mjs';

export class PaystackRejectedError extends HttpError {
  constructor() {
    super(502, 'Paystack rejected the checkout request. The invoice is still unpaid.');
  }
}

async function paystackRequest(path, init) {
  let response;
  try {
    response = await fetch(`https://api.paystack.co${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${env('PAYSTACK_SECRET_KEY')}`,
        'Content-Type': 'application/json',
        ...init?.headers,
      },
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    console.error('Paystack network request failed:', error);
    throw new HttpError(502, 'Could not reach Paystack. Please try again.');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new HttpError(502, 'Paystack returned an unreadable response.');
  }
  if (typeof result !== 'object' || result === null || !('status' in result)) {
    console.error('Paystack rejected a request:', response.status, result);
    throw new HttpError(502, 'Paystack could not complete the request.');
  }
  if (response.status >= 400 && response.status < 500) {
    throw new PaystackRejectedError();
  }
  if (!response.ok || result.status !== true) {
    console.error('Paystack rejected a request:', response.status, result);
    throw new HttpError(502, 'Paystack could not complete the request.');
  }
  return result;
}

export async function initializeTransaction(input) {
  const result = await paystackRequest('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({
      email: input.email,
      reference: input.reference,
      amount: input.amount,
      currency: input.currency,
      callback_url: input.callbackUrl,
      channels: input.invoiceId ? ['card', 'mobile_money'] : ['card'],
      metadata: input.invoiceId
        ? { invoice_id: input.invoiceId }
        : { purpose: 'card_authorization' },
    }),
  });
  const authorizationUrl = result.data?.authorization_url;
  if (!authorizationUrl) {
    throw new HttpError(502, 'Paystack did not return a checkout link.');
  }
  return authorizationUrl;
}

export async function lookupTransaction(reference) {
  const result = await paystackRequest(
    `/transaction/verify/${encodeURIComponent(reference)}`,
  );
  if (result.data?.reference !== reference) {
    throw new HttpError(409, 'Paystack returned a different payment reference.');
  }
  return result.data;
}

export async function verifyTransaction(reference) {
  const transaction = await lookupTransaction(reference);
  if (transaction.status !== 'success') {
    throw new HttpError(409, 'Paystack has not confirmed a successful payment for this reference.');
  }
  return transaction;
}

export async function chargeAuthorization(input) {
  const result = await paystackRequest('/transaction/charge_authorization', {
    method: 'POST',
    body: JSON.stringify({
      authorization_code: input.authorizationCode,
      email: input.email,
      amount: input.amount,
      currency: input.currency,
      reference: input.reference,
      metadata: { invoice_id: input.invoiceId, automated: true },
    }),
  });
  return result.data ?? {};
}

export async function markPaymentFailed(reference) {
  const { error } = await serviceClient().rpc('mark_paystack_payment_failed', {
    p_reference: reference,
  });
  if (error) {
    console.error('Could not mark Paystack payment failed:', error);
    throw new HttpError(503, 'Could not update the payment record.');
  }
}
