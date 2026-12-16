import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { createHmac, createHash, randomUUID } from 'node:crypto';
import { payments, verifyWebhook, paymentCode } from './payments.js';
import { deliverPending, ticketCode, qrPNG } from './tickets.js';
import { trackPending } from './analytics.js';
import { grantInsert } from './grants.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const workspace = '690000000000000000000002';
const secret = 'synthetic-signing-secret-for-local-tests';
const buyer = { ticket_id: 'entrada', name: 'María Torres', email: 'maria@example.com', document: '12345678', role: 'dev-flutter', consent: true };

// Execute the real migrations and queries against SQLite, with the small D1 call interface.
function database() {
  const sqlite = new DatabaseSync(':memory:');
  const migrations = new URL('./migrations/', import.meta.url);
  for (const file of readdirSync(migrations).filter((file) => file.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const db = {
    sqlite,
    calls: 0,
    prepare(sql) {
      return { bind(...values) {
        const stmt = sqlite.prepare(sql);
        return {
          first: async () => { db.calls++; return stmt.get(...values) ?? null; },
          all: async () => { db.calls++; return { success: true, results: stmt.all(...values) }; },
          run: async () => { db.calls++; return { success: true, meta: stmt.run(...values) }; },
          execute: () => ({ success: true, results: stmt.all(...values) }),
        };
      } };
    },
    async batch(statements) {
      db.calls++;
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((s) => s.execute());
        sqlite.exec('COMMIT');
        return results;
      } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
  return db;
}

function setup(t) {
  const db = database();
  t.after(() => db.sqlite.close());
  const env = {
    PAYMENTS_DB: db, PAYMENTS_ENABLED: 'true', STUDIO_API_BASE_URL: 'https://sandbox.api.360studio.app/v1',
    STUDIO_API_KEY: 'pk_test_synthetic_local_key', STUDIO_WORKSPACE_ID: workspace,
    STUDIO_PAYMENT_PREFIX: 'FCP', STUDIO_WEBHOOK_SECRET: secret,
  };
  const coupons = new Map();
  const requests = [];
  const verifications = [];
  globalThis.fetch = async (url, init) => {
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      const body = JSON.parse(init.body);
      verifications.push(body);
      return Response.json({ success: body.secret === env.TURNSTILE_SECRET_KEY && body.response === 'human-token' });
    }
    assert.equal(init.headers.Authorization, `Bearer ${env.STUDIO_API_KEY}`);
    assert.equal(init.headers['x-workspace-id'], workspace);
    assert.equal(init.redirect, 'manual');
    requests.push({ url, ...init });
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      let coupon = coupons.get(body.external_ref);
      if (!coupon) {
        const count = coupons.size + 1;
        coupon = {
          ...body, id: count.toString(16).padStart(24, '0'), workspace_id: workspace,
          payment_reference: `REF${count}`, status: 'active',
          payment_url: `https://360pay.pe/p/synthetic_${count}`,
          bank_deeplinks: { bcp: `https://360pay.pe/l/synthetic_${count}/bcp`, yape: null, interbank: null, bbva: null, scotiabank: null },
        };
        coupons.set(body.external_ref, coupon);
      }
      return Response.json({ success: true, data: coupon }, { status: 201 });
    }
    const id = url.split('/').at(-1);
    return Response.json({ success: true, data: [...coupons.values()].find((c) => c.id === id) });
  };
  return { env, db, coupons, requests, verifications };
}

function orderRequest(token = randomUUID(), data = buyer, method = 'POST', origin = 'https://flutterperu.com') {
  return new Request('https://flutterperu.com/api/payments/order', {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: origin },
    body: method === 'POST' ? JSON.stringify(data) : undefined,
  });
}

function signed(body, eventId = randomUUID(), signingSecret = secret, timestamp = new Date().toISOString()) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return new Request('https://flutterperu.com/api/payments/webhook', {
    method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-360Studio-Event-Id': eventId,
      'X-360Studio-Timestamp': timestamp,
      'X-360Studio-Signature': `sha256=${createHmac('sha256', signingSecret).update(`${timestamp}.${raw}`).digest('hex')}`,
    }, body: raw,
  });
}
function paidEvent(coupon, extra = {}) {
  return {
    event: 'payment_coupon.paid', version: 1, occurred_at: new Date().toISOString(),
    data: {
      payment_coupon_id: coupon.id, external_ref: coupon.external_ref,
      payment_reference: coupon.payment_reference, amount: coupon.amount, currency: 'PEN',
      paid_at: new Date().toISOString(), ...extra,
    },
  };
}
async function create(env, token = randomUUID(), data = buyer) {
  const response = await payments(orderRequest(token, data), env);
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()).order;
}

test('the only entry costs PEN 30 on the server; credentials and customer data stay private', async (t) => {
  const { env, requests } = setup(t);
  const catalog = await (await payments(new Request('https://flutterperu.com/api/payments/catalog'), env)).json();
  assert.deepEqual(catalog.tickets, [{ id: 'entrada', name: 'Entrada', amount: 30, currency: 'PEN' }]);
  const order = await create(env);
  assert.equal(order.amount, 30);
  assert.equal(order.currency, 'PEN');
  assert.equal(order.status, 'active');
  assert.equal(order.payment_coupon_code.length, 9);
  assert.match(order.payment_coupon_code, /^FCP[2-9A-HJ-NP-Z]{6}$/);
  assert.equal(order.payment_reference.startsWith('REF'), true);
  assert.equal(order.sandbox, true);
  assert.equal(JSON.stringify(order).includes(buyer.email), false);
  assert.equal(JSON.stringify(order).includes(env.STUDIO_API_KEY), false);
  assert.equal(JSON.parse(requests[0].body).amount, 30);
});

