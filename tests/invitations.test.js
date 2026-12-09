import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.ALLOW_EPHEMERAL_STORAGE = 'true';
process.env.VERCEL = '';

after(() => {
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM_EMAIL;
});

const { default: handler } = await import('../api/invitations.js');
const { default: healthHandler } = await import('../api/health.js');
const { default: paymentHandler } = await import('../api/payments.js');
const { checkStorage, getInvitation, saveInvitation, StorageNotConfiguredError } = await import('../api/_storage.js');

function invoke({ method, body, query = {}, userAgent = 'test-runner' }) {
  return new Promise((resolve) => {
    const result = { status: 200, headers: {}, body: null };
    const response = {
      setHeader(name, value) {
        result.headers[name] = value;
        return this;
      },
      status(code) {
        result.status = code;
        return this;
      },
      json(payload) {
        result.body = payload;
        resolve(result);
        return this;
      },
      send(payload) {
        result.body = payload;
        resolve(result);
        return this;
      },
    };

    handler({
      method,
      body,
      query,
      url: `/api/invitations?${new URLSearchParams(query).toString()}`,
      headers: { host: 'love-bomber.test', 'user-agent': userAgent },
    }, response);
  });
}

function invokePayment({ body, headers = {} }) {
  return new Promise((resolve) => {
    const result = { status: 200, headers: {}, body: null };
    const response = {
      setHeader(name, value) {
        result.headers[name] = value;
        return this;
      },
      status(code) {
        result.status = code;
        return this;
      },
      json(payload) {
        result.body = payload;
        resolve(result);
        return this;
      },
      send(payload) {
        result.body = payload;
        resolve(result);
        return this;
      },
    };

    paymentHandler({
      method: 'POST',
      body,
      url: '/api/payments',
      headers: { host: 'love-bomber.test', 'user-agent': 'test-runner', ...headers },
    }, response);
  });
}

function invokeHealth(method = 'GET') {
  return new Promise((resolve) => {
    const result = { status: 200, headers: {}, body: null };
    const response = {
      setHeader(name, value) {
        result.headers[name] = value;
        return this;
      },
      status(code) {
        result.status = code;
        return this;
      },
      json(payload) {
        result.body = payload;
        resolve(result);
        return this;
      },
      send(payload) {
        result.body = payload;
        resolve(result);
        return this;
      },
    };

    healthHandler({ method, headers: {} }, response);
  });
}

test('creates an invitation with a private status token', async () => {
  const created = await invoke({
    method: 'POST',
    body: {
      action: 'create',
      senderName: 'Ada',
      crushName: 'Tobi',
      senderEmail: 'ada@example.com',
      template: 'midnight',
      dateMode: 'suggestions',
      dateOptions: [{ date: '2099-08-20', time: '18:49' }],
    },
  });

  assert.equal(created.status, 201);
  assert.equal(created.body.success, true);
  assert.match(created.body.id, /^[A-Za-z0-9_-]+$/);
  assert.ok(created.body.manageToken);
  assert.equal(created.body.template, 'midnight');
  assert.equal(created.body.dateOptions.length, 1);
});

test('renders personalized social metadata for crawlers', async () => {
  const created = await invoke({
    method: 'POST',
    body: { action: 'create', senderName: 'Ada', crushName: 'Tobi' },
  });
  const botPage = await invoke({ method: 'GET', query: { id: created.body.id }, userAgent: 'WhatsApp' });

  assert.equal(botPage.status, 200);
  assert.match(botPage.body, /Tobi, you have a date invitation/);
  assert.match(botPage.body, /Ada created a personalized invitation/);
});

test('protects the creator status endpoint', async () => {
  const created = await invoke({
    method: 'POST',
    body: { action: 'create', senderName: 'A', crushName: 'B' },
  });
  const { id, manageToken } = created.body;

  const denied = await invoke({ method: 'GET', query: { id, mode: 'status', token: 'wrong' } });
  assert.equal(denied.status, 403);

  const status = await invoke({ method: 'GET', query: { id, mode: 'status', token: manageToken } });
  assert.equal(status.status, 200);
  assert.equal(status.body.isStatusView, true);
  assert.equal(status.body.manageTokenHash, undefined);
});

test('accepts an allowed suggested date and rejects another date', async () => {
  const created = await invoke({
    method: 'POST',
    body: {
      action: 'create',
      senderName: 'A',
      crushName: 'B',
      dateMode: 'suggestions',
      dateOptions: [{ date: '2099-08-20', time: '18:49' }],
    },
  });
  const { id } = created.body;

  const invalid = await invoke({
    method: 'POST',
    body: { action: 'respond', id, status: 'accepted', date: '2099-08-21', time: '18:49' },
  });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.code, 'DATE_OPTION_NOT_ALLOWED');

  const valid = await invoke({
    method: 'POST',
    body: { action: 'respond', id, status: 'accepted', date: '2099-08-20', time: '18:49' },
  });
  assert.equal(valid.status, 200);
  assert.equal(valid.body.status, 'accepted');
  assert.equal(valid.body.selectedDate, '2099-08-20');
});

