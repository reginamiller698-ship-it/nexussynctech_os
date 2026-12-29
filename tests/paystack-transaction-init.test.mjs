import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeTransaction } from '../server/paystack.mjs';

test('initializes a wallet top-up with Paystack checkout channels and metadata', async () => {
  const originalFetch = globalThis.fetch;
  const originalSecret = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_inline_card_flow';
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.paystack.co/transaction/initialize');
    assert.equal(init.method, 'POST');
    const body = JSON.parse(init.body);
    assert.deepEqual(body.channels, ['card', 'mobile_money']);
    assert.deepEqual(body.metadata, {
      purpose: 'wallet_topup',
      wallet_topup_id: 'topup-id',
      client_id: 'client-id',
    });
    return new Response(JSON.stringify({
      status: true,
      data: {
        authorization_url: 'https://checkout.paystack.com/test',
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    const result = await initializeTransaction({
      email: 'client@example.com',
      reference: 'NST-TOPUP-test-reference',
      amount: 100,
      currency: 'GHS',
      callbackUrl: 'https://portal.example.com/#Profile',
      invoiceId: '',
      purpose: 'wallet_topup',
      channels: ['card', 'mobile_money'],
      metadata: {
        purpose: 'wallet_topup',
        wallet_topup_id: 'topup-id',
        client_id: 'client-id',
      },
    });
    assert.equal(result, 'https://checkout.paystack.com/test');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = originalSecret;
  }
});