test('short codes reserve uniqueness before contacting the provider, including concurrent retries', async (t) => {
  const { env, db, requests, coupons } = setup(t);
  const reservedToken = randomUUID();
  const reservedId = createHash('sha256').update(reservedToken).digest('hex');
  const occupiedCode = paymentCode(env.STUDIO_PAYMENT_PREFIX, reservedId);
  const firstToken = randomUUID();
  const provider = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('offline before issuance'); };
  assert.equal((await payments(orderRequest(firstToken), env)).status, 502);
  db.sqlite.prepare("UPDATE payment_orders SET provider_request = json_set(provider_request, '$.payment_coupon_code', ?)").run(occupiedCode);
  globalThis.fetch = provider;
  const orders = await Promise.all([create(env, reservedToken), create(env, reservedToken)]);
  assert.deepEqual(orders[0], orders[1]);
  assert.notEqual(orders[0].payment_coupon_code, occupiedCode);
  assert.equal(coupons.size, 1);
  assert.equal(requests.every((request) => JSON.parse(request.body).payment_coupon_code !== occupiedCode), true);
});

test('previously reserved long codes remain unchanged on recovery', async (t) => {
  const { env, db, requests } = setup(t);
  const token = randomUUID();
  const provider = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('offline before issuance'); };
  assert.equal((await payments(orderRequest(token), env)).status, 502);
  const originalCode = 'FCP23456789ABCD';
  db.sqlite.prepare("UPDATE payment_orders SET provider_request = json_set(provider_request, '$.payment_coupon_code', ?)").run(originalCode);
  globalThis.fetch = provider;
  const response = await payments(orderRequest(token, null, 'GET'), env);
  assert.equal((await response.json()).order.payment_coupon_code, originalCode);
  assert.equal(JSON.parse(requests[0].body).payment_coupon_code, originalCode);
});

test('short codes respect every accepted prefix length and omit ambiguous characters', () => {
  for (let length = 1; length <= 6; length++) {
    const prefix = 'F'.repeat(length);
    const code = paymentCode(prefix, 'f'.repeat(64));
    assert.equal(code.length, length + 6);
    assert.match(code.slice(length), /^[2-9A-HJ-NP-Z]{6}$/);
    assert.ok(code.length <= 14);
  }
});

test('sandbox can issue and reconcile by polling without a webhook secret; production still requires it', async (t) => {
  const { env, db, coupons } = setup(t);
  delete env.STUDIO_WEBHOOK_SECRET;
  const catalog = () => payments(new Request('https://flutterperu.com/api/payments/catalog'), env).then((r) => r.json());
  assert.equal((await catalog()).enabled, true);
  const token = randomUUID();
  await create(env, token);
  const coupon = [...coupons.values()][0];
  coupon.status = 'paid';
  coupon.paid_at = new Date().toISOString();
  db.sqlite.exec('UPDATE payment_orders SET checked_at = 0');
  const response = await payments(orderRequest(token, null, 'GET'), env);
  assert.equal((await response.json()).order.status, 'paid');
  assert.equal((await payments(signed([paidEvent(coupon)]), env)).status, 503);
  env.STUDIO_API_BASE_URL = 'https://api.360studio.app/v1';
  env.STUDIO_API_KEY = 'pk_live_synthetic_key';
  assert.equal((await catalog()).enabled, false);
});

test('price overrides, invalid buyers, cross-origin writes and invalid tokens cannot issue coupons', async (t) => {
  const { env, requests } = setup(t);
  for (const data of [{ ...buyer, amount: 1 }, { ...buyer, status: 'paid' }, { ...buyer, name: '1' }, { ...buyer, name: 'María' }, { ...buyer, document: '' }, { ...buyer, document: '123' }, { ...buyer, document: '12345678901234' }, { ...buyer, email: 'bad' }, { ...buyer, consent: false }, { ...buyer, ticket_id: 'missing' }, { ...buyer, website: 'bot' }]) {
    assert.equal((await payments(orderRequest(randomUUID(), data), env)).status, 400);
  }
  for (const ticket_id of ['01', '02', '03']) {
    assert.equal((await payments(orderRequest(randomUUID(), { ...buyer, ticket_id }), env)).status, 400);
  }
  assert.equal((await payments(orderRequest(randomUUID(), buyer, 'POST', 'https://evil.example'), env)).status, 403);
  assert.equal((await payments(orderRequest('guess'), env)).status, 401);
  assert.equal(requests.length, 0);
});

test('duplicate submits reuse one coupon and reject changed buyer data', async (t) => {
  const { env, coupons } = setup(t);
  const token = randomUUID();
  const first = await create(env, token);
  assert.deepEqual(await create(env, token), first);
  assert.equal(coupons.size, 1);
  assert.equal((await payments(orderRequest(token, { ...buyer, email: 'otra@example.com' }), env)).status, 409);
  assert.equal((await payments(orderRequest(token, { ...buyer, role: 'estudiante' }), env)).status, 409);
  assert.equal((await payments(orderRequest(token, { ...buyer, document: '87654321' }), env)).status, 409);
});

test('the identity document is required, normalized and kept private', async (t) => {
  const { env, db, requests } = setup(t);
  const response = await payments(orderRequest(randomUUID(), { ...buyer, document: undefined }), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'document');
  const order = await create(env, randomUUID(), { ...buyer, document: ' 12 345-678 ' });
  const saved = db.sqlite.prepare('SELECT customer_document FROM payment_orders WHERE payment_coupon_code = ?').get(order.payment_coupon_code);
  assert.equal(saved.customer_document, '12345678');
  const passport = await create(env, randomUUID(), { ...buyer, email: 'ana@example.com', document: 'ab123456' });
  assert.equal(db.sqlite.prepare('SELECT customer_document FROM payment_orders WHERE payment_coupon_code = ?').get(passport.payment_coupon_code).customer_document, 'AB123456');
  assert.equal(JSON.stringify(requests).includes('12345678'), false, 'the document never goes to 360Pay');
  assert.equal(JSON.stringify(order).includes('12345678'), false, 'nor back to the page');
});