test('updates an invitation only with its private token', async () => {
  const created = await invoke({
    method: 'POST',
    body: { action: 'create', senderName: 'A', crushName: 'B' },
  });
  const { id, manageToken } = created.body;

  const updated = await invoke({
    method: 'POST',
    body: {
      action: 'update',
      id,
      token: manageToken,
      senderName: 'A updated',
      crushName: 'B updated',
      template: 'sunset',
      dateMode: 'recipient',
    },
  });

  assert.equal(updated.status, 200);
  assert.equal(updated.body.myName, 'A updated');
  assert.equal(updated.body.template, 'sunset');
});

test('uses Upstash REST storage with a durable TTL when configured', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  process.env.UPSTASH_REDIS_REST_URL = 'https://example.upstash.io/';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'test-upstash-token';
  globalThis.fetch = async (url, options) => {
    const command = JSON.parse(options.body);
    requests.push({ url, options, command });
    if (command[0] === 'PING') return { ok: true, json: async () => ({ result: 'PONG' }) };
    if (command[0] === 'SET') return { ok: true, json: async () => ({ result: 'OK' }) };
    return { ok: true, json: async () => ({ result: JSON.stringify({ id: 'stored' }) }) };
  };

  try {
    assert.deepEqual(await checkStorage(), { provider: 'upstash', connected: true });
    await saveInvitation('durable-test', { id: 'stored' }, 123);
    assert.deepEqual(await getInvitation('durable-test'), { id: 'stored' });
    assert.equal(requests[0].url, 'https://example.upstash.io');
    assert.deepEqual(requests[1].command, ['SET', 'love-bomber:invitation:durable-test', JSON.stringify({ id: 'stored' }), 'EX', '123']);
    assert.deepEqual(requests[2].command, ['GET', 'love-bomber:invitation:durable-test']);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  }
});

test('does not silently fall back to memory storage on Vercel', async () => {
  const previousVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;

  try {
    await assert.rejects(checkStorage(), StorageNotConfiguredError);
  } finally {
    process.env.VERCEL = previousVercel;
  }
});

test('sends a recipient invitation through Resend with the private token', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  process.env.RESEND_API_KEY = 'test-resend-key';
  process.env.RESEND_FROM_EMAIL = 'Love Bomber <hello@example.com>';
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, text: async () => '' };
  };

  try {
    const created = await invoke({
      method: 'POST',
      body: { action: 'create', senderName: 'Ada', crushName: 'Tobi', customMessage: 'You make me smile.' },
    });
    const sent = await invoke({
      method: 'POST',
      body: {
        action: 'send_invitation_email',
        id: created.body.id,
        token: created.body.manageToken,
        recipientEmail: 'tobi@example.com',
      },
    });

    assert.equal(sent.status, 200);
    assert.deepEqual(sent.body.emailDelivery, { sent: true, status: 'sent' });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://api.resend.com/emails');
    const payload = JSON.parse(requests[0].options.body);
    assert.deepEqual(payload.to, ['tobi@example.com']);
    assert.equal(payload.from, 'Love Bomber <hello@example.com>');
    assert.match(payload.html, /You make me smile/);
    assert.match(payload.html, /Open your invitation/);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
  }
});

test('initializes and verifies a Flutterwave payment before enabling Pro features', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  process.env.FLW_SECRET_KEY = 'test-flutterwave-secret';
  process.env.FLW_PAYMENT_PLAN_CREATOR_USD = 'creator-plan-usd-123';
  process.env.FLW_PAYMENT_PLAN_CREATOR_NGN = 'creator-plan-ngn-123';
  process.env.FLW_WEBHOOK_HASH = 'test-webhook-hash';
  process.env.PRO_INVITATION_AMOUNT_USD = '25';
  process.env.PRO_CREATOR_MONTHLY_AMOUNT_USD = '9';
  process.env.PRO_INVITATION_AMOUNT_NGN = '2500';
  process.env.PRO_CREATOR_MONTHLY_AMOUNT_NGN = '1500';
  process.env.PAYMENT_CURRENCY = 'USD';
  process.env.APP_URL = 'https://love-bomber.example';
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.endsWith('/v3/payments')) {
      const payload = JSON.parse(options.body);
      return { ok: true, json: async () => ({ status: 'success', data: { link: 'https://checkout.flutterwave.com/test' , id: 77 }, payload }) };
    }
    return {
      ok: true,
      json: async () => ({
        status: 'success',
        data: {
          id: 987,
          status: 'successful',
          amount: 25,
          currency: 'USD',
          tx_ref: JSON.parse(requests[0].options.body).tx_ref,
          customer: { email: 'ada@example.com' },
        },
      }),
    };
  };

  try {
    const created = await invoke({
      method: 'POST',
      body: { action: 'create', senderName: 'Ada', crushName: 'Tobi', senderEmail: 'ada@example.com' },
    });
    const locked = await invoke({
      method: 'POST',
      body: {
        action: 'update',
        id: created.body.id,
        token: created.body.manageToken,
        senderName: 'Ada',
        crushName: 'Tobi',
        template: 'rose_gold',
        themeColor: '#123456',
        dressCode: 'Locked until Pro',
        dateMode: 'suggestions',
        dateOptions: [
          { date: '2099-08-20', time: '18:49' },
          { date: '2099-08-21', time: '18:49' },
          { date: '2099-08-22', time: '18:49' },
          { date: '2099-08-23', time: '18:49' },
        ],
      },
    });
    assert.equal(locked.status, 200);
    assert.equal(locked.body.template, 'classic');
    assert.equal(locked.body.color, '#800020');
    assert.equal(locked.body.dateOptions.length, 3);
    assert.equal(locked.body.dressCode, '');

    const initialized = await invokePayment({
      body: {
        action: 'initialize',
        invitationId: created.body.id,
        token: created.body.manageToken,
        plan: 'invitation',
        currency: 'USD',
        customerEmail: 'ada@example.com',
      },
    });
    assert.equal(initialized.status, 200);
    assert.equal(initialized.body.plan, 'invitation');
    assert.equal(initialized.body.amount, 25);
    assert.equal(initialized.body.currency, 'USD');

    const verified = await invokePayment({
      body: {
        action: 'verify',
        txRef: initialized.body.txRef,
        transactionId: '987',
        token: created.body.manageToken,
      },
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.success, true);
    assert.equal(verified.body.plan, 'invitation');
    assert.ok(verified.body.statusLink);

    const webhook = await invokePayment({
      body: { event: 'charge.completed', data: { id: 987, tx_ref: initialized.body.txRef } },
      headers: { 'verif-hash': 'test-webhook-hash' },
    });
    assert.equal(webhook.status, 200);
    assert.equal(webhook.body.processed, true);

    const upgraded = await invoke({ method: 'GET', query: { id: created.body.id } });
    assert.equal(upgraded.status, 200);
    assert.equal(upgraded.body.pro.active, true);
    assert.equal(upgraded.body.pro.plan, 'invitation');
    assert.ok(new Date(upgraded.body.expiresAt) > new Date(created.body.expiresAt));

    const edited = await invoke({
      method: 'POST',
      body: {
        action: 'update',
        id: created.body.id,
        token: created.body.manageToken,
        senderName: 'Ada',
        crushName: 'Tobi',
        template: 'rose_gold',
        themeColor: '#123456',
        dressCode: 'Wear something red',
        specialInstructions: 'Meet by the garden gate.',
        dateMode: 'suggestions',
        dateOptions: [
          { date: '2099-08-20', time: '18:49' },
          { date: '2099-08-21', time: '18:49' },
          { date: '2099-08-22', time: '18:49' },
          { date: '2099-08-23', time: '18:49' },
        ],
      },
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.template, 'rose_gold');
    assert.equal(edited.body.color, '#123456');
    assert.equal(edited.body.dateOptions.length, 4);
    assert.equal(edited.body.dressCode, 'Wear something red');
    assert.equal(edited.body.specialInstructions, 'Meet by the garden gate.');
    assert.equal(JSON.parse(requests[0].options.body).payment_plan, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.FLW_SECRET_KEY;
    delete process.env.FLW_PAYMENT_PLAN_CREATOR_USD;
    delete process.env.FLW_PAYMENT_PLAN_CREATOR_NGN;
    delete process.env.FLW_WEBHOOK_HASH;
    delete process.env.PRO_INVITATION_AMOUNT_USD;
    delete process.env.PRO_CREATOR_MONTHLY_AMOUNT_USD;
    delete process.env.PRO_INVITATION_AMOUNT_NGN;
    delete process.env.PRO_CREATOR_MONTHLY_AMOUNT_NGN;
    delete process.env.PAYMENT_CURRENCY;
    delete process.env.APP_URL;
  }
});

test('notifies the sender when the recipient responds', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  process.env.RESEND_API_KEY = 'test-resend-key';
  process.env.RESEND_FROM_EMAIL = 'Love Bomber <hello@example.com>';
  process.env.APP_URL = 'https://love-bomber.example';
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, text: async () => '' };
  };

  try {
    const created = await invoke({
      method: 'POST',
      body: { action: 'create', senderName: 'Ada', crushName: 'Tobi', senderEmail: 'ada@example.com' },
    });
    const response = await invoke({
      method: 'POST',
      body: { action: 'respond', id: created.body.id, status: 'declined' },
    });

    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    const payload = JSON.parse(requests[0].options.body);
    assert.deepEqual(payload.to, ['ada@example.com']);
    assert.match(payload.subject, /Tobi responded/);
    assert.match(payload.html, /No hard feelings/);
    assert.match(payload.html, /https:\/\/love-bomber\.example/);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
    delete process.env.APP_URL;
  }
});

test('reports local storage and email configuration through the health endpoint', async () => {
  const health = await invokeHealth();

  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.deepEqual(health.body.storage, { provider: 'memory', connected: true });
  assert.equal(health.body.email.configured, false);
  assert.equal(health.body.payment.configured, false);
});