test('attendee roles are validated and kept with the order without changing the provider payload', async (t) => {
  const { env, db, requests } = setup(t);
  for (const role of [undefined, '', 'unknown', { role: 'estudiante' }]) {
    const response = await payments(orderRequest(randomUUID(), { ...buyer, role }), env);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'role');
  }
  assert.equal(requests.length, 0);
  for (const role of ['estudiante', 'dev-flutter', 'dev-otro', 'diseno-producto', 'lider-empresa', 'otro']) {
    const order = await create(env, randomUUID(), { ...buyer, role, email: `${role}@example.com` });
    const saved = db.sqlite.prepare('SELECT customer_role, amount_minor FROM payment_orders WHERE payment_coupon_code = ?').get(order.payment_coupon_code);
    assert.equal(saved.customer_role, role);
    assert.equal(saved.amount_minor, 3000);
    assert.equal(Object.hasOwn(JSON.parse(requests.at(-1).body), 'role'), false);
    assert.equal(Object.hasOwn(order, 'customer_role'), false);
  }
});

test('a lost provider response replays the exact persisted payload and external_ref', async (t) => {
  const { env, coupons, requests } = setup(t);
  const token = randomUUID();
  const provider = globalThis.fetch;
  globalThis.fetch = async (...args) => { await provider(...args); throw new Error('lost response'); };
  assert.equal((await payments(orderRequest(token), env)).status, 502);
  globalThis.fetch = provider;
  const order = await create(env, token);
  assert.equal(coupons.size, 1);
  assert.equal(order.status, 'active');
  assert.equal(requests[0].body, requests[1].body);
  assert.equal(requests[0].body.includes(token), false);
});

test('a reload recovers unfinished issuance with the saved request and no buyer resubmission', async (t) => {
  const { env, coupons, requests } = setup(t);
  const token = randomUUID();
  const provider = globalThis.fetch;
  globalThis.fetch = async (...args) => { await provider(...args); throw new Error('lost response'); };
  assert.equal((await payments(orderRequest(token), env)).status, 502);
  globalThis.fetch = provider;
  env.PAYMENTS_ENABLED = 'false';
  const response = await payments(orderRequest(token, null, 'GET'), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).order.status, 'active');
  assert.equal(coupons.size, 1);
  assert.equal(requests[0].body, requests[1].body);
});

test('provider redirects are rejected without forwarding credentials; the original order can be retried', async (t) => {
  const { env, db, coupons } = setup(t);
  const provider = globalThis.fetch;
  const token = randomUUID();
  let attempts = 0;
  globalThis.fetch = async (url, init) => {
    attempts++;
    assert.equal(new URL(url).hostname, 'sandbox.api.360studio.app');
    assert.equal(init.redirect, 'manual');
    return new Response(null, { status: 302, headers: { Location: 'https://other.example/collect' } });
  };
  const response = await payments(orderRequest(token), env);
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, 'provider_unavailable');
  assert.equal(attempts, 1);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM payment_orders').get().n, 1);
  globalThis.fetch = provider;
  await create(env, token);
  assert.equal(coupons.size, 1);
});

test('simultaneous identical requests keep one durable order and provider coupon', async (t) => {
  const { env, db, coupons } = setup(t);
  const token = randomUUID();
  const orders = await Promise.all([create(env, token), create(env, token)]);
  assert.deepEqual(orders[0], orders[1]);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM payment_orders').get().n, 1);
  assert.equal(coupons.size, 1);
});

test('pending_confirmation is not paid; authenticated polling reconciles payment without a webhook', async (t) => {
  const { env, db, coupons, requests } = setup(t);
  const token = randomUUID();
  await create(env, token);
  const coupon = [...coupons.values()][0];
  coupon.status = 'pending_confirmation';
  db.sqlite.exec('UPDATE payment_orders SET checked_at = 0');
  const get = () => payments(orderRequest(token, null, 'GET'), env).then((r) => r.json());
  assert.equal((await get()).order.status, 'pending_confirmation');
  const count = requests.length;
  await get();
  assert.equal(requests.length, count, 'the provider refresh is throttled');
  coupon.status = 'paid';
  coupon.paid_at = new Date().toISOString();
  db.sqlite.exec('UPDATE payment_orders SET checked_at = 0');
  assert.equal((await get()).order.status, 'paid');
});

test('another browser token cannot read an order', async (t) => {
  const { env } = setup(t);
  await create(env);
  assert.equal((await payments(orderRequest(randomUUID(), null, 'GET'), env)).status, 404);
});

test('signed multi-coupon delivery is fully persisted, including when external_ref is absent', async (t) => {
  const { env, db, coupons } = setup(t);
  await create(env);
  await create(env, randomUUID(), { ...buyer, email: 'otra@example.com' });
  const events = [...coupons.values()].map((c) => paidEvent(c));
  delete events[0].data.external_ref;
  assert.equal((await payments(signed(events), env)).status, 200);
  assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM payment_orders WHERE status = 'paid'").get().n, 2);
});

test('a 60-coupon delivery stays below D1 Free subrequest limits and confirms every order', async (t) => {
  const { env, db, coupons } = setup(t);
  env.PAYMENTS_CAPACITY = '100';
  for (let index = 1; index <= 60; index++) {
    const request = orderRequest(randomUUID(), { ...buyer, email: `group${index}@example.com` });
    request.headers.set('CF-Connecting-IP', `192.0.2.${index}`);
    const response = await payments(request, env);
    assert.equal(response.status, 200);
  }
  db.calls = 0;
  assert.equal((await payments(signed([...coupons.values()].map((coupon) => paidEvent(coupon))), env)).status, 200);
  assert.ok(db.calls <= 8, `webhook used ${db.calls} D1 calls`);
  assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM payment_orders WHERE status = 'paid'").get().n, 60);
  assert.equal(db.sqlite.prepare('SELECT count(DISTINCT ticket_code) AS n FROM payment_orders').get().n, 60, 'every entry gets its code in the same batch');
});

test('a concurrent conflicting receipt cannot apply a second payload under the same event ID', async (t) => {
  const { env, db, coupons } = setup(t);
  await create(env);
  const eventId = randomUUID();
  const batch = db.batch.bind(db);
  db.batch = async (statements) => {
    db.sqlite.prepare('INSERT INTO payment_webhook_events(event_id,body_hash,received_at) VALUES (?,?,?)')
      .run(eventId, 'another-signed-delivery', new Date().toISOString());
    return batch(statements);
  };
  assert.equal((await payments(signed([paidEvent([...coupons.values()][0])], eventId), env)).status, 409);
  assert.equal(db.sqlite.prepare('SELECT status FROM payment_orders').get().status, 'active');
  assert.equal(db.sqlite.prepare('SELECT body_hash FROM payment_webhook_events').get().body_hash, 'another-signed-delivery');
});

test('duplicate deliveries do not repeat effects or replace the first payment timestamp', async (t) => {
  const { env, db, coupons } = setup(t);
  await create(env);
  const event = paidEvent([...coupons.values()][0]);
  const id = randomUUID();
  assert.equal((await payments(signed([event], id), env)).status, 200);
  assert.equal((await payments(signed([event], id), env)).status, 200);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM payment_webhook_events').get().n, 1);
  assert.equal(db.sqlite.prepare('SELECT paid_at FROM payment_orders').get().paid_at, event.data.paid_at);
  event.data.paid_at = new Date(Date.now() + 1000).toISOString();
  assert.equal((await payments(signed([event], id), env)).status, 409);
});

test('one mismatched coupon rejects the entire batch without acknowledging it', async (t) => {
  const { env, db, coupons } = setup(t);
  await create(env);
  await create(env, randomUUID(), { ...buyer, email: 'otra@example.com' });
  const events = [...coupons.values()].map((c) => paidEvent(c));
  events[1].data.amount = 1;
  assert.equal((await payments(signed(events), env)).status, 409);
  assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM payment_orders WHERE status = 'paid'").get().n, 0);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM payment_webhook_events').get().n, 0);
});

test('database failure rolls back payment updates and event receipt, allowing a complete retry', async (t) => {
  const { env, db, coupons } = setup(t);
  await create(env);
  const events = [paidEvent([...coupons.values()][0])];
  const id = randomUUID();
  db.sqlite.exec(`CREATE TRIGGER reject_payment BEFORE UPDATE OF status ON payment_orders
    WHEN NEW.status = 'paid' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;`);
  assert.equal((await payments(signed(events, id), env)).status, 500);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM payment_webhook_events').get().n, 0);
  assert.equal(db.sqlite.prepare('SELECT status FROM payment_orders').get().status, 'active');
  db.sqlite.exec('DROP TRIGGER reject_payment');
  assert.equal((await payments(signed(events, id), env)).status, 200);
});

test('early webhook is retried until creation is durably linked', async (t) => {
  const { env, coupons } = setup(t);
  const token = randomUUID();
  const provider = globalThis.fetch;
  globalThis.fetch = async (...args) => { await provider(...args); throw new Error('lost response'); };
  await payments(orderRequest(token), env);
  const events = [paidEvent([...coupons.values()][0])];
  const id = randomUUID();
  assert.equal((await payments(signed(events, id), env)).status, 503);
  globalThis.fetch = provider;
  await create(env, token);
  assert.equal((await payments(signed(events, id), env)).status, 200);
});

test('unrelated coupons and webhook.test do not confirm conference orders', async (t) => {
  const { env, db, coupons } = setup(t);
  await create(env);
  const other = { ...[...coupons.values()][0], id: '990000000000000000000001', external_ref: 'another-system' };
  assert.equal((await payments(signed([paidEvent(other)]), env)).status, 200);
  assert.equal((await payments(signed({ event: 'webhook.test', version: 1, test: true }), env)).status, 200);
  assert.equal(db.sqlite.prepare('SELECT status FROM payment_orders').get().status, 'active');
});

test('raw-body signatures reject tampering, stale/future timestamps and wrong secrets; rotation works', async () => {
  const request = signed([{ example: 'body' }]);
  const raw = await request.text();
  assert.equal(await verifyWebhook(raw, request.headers, [secret]), true);
  assert.equal(await verifyWebhook(raw + ' ', request.headers, [secret]), false);
  assert.equal(await verifyWebhook(raw, request.headers, ['wrong']), false);
  assert.equal(await verifyWebhook(raw, request.headers, ['new-secret', secret]), true);
  assert.equal(await verifyWebhook(raw, request.headers, [secret], Date.now() + 600000), false);
  assert.equal(await verifyWebhook(raw, request.headers, [secret], Date.now() - 600000), false);
});

test('unsigned webhooks, wrong payment references and simulated production events cannot mark paid', async (t) => {
  const { env, db, coupons } = setup(t);
  await create(env);
  const coupon = [...coupons.values()][0];
  assert.equal((await payments(signed([paidEvent(coupon)], randomUUID(), 'wrong'), env)).status, 401);
  assert.equal((await payments(signed([paidEvent(coupon, { payment_reference: 'different' })]), env)).status, 409);
  env.STUDIO_API_BASE_URL = 'https://api.360studio.app/v1';
  assert.equal((await payments(signed([paidEvent(coupon, { simulated: true })]), env)).status, 409);
  assert.equal(db.sqlite.prepare('SELECT status FROM payment_orders').get().status, 'active');
});

test('a delayed provider response cannot downgrade a webhook-confirmed payment', async (t) => {
  const { env, db, coupons } = setup(t);
  const token = randomUUID();
  await create(env, token);
  const coupon = [...coupons.values()][0];
  const provider = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const response = await provider(...args); // captures the old active state
    assert.equal((await payments(signed([paidEvent(coupon)]), env)).status, 200);
    return response;
  };
  db.sqlite.exec('UPDATE payment_orders SET checked_at = 0');
  const response = await payments(orderRequest(token, null, 'GET'), env);
  assert.equal((await response.json()).order.status, 'paid');
});

test('sandbox and production keys cannot be mixed and disabled issuance leaves existing payments consultable', async (t) => {
  const { env, requests } = setup(t);
  const token = randomUUID();
  await create(env, token);
  env.PAYMENTS_ENABLED = 'false';
  assert.equal((await payments(orderRequest(randomUUID()), env)).status, 503);
  assert.equal((await payments(orderRequest(token, null, 'GET'), env)).status, 200);
  env.STUDIO_API_KEY = 'pk_live_synthetic_local_key';
  assert.equal((await payments(orderRequest(randomUUID()), env)).status, 503);
  assert.equal(requests.length, 1);
});

test('creation quotas limit new orders while preserving retries for existing orders', async (t) => {
  const { env, coupons } = setup(t);
  const first = randomUUID();
  await create(env, first);
  for (let i = 0; i < 9; i++) await create(env, randomUUID(), { ...buyer, email: `quota${i}@example.com` });
  assert.equal((await payments(orderRequest(), env)).status, 429);
  assert.equal((await payments(orderRequest(first), env)).status, 200);
  assert.equal(coupons.size, 10);
});

test('provider identity/amount mismatches are rejected and oversized bodies are bounded', async (t) => {
  const { env, db } = setup(t);
  const provider = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const data = await (await provider(...args)).json();
    data.data.amount = 1;
    return Response.json(data);
  };
  assert.equal((await payments(orderRequest(), env)).status, 502);
  assert.equal(db.sqlite.prepare('SELECT coupon_id FROM payment_orders').get().coupon_id, null);
  const request = orderRequest(randomUUID(), { ...buyer, name: 'x'.repeat(5000) });
  assert.equal((await payments(request, env)).status, 413);
});

test('with Turnstile on, only a verified browser can open a new order; retries of it skip the check', async (t) => {
  const { env, db, requests, verifications } = setup(t);
  Object.assign(env, { TURNSTILE_SITE_KEY: '0x4AAAAAAA-synthetic-site', TURNSTILE_SECRET_KEY: 'synthetic-turnstile-secret' });
  const catalog = await (await payments(new Request('https://flutterperu.com/api/payments/catalog'), env)).json();
  assert.equal(catalog.turnstile_site_key, env.TURNSTILE_SITE_KEY);
  for (const turnstile of [undefined, '', 'bot-token', 'x'.repeat(3000)]) {
    const response = await payments(orderRequest(randomUUID(), { ...buyer, turnstile }), env);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, 'verification');
  }
  assert.equal(requests.length, 0);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM payment_orders').get().n, 0);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM payment_rate_limits').get().n, 0, 'rejected bots spend no quota');
  const token = randomUUID();
  const order = await create(env, token, { ...buyer, turnstile: 'human-token' });
  const checks = verifications.length;
  assert.deepEqual(await create(env, token, { ...buyer, turnstile: 'already-used' }), order);
  assert.deepEqual(await create(env, token, buyer), order);
  assert.equal(verifications.length, checks);
  assert.equal(verifications.at(-1).secret, env.TURNSTILE_SECRET_KEY);
});

test('Turnstile outages fail closed, and half-configured keys disable the checkout', async (t) => {
  const { env } = setup(t);
  Object.assign(env, { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'synthetic-turnstile-secret' });
  const provider = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('turnstile')) throw new TypeError('network');
    return provider(url, init);
  };
  assert.equal((await payments(orderRequest(randomUUID(), { ...buyer, turnstile: 'human-token' }), env)).status, 503);
  const catalog = () => payments(new Request('https://flutterperu.com/api/payments/catalog'), env).then((r) => r.json());
  delete env.TURNSTILE_SITE_KEY;
  assert.equal((await catalog()).enabled, false);
  assert.equal((await payments(orderRequest(), env)).status, 503);
  env.TURNSTILE_SITE_KEY = 'site';
  Object.assign(env, { STUDIO_API_BASE_URL: 'https://api.360studio.app/v1', STUDIO_API_KEY: 'pk_live_synthetic_key' });
  assert.equal((await catalog()).enabled, true);
  delete env.TURNSTILE_SITE_KEY;
  delete env.TURNSTILE_SECRET_KEY;
  assert.equal((await catalog()).enabled, false, 'production requires Turnstile');
});

test('seats: unpaid orders hold a seat for a while, paid ones keep it, and a full room stops new orders', async (t) => {
  const { env, db, coupons } = setup(t);
  env.PAYMENTS_CAPACITY = '2';
  const catalog = () => payments(new Request('https://flutterperu.com/api/payments/catalog'), env).then((r) => r.json());
  const first = randomUUID();
  await create(env, first, { ...buyer, email: 'uno@example.com' });
  await create(env, randomUUID(), { ...buyer, email: 'dos@example.com' });
  assert.deepEqual([(await catalog()).seats_available, (await catalog()).sold_out], [false, false]);
  const held = await payments(orderRequest(randomUUID(), { ...buyer, email: 'tres@example.com' }), env);
  assert.equal(held.status, 409);
  assert.equal((await held.json()).error, 'seats_held');
  assert.equal(coupons.size, 2);
  // The existing buyer can still retry and poll while the room is full.
  assert.equal((await payments(orderRequest(first, { ...buyer, email: 'uno@example.com' }), env)).status, 200);
  assert.equal((await payments(orderRequest(first, null, 'GET'), env)).status, 200);
  // An abandoned order stops holding its seat after the hold window; a paid one never does.
  db.sqlite.exec("UPDATE payment_orders SET created_at = '2026-01-01T00:00:00.000Z' WHERE customer_email = 'dos@example.com'");
  const paid = [...coupons.values()].find((coupon) => coupon.customer_name === buyer.name && coupon.external_ref);
  assert.equal((await payments(signed([paidEvent(paid)]), env)).status, 200);
  assert.equal((await catalog()).seats_available, true);
  await create(env, randomUUID(), { ...buyer, email: 'tres@example.com' });
  db.sqlite.exec("UPDATE payment_orders SET status = 'paid'");
  assert.equal((await catalog()).sold_out, true);
  const soldOut = await payments(orderRequest(randomUUID(), { ...buyer, email: 'cuatro@example.com' }), env);
  assert.equal(soldOut.status, 409);
  assert.equal((await soldOut.json()).error, 'sold_out');
});

test('simultaneous buyers cannot overfill the room', async (t) => {
  const { env, db } = setup(t);
  env.PAYMENTS_CAPACITY = '3';
  const responses = await Promise.all(Array.from({ length: 8 }, (_, i) => {
    const request = orderRequest(randomUUID(), { ...buyer, email: `rush${i}@example.com` });
    request.headers.set('CF-Connecting-IP', `198.51.100.${i}`);
    return payments(request, env);
  }));
  assert.equal(responses.filter((r) => r.status === 200).length, 3);
  assert.equal(responses.filter((r) => r.status === 409).length, 5);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM payment_orders').get().n, 3);
});

test('one email address can hold only a few unpaid orders at a time', async (t) => {
  const { env, db } = setup(t);
  for (let i = 0; i < 3; i++) await create(env);
  const limited = await payments(orderRequest(), env);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, 'email_limit');
  await create(env, randomUUID(), { ...buyer, email: 'MARIA2@example.com ' });
  db.sqlite.exec(`UPDATE payment_orders SET status = 'paid' WHERE customer_email = '${buyer.email}'`);
  await create(env);
});

function mailer(fail = false) {
  const sent = [];
  return { sent, send: async (message) => {
    if (fail) throw Object.assign(new Error('synthetic failure'), { code: 'E_DELIVERY_FAILED' });
    sent.push(message);
    return { messageId: `msg-${sent.length}` };
  } };
}
async function paidOrder(env, coupons) {
  const token = randomUUID();
  const order = await create(env, token);
  const coupon = [...coupons.values()].find((c) => c.payment_reference === order.payment_reference);
  const waits = [];
  assert.equal((await payments(signed([paidEvent(coupon)]), env, { waitUntil: (p) => waits.push(p) })).status, 200);
  await Promise.all(waits);
  return token;
}
const status = async (env, token) => (await (await payments(orderRequest(token, null, 'GET'), env)).json()).order;

test('a paid order gets one entry code and one ticket email, even with the page closed', async (t) => {
  const { env, coupons } = setup(t);
  env.TICKET_EMAIL = mailer();
  env.TICKET_EMAIL_FROM = 'entradas@flutterperu.com';
  const token = randomUUID();
  const unpaid = await create(env, token);
  assert.equal(unpaid.ticket_code, undefined);
  assert.equal(unpaid.attendee, undefined);
  assert.equal(env.TICKET_EMAIL.sent.length, 1, 'the payment code went out first');
  const coupon = [...coupons.values()][0];
  const waits = [];
  assert.equal((await payments(signed([paidEvent(coupon)]), env, { waitUntil: (p) => waits.push(p) })).status, 200);
  assert.equal(waits.length, 1, 'the webhook answers first and delivers in the background');
  await Promise.all(waits);
  assert.equal(env.TICKET_EMAIL.sent.length, 2);
  const order = await status(env, token);
  assert.match(order.ticket_code, /^FC26-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  assert.deepEqual(order.attendee, { name: buyer.name, email: buyer.email });
  assert.equal(order.email, 'sent');
  const message = env.TICKET_EMAIL.sent[1];
  assert.deepEqual(message.to, { email: buyer.email, name: buyer.name });
  assert.equal(message.from.email, 'entradas@flutterperu.com');
  assert.match(message.subject, /^\[PRUEBA\] .*FC26-/);
  assert.ok(message.html.includes(order.ticket_code) && message.text.includes(order.ticket_code));
  assert.ok(message.html.includes('cid:ticket-qr'));
  assert.deepEqual([...message.attachments[0].content.subarray(0, 4)], [137, 80, 78, 71]);
  assert.match(message.attachments.at(-1).content, /DTSTART;TZID=America\/Lima:20261219T090000/);
  // Later checks, the cron and webhook replays never change the code or email twice.
  await status(env, token);
  await deliverPending(env);
  assert.equal((await status(env, token)).ticket_code, order.ticket_code);
  assert.equal(env.TICKET_EMAIL.sent.length, 2);
});

test('a failed ticket email shows on the page and is retried later', async (t) => {
  const { env, db, coupons } = setup(t);
  env.TICKET_EMAIL = mailer(true);
  env.TICKET_EMAIL_FROM = 'entradas@flutterperu.com';
  const token = await paidOrder(env, coupons);
  const order = await status(env, token);
  assert.equal(order.email, 'failed');
  assert.ok(order.ticket_code);
  env.TICKET_EMAIL = mailer();
  await deliverPending(env);
  assert.equal(env.TICKET_EMAIL.sent.length, 0, 'retries wait a couple of minutes');
  db.sqlite.exec('UPDATE payment_orders SET email_attempted_at = 0');
  await deliverPending(env);
  assert.deepEqual(env.TICKET_EMAIL.sent.map((m) => m.subject.includes('Tu entrada')), [true], 'a paid order is never sent its payment code');
  assert.equal((await status(env, token)).email, 'sent');
});

test('without email configured the entry is still issued and the page does not promise an email', async (t) => {
  const { env, db, coupons } = setup(t);
  const token = await paidOrder(env, coupons);
  const order = await status(env, token);
  assert.equal(order.email, 'off');
  assert.ok(order.ticket_code);
  // Orders paid before tickets existed get their code from the cron.
  db.sqlite.exec('UPDATE payment_orders SET ticket_code = NULL');
  await deliverPending(env);
  assert.ok(db.sqlite.prepare('SELECT ticket_code FROM payment_orders').get().ticket_code);
});

test('a new order emails its payment code once, after answering the buyer', async (t) => {
  const { env, db } = setup(t);
  env.TICKET_EMAIL = mailer();
  env.TICKET_EMAIL_FROM = 'entradas@flutterperu.com';
  const token = randomUUID();
  const waits = [];
  const response = await payments(orderRequest(token), env, { waitUntil: (p) => waits.push(p) });
  const { order } = await response.json();
  assert.equal(waits.length, 1, 'the email does not delay the payment code on the page');
  assert.equal(order.code_email, 'sending');
  await Promise.all(waits);
  assert.equal(env.TICKET_EMAIL.sent.length, 1);
  const [message] = env.TICKET_EMAIL.sent;
  assert.deepEqual(message.to, { email: buyer.email, name: buyer.name });
  assert.equal(message.subject, `[PRUEBA] Tu código de pago para FlutterConf Perú 2026: ${order.payment_coupon_code}`);
  for (const part of [message.html, message.text]) {
    assert.ok(part.includes(order.payment_coupon_code) && part.includes('S/'));
    assert.ok(part.includes(order.payment_url));
  }
  assert.ok(message.html.includes('¡Ya casi entras!'), 'without the hero PNG the title falls back to text');
  assert.equal((await status(env, token)).code_email, 'sent');
  // Replays of the same purchase, status checks and the cron do not send it again.
  await create(env, token);
  await deliverPending(env, 30);
  assert.equal(env.TICKET_EMAIL.sent.length, 1);
  assert.equal(JSON.stringify(order).includes(buyer.email), false, 'unpaid responses still carry no customer data');
  assert.equal(db.sqlite.prepare('SELECT coupon_email_status FROM payment_orders').get().coupon_email_status, 'sent');
});

test('a failed payment-code email is retried only while the seat is held and the order unpaid', async (t) => {
  const { env, db } = setup(t);
  env.TICKET_EMAIL = mailer(true);
  env.TICKET_EMAIL_FROM = 'entradas@flutterperu.com';
  const token = randomUUID();
  assert.equal((await create(env, token)).code_email, 'sending');
  assert.equal((await status(env, token)).code_email, 'failed');
  env.TICKET_EMAIL = mailer();
  await deliverPending(env, 30);
  assert.equal(env.TICKET_EMAIL.sent.length, 0, 'retries wait a couple of minutes');
  db.sqlite.exec('UPDATE payment_orders SET coupon_email_attempted_at = 0');
  await deliverPending(env, 30);
  assert.equal(env.TICKET_EMAIL.sent.length, 1);
  // Once the hold is over, a failed code email stays failed: the seat is no longer reserved.
  const late = randomUUID();
  env.TICKET_EMAIL = mailer(true);
  await create(env, late, { ...buyer, email: 'tarde@example.com' });
  env.TICKET_EMAIL = mailer();
  db.sqlite.exec(`UPDATE payment_orders SET coupon_email_attempted_at = 0, created_at = '2026-01-01T00:00:00.000Z'
    WHERE customer_email = 'tarde@example.com'`);
  await deliverPending(env, 30);
  await status(env, late);
  assert.equal(env.TICKET_EMAIL.sent.length, 0);
});

test('without email configured no payment code is emailed', async (t) => {
  const { env } = setup(t);
  const order = await create(env);
  assert.equal(order.code_email, 'off');
});

test('entry codes use the unambiguous alphabet and the QR is a valid PNG', async () => {
  assert.equal(ticketCode(new Uint8Array([0, 1, 2, 3, 28, 29, 30, 31])), 'FC26-2345-WXYZ');
  const png = await qrPNG('FC26-2345-WXYZ');
  assert.equal(new DataView(png.buffer).getUint32(16), 29 * 8);
});

/** Records PostHog batch requests; `fail` makes the next ones answer 503. */
function posthog(env) {
  env.POSTHOG_KEY = 'phc_synthetic_project_key';
  const captured = { events: [], requests: 0, fail: false };
  const provider = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (url !== 'https://us.i.posthog.com/batch/') return provider(url, init);
    captured.requests++;
    if (captured.fail) return new Response('unavailable', { status: 503 });
    const body = JSON.parse(init.body);
    assert.equal(body.api_key, env.POSTHOG_KEY);
    captured.events.push(...body.batch);
    return Response.json({ status: 1 });
  };
  return captured;
}

test('a paid order sends one anonymous ticket_paid to PostHog, whatever reports it', async (t) => {
  const { env, coupons } = setup(t);
  const captured = posthog(env);
  const token = randomUUID();
  await create(env, token);
  const coupon = [...coupons.values()][0];
  const delivery = paidEvent(coupon);
  assert.equal((await payments(signed([delivery]), env)).status, 200);
  assert.equal(captured.events.length, 1);
  const [event] = captured.events;
  assert.equal(event.event, 'ticket_paid');
  assert.equal(event.timestamp, delivery.data.paid_at);
  assert.match(event.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(event.distinct_id, /^order_[0-9a-f]{16}$/);
  assert.deepEqual(event.properties, {
    source: 'webhook', ticket: 'entrada', amount: 30, currency: 'PEN', role: buyer.role, sandbox: true,
    $process_person_profile: false, $lib: 'flutterconf-worker',
  });
  const sent = JSON.stringify(captured.events);
  for (const secret of [token, buyer.name, buyer.email, coupon.payment_coupon_code, coupon.payment_reference]) {
    assert.equal(sent.includes(secret), false);
  }
  // Replays, the buyer's page and the cron never count it twice.
  assert.equal((await payments(signed([delivery]), env)).status, 200);
  assert.equal((await payments(signed([paidEvent(coupon)]), env)).status, 200);
  await status(env, token);
  await trackPending(env);
  assert.equal(captured.events.length, 1);
  assert.equal(captured.requests, 1);
});

test('a payment found by the buyer\'s status check is tracked without a webhook', async (t) => {
  const { env, db, coupons } = setup(t);
  const captured = posthog(env);
  const token = randomUUID();
  await create(env, token);
  const coupon = [...coupons.values()][0];
  coupon.status = 'paid';
  coupon.paid_at = new Date().toISOString();
  db.sqlite.exec('UPDATE payment_orders SET checked_at = 0');
  const waits = [];
  await payments(orderRequest(token, null, 'GET'), env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.deepEqual(captured.events.map((e) => e.properties.source), ['status_check']);
});

test('a failed PostHog request is retried by the cron, which also backfills older payments', async (t) => {
  const { env, db, coupons } = setup(t);
  const token = randomUUID();
  await create(env, token);
  await create(env, randomUUID(), { ...buyer, email: 'otra@example.com' });
  // Paid before tracking existed: no key, no event, nothing claimed.
  assert.equal((await payments(signed([paidEvent([...coupons.values()][0])]), env)).status, 200);
  const captured = posthog(env);
  captured.fail = true;
  assert.equal((await payments(signed([paidEvent([...coupons.values()][1])]), env)).status, 200, 'PostHog never fails the webhook');
  assert.equal(captured.requests, 1);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM payment_orders WHERE paid_tracked_at IS NOT NULL').get().n, 0);
  captured.fail = false;
  await trackPending(env);
  assert.equal(captured.events.length, 2);
  assert.deepEqual(captured.events.map((e) => e.properties.source), ['cron', 'cron']);
  await trackPending(env);
  assert.equal(captured.requests, 2, 'nothing left to send');
});

test('a raffle entry is a free paid order: the cron issues and emails it, it takes a seat and is not a sale', async (t) => {
  const { env, db } = setup(t);
  env.TICKET_EMAIL = mailer();
  env.TICKET_EMAIL_FROM = 'entradas@flutterperu.com';
  const captured = posthog(env);
  const winner = { name: '  Ana   Quispe ', email: 'Ana@Example.com', dni: '4567 8912', by: "Comunidad de O'Brien" };
  const grant = (input) => grantInsert('raffle', input, { id: randomUUID(), now: new Date().toISOString() });
  db.sqlite.exec(grant(winner));
  db.sqlite.exec(grant(winner));
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM payment_orders').get().n, 1, 'the same winner and raffle is saved once');
  assert.throws(() => grant({ ...winner, by: '' }), /who ran the raffle/);
  assert.throws(() => grant({ ...winner, email: 'nope' }), /email/);
  assert.throws(() => grant({ ...winner, name: 'Ana' }), /surname/);
  assert.throws(() => grant({ ...winner, dni: '12' }), /DNI/);
  assert.throws(() => grant({ ...winner, dni: undefined }), /DNI/);
  await deliverPending(env);
  await trackPending(env);
  const order = db.sqlite.prepare('SELECT * FROM payment_orders').get();
  assert.equal(order.origin, 'raffle');
  assert.equal(order.origin_detail, "Comunidad de O'Brien");
  assert.equal(order.customer_name, 'Ana Quispe');
  assert.equal(order.customer_document, '45678912');
  assert.equal(order.customer_email, 'ana@example.com');
  assert.match(order.ticket_code, /^FC26-/);
  assert.equal(order.email_status, 'sent');
  const [message] = env.TICKET_EMAIL.sent;
  assert.ok(message.text.includes("Ganaste tu entrada en el sorteo de Comunidad de O'Brien"));
  assert.ok(message.html.includes('Sorteo') && !message.html.includes('Total pagado') && !message.text.includes('pago'));
  assert.ok(message.html.includes(order.ticket_code));
  assert.equal(captured.requests, 0, 'a raffle entry is never sent to PostHog as a sale');
  env.PAYMENTS_CAPACITY = '1';
  const catalog = await payments(new Request('https://flutterperu.com/api/payments/catalog'), env).then((r) => r.json());
  assert.equal(catalog.sold_out, true, 'the winner takes a seat');
  env.PAYMENTS_CAPACITY = '10';
  // Purchases default to origin 'purchase'.
  await create(env, randomUUID());
  assert.equal(db.sqlite.prepare("SELECT origin FROM payment_orders WHERE origin != 'raffle'").get().origin, 'purchase');
});

test('an organizer entry is emailed as a team ticket, takes no seat on sale and is not a sale', async (t) => {
  const { env, db } = setup(t);
  env.TICKET_EMAIL = mailer();
  env.TICKET_EMAIL_FROM = 'entradas@flutterperu.com';
  const captured = posthog(env);
  const grant = (input) => grantInsert('organizer', input, { id: randomUUID(), now: new Date().toISOString() });
  db.sqlite.exec(grant({ name: 'Rosa Huamán', email: 'rosa@example.com', dni: '12345678', by: 'Logística' }));
  db.sqlite.exec(grant({ name: 'Rosa Huamán', email: 'rosa@example.com', dni: '12345678' }));
  db.sqlite.exec(grant({ name: 'Luis Rojas', email: 'luis@example.com', dni: '12345678' }));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM payment_orders WHERE origin = 'organizer'").get().n, 2, 'one entry per organizer');
  assert.throws(() => grantInsert('speaker', { name: 'Ana Quispe', email: 'ana@example.com' }, { id: 'x', now: 'y' }), /unknown entry type/);
  await deliverPending(env);
  await trackPending(env);
  const [withRole, plain] = env.TICKET_EMAIL.sent;
  assert.ok(withRole.text.includes('entrada de organizador') && withRole.text.includes('Equipo: Organización · Logística'));
  assert.ok(plain.text.includes('Equipo: Organización\n'));
  assert.ok(!withRole.html.includes('Total pagado'));
  assert.equal(captured.requests, 0, 'organizer entries are never sent to PostHog as sales');
  env.PAYMENTS_CAPACITY = '1';
  const catalog = await payments(new Request('https://flutterperu.com/api/payments/catalog'), env).then((r) => r.json());
  assert.deepEqual([catalog.sold_out, catalog.seats_available], [false, true], 'the team does not use seats on sale');
  assert.equal((await payments(orderRequest(randomUUID(), buyer), env)).status, 200);
  assert.equal((await payments(orderRequest(randomUUID(), { ...buyer, email: 'otra@example.com' }), env)).status, 409);
});
