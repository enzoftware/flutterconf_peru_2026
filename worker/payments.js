import tickets from '../src/content/tickets.json' with { type: 'json' };
import event from '../src/data/event.json' with { type: 'json' };
import { ROLES } from '../src/lib/registration.ts';
import {
  couponEmailDue, couponEmailState, deliverTicket, emailConfigured, emailState, sendCoupon, sendTicket, ticketStatement, EMAILS_PER_RUN,
} from './tickets.js';
import { analyticsConfigured, trackPaid } from './analytics.js';

const API_BASES = ['https://sandbox.api.360studio.app/v1', 'https://api.360studio.app/v1'];
const STATUSES = ['active', 'pending_confirmation', 'paid', 'voided'];
const encoder = new TextEncoder();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REF_PREFIX = 'flutterconf2026-';
const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
// An unpaid order holds a seat for this long. Its coupon stays payable afterwards (360Pay does not expire it),
// so a late payment still confirms, but the seat no longer blocks new buyers. A bot that hoards seats has to
// keep passing Turnstile and the quotas to hold them.
export const HOLD_MINUTES = 30;
// Unpaid orders one email address may hold at once; paid entries for friends are not limited.
const UNPAID_PER_EMAIL = 3;
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Six easy-to-read characters after the Business prefix; uniqueness is reserved in D1. */
export function paymentCode(prefix, seed) {
  let value = BigInt(`0x${seed}`);
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += CODE_ALPHABET[Number(value & 31n)];
    value >>= 5n;
  }
  return prefix + suffix;
}

class PaymentError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new PaymentError(code, status); };
const json = (body, status = 200) => Response.json(body, {
  status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' },
});
const query = (db, sql, ...args) => db.prepare(sql).bind(...args);
const hex = (buffer) => Array.from(new Uint8Array(buffer), (x) => x.toString(16).padStart(2, '0')).join('');
const hash = async (value) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));

function configured(env) {
  const base = env.STUDIO_API_BASE_URL;
  const sandbox = base === API_BASES[0];
  return API_BASES.includes(base) && Boolean(env.PAYMENTS_DB)
    && /^[0-9a-f]{24}$/i.test(env.STUDIO_WORKSPACE_ID ?? '')
    && /^[A-Z0-9]{1,6}$/.test(env.STUDIO_PAYMENT_PREFIX ?? '')
    && (env.STUDIO_API_KEY ?? '').startsWith(sandbox ? 'pk_test_' : 'pk_live_')
    // The page needs the public site key whenever the Worker verifies Turnstile, and the other way round.
    && Boolean(env.TURNSTILE_SITE_KEY) === Boolean(env.TURNSTILE_SECRET_KEY)
    && (sandbox || (Boolean(env.STUDIO_WEBHOOK_SECRET) && Boolean(env.TURNSTILE_SECRET_KEY)));
}

/** Event capacity from event.json; PAYMENTS_CAPACITY overrides it where test orders pile up (staging). */
function capacity(env) {
  const override = Number(env.PAYMENTS_CAPACITY);
  return Number.isSafeInteger(override) && override > 0 ? override : event.capacity;
}
const holdCutoff = () => new Date(Date.now() - HOLD_MINUTES * 60000).toISOString();

async function seats(env) {
  const row = await query(env.PAYMENTS_DB, `SELECT
    COUNT(*) FILTER (WHERE status = 'paid' AND origin != 'organizer') AS paid,
    COUNT(*) FILTER (WHERE status NOT IN ('paid', 'voided') AND created_at > ?) AS held
    FROM payment_orders`, holdCutoff()).first();
  const total = capacity(env);
  return { soldOut: row.paid >= total, remaining: Math.max(0, total - row.paid - row.held) };
}

function catalog() {
  return tickets.map((t) => ({ id: t.id, name: t.name, amount: t.price, currency: 'PEN' }));
}

async function readBody(request, max = 4096) {
  if (Number(request.headers.get('Content-Length') ?? 0) > max) fail('too_large', 413);
  const reader = request.body?.getReader();
  if (!reader) fail('bad_request');
  const chunks = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > max) { await reader.cancel(); fail('too_large', 413); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { fail('bad_request'); }
}

function parse(raw) {
  try { return JSON.parse(raw); } catch { fail('bad_request'); }
}

// DNI (8 digits), carné de extranjería or passport: the venue needs one on its guest list.
const DOCUMENT = /^[A-Z0-9]{6,12}$/;
/** Uppercase letters and digits only, so "12 345-678" and "12345678" are the same document. */
export const normalizeDocument = (value) => (typeof value === 'string' ? value.replace(/[\s.-]/g, '').toUpperCase() : '');

function validateBuyer(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object') fail('bad_request');
  // No price, currency, coupon ID or paid state can be set by a public caller.
  if (Object.keys(body).some((k) => !['ticket_id', 'name', 'email', 'document', 'role', 'consent', 'website', 'turnstile'].includes(k))) fail('bad_request');
  if (body.website) fail('bad_request');
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const document = normalizeDocument(body.document);
  // The venue's guest list needs given name and surname, so one word is not enough.
  if (name.length < 2 || name.length > 80 || !/ .*\p{L}/u.test(name) || !/^\p{L}[\p{L}\p{M}' .-]*$/u.test(name)) fail('name');
  if (email.length > 120 || !/^[a-z0-9_][a-z0-9._%+-]*@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(email)) fail('email');
  if (!DOCUMENT.test(document)) fail('document');
  if (!ROLES.includes(body.role)) fail('role');
  if (body.consent !== true) fail('consent');
  const ticket = tickets.find((t) => t.id === body.ticket_id);
  if (!ticket || !Number.isSafeInteger(Math.round(ticket.price * 100)) || ticket.price <= 0) fail('ticket');
  return { name, email, document, role: body.role, ticket };
}

async function orderId(request) {
  const token = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
  if (!UUID.test(token)) fail('unauthorized', 401);
  // The browser token never reaches 360Pay, logs, URLs or the database.
  return hash(token);
}

async function quota(request, db) {
  const minute = Math.floor(Date.now() / 60000);
  const ip = await hash(request.headers.get('CF-Connecting-IP') ?? 'local');
  const result = await db.batch([
    query(db, 'DELETE FROM payment_rate_limits WHERE minute < ?', minute - 60),
    query(db, `INSERT INTO payment_rate_limits(bucket, minute, hits) VALUES (?, ?, 1)
      ON CONFLICT(bucket) DO UPDATE SET hits = hits + 1 RETURNING hits`, `${ip}:${Math.floor(minute / 10)}`, minute),
    query(db, `INSERT INTO payment_rate_limits(bucket, minute, hits) VALUES (?, ?, 1)
      ON CONFLICT(bucket) DO UPDATE SET hits = hits + 1 RETURNING hits`, `global:${minute}`, minute),
  ]);
  if (result[1].results[0].hits > 10 || result[2].results[0].hits > 60) fail('rate_limited', 429);
}

/** Cloudflare Turnstile: a browser passed the challenge on this site. Only new orders need it. */
async function human(request, env, token) {
  if (!env.TURNSTILE_SECRET_KEY) return;
  if (typeof token !== 'string' || !token || token.length > 2048) fail('verification', 403);
  let result;
  try {
    const response = await fetch(TURNSTILE_VERIFY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: env.TURNSTILE_SECRET_KEY, response: token,
        remoteip: request.headers.get('CF-Connecting-IP') ?? undefined,
      }),
      signal: AbortSignal.timeout(5000),
    });
    result = await response.json();
  } catch { fail('verification_unavailable', 503); }
  if (result?.success !== true) fail('verification', 403);
}

async function studio(env, method, path, body) {
  let response;
  try {
    response = await fetch(`${env.STUDIO_API_BASE_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${env.STUDIO_API_KEY}`, 'x-workspace-id': env.STUDIO_WORKSPACE_ID, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Workers support manual/follow only. Reject redirects without following them or forwarding credentials.
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
  } catch { fail('provider_unavailable', 502); }
  if (!response.ok) fail(response.status === 409 ? 'provider_conflict' : 'provider_unavailable', 502);
  const result = await response.json().catch(() => null);
  if (result?.success !== true || !result.data) fail('provider_unavailable', 502);
  return result.data;
}

function safeLink(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? value : null;
  } catch { return null; }
}

function verifyCoupon(data, order, env) {
  const original = JSON.parse(order.provider_request);
  if (!/^[0-9a-f]{24}$/i.test(data.id ?? '') || !STATUSES.includes(data.status)
    || (order.coupon_id && data.id !== order.coupon_id)
    || data.workspace_id !== env.STUDIO_WORKSPACE_ID
    || data.external_ref !== order.external_ref || data.currency !== 'PEN'
    || !Number.isFinite(data.amount) || Math.abs(data.amount - order.amount_minor / 100) > 1e-9
    || data.payment_coupon_code !== original.payment_coupon_code
    || typeof data.payment_reference !== 'string' || !data.payment_reference || data.payment_reference.length > 14
    || (order.payment_reference && data.payment_reference !== order.payment_reference)) fail('provider_mismatch', 502);
}

async function saveCoupon(db, order, coupon) {
  const links = Object.fromEntries(Object.entries(coupon.bank_deeplinks ?? {}).map(([k, v]) => [k, safeLink(v)]));
  // A delayed GET or a simultaneous creation replay must never undo a confirmed payment.
  await query(db, `UPDATE payment_orders SET coupon_id = ?, payment_coupon_code = ?, payment_reference = ?,
    payment_url = ?, bank_deeplinks = ?, status = CASE WHEN status = 'paid' THEN status ELSE ? END,
    paid_at = COALESCE(paid_at, ?), checked_at = ? WHERE id = ?`,
  coupon.id, coupon.payment_coupon_code, coupon.payment_reference, safeLink(coupon.payment_url), JSON.stringify(links),
  coupon.status, coupon.status === 'paid' ? (coupon.paid_at ?? null) : null, Date.now(), order.id).run();
  return query(db, 'SELECT * FROM payment_orders WHERE id = ?', order.id).first();
}

function publicOrder(order, env) {
  return {
    ticket: order.ticket_name, amount: order.amount_minor / 100, currency: 'PEN', status: order.status,
    payment_coupon_code: order.payment_coupon_code, payment_reference: order.payment_reference,
    payment_url: order.payment_url, bank_deeplinks: JSON.parse(order.bank_deeplinks ?? '{}'),
    paid_at: order.paid_at, sandbox: env.STUDIO_API_BASE_URL === API_BASES[0],
    ...(order.status !== 'paid' && order.coupon_id && { code_email: couponEmailState(order, env) }),
    // Only a paid order carries the entry and the attendee details it was issued to.
    ...(order.status === 'paid' && {
      ticket_code: order.ticket_code, attendee: { name: order.customer_name, email: order.customer_email },
      email: emailState(order, env),
    }),
  };
}

async function recoverCoupon(order, env) {
  if (order.coupon_id) return order;
  const coupon = await studio(env, 'POST', '/payment-coupons', JSON.parse(order.provider_request));
  verifyCoupon(coupon, order, env);
  return saveCoupon(env.PAYMENTS_DB, order, coupon);
}

/** Email the payment code after the response, or right away where there is no execution context (tests). */
async function emailCoupon(env, ctx, order) {
  if (!couponEmailDue(order, env)) return;
  const delivery = sendCoupon(env, order.id, HOLD_MINUTES);
  if (ctx) ctx.waitUntil(delivery); else await delivery;
}

async function createOrder(request, env, ctx) {
  const id = await orderId(request);
  const body = parse(await readBody(request));
  const buyer = validateBuyer(body);
  const db = env.PAYMENTS_DB;
  let order = await query(db, 'SELECT * FROM payment_orders WHERE id = ?', id).first();
  if (!order) {
    if (env.PAYMENTS_ENABLED !== 'true') fail('disabled', 503);
    // Turnstile first: scripts are turned away before they spend the shared quota or touch D1.
    await human(request, env, body.turnstile);
    await quota(request, db);
    const cutoff = holdCutoff();
    const unpaid = await query(db, `SELECT COUNT(*) AS n FROM payment_orders
      WHERE customer_email = ? AND status NOT IN ('paid', 'voided') AND created_at > ?`, buyer.email, cutoff).first();
    if (unpaid.n >= UNPAID_PER_EMAIL) fail('email_limit', 429);
    const available = await seats(env);
    if (available.soldOut) fail('sold_out', 409);
    if (!available.remaining) fail('seats_held', 409);
    const now = new Date().toISOString();
    const externalRef = REF_PREFIX + id;
    // Reserve a short, unique code before emission. A collision only changes an unissued candidate;
    // any persisted request, including an older long code, remains immutable during retries.
    for (let attempt = 0; attempt < 8 && !order; attempt++) {
      const seed = attempt === 0 ? id : await hash(`${id}:${attempt}`);
      const providerRequest = JSON.stringify({
        payment_coupon_code: paymentCode(env.STUDIO_PAYMENT_PREFIX, seed), customer_name: buyer.name,
        amount: buyer.ticket.price, currency: 'PEN', external_ref: externalRef,
        description: `${event.name} — ${buyer.ticket.name}`,
        expiry_date: `${event.isoDate}T${event.start}:00-05:00`,
      });
      // The seat check is part of the insert, so simultaneous buyers cannot overfill the room.
      await query(db, `INSERT OR IGNORE INTO payment_orders
        (id, external_ref, ticket_id, ticket_name, amount_minor, customer_name, customer_email, customer_document, customer_role, consent_at, provider_request, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM payment_orders
          WHERE (status = 'paid' AND origin != 'organizer') OR (status != 'voided' AND status != 'paid' AND created_at > ?)) < ?`, id, externalRef, buyer.ticket.id, buyer.ticket.name,
      Math.round(buyer.ticket.price * 100), buyer.name, buyer.email, buyer.document, buyer.role, now, providerRequest, now, cutoff, capacity(env)).run();
      order = await query(db, 'SELECT * FROM payment_orders WHERE id = ?', id).first();
      if (!order) {
        const left = await seats(env);
        if (left.soldOut) fail('sold_out', 409);
        if (!left.remaining) fail('seats_held', 409);
      }
    }
    if (!order) fail('code_unavailable', 503);
  }
  if (order.ticket_id !== buyer.ticket.id || order.customer_name !== buyer.name || order.customer_email !== buyer.email) fail('order_conflict', 409);
  if (order.customer_role !== null && order.customer_role !== buyer.role) fail('order_conflict', 409);
  if (order.customer_document !== null && order.customer_document !== buyer.document) fail('order_conflict', 409);
  order = await recoverCoupon(order, env);
  await emailCoupon(env, ctx, order);
  return json({ ok: true, order: publicOrder(order, env) });
}

async function getOrder(request, env, ctx) {
  const id = await orderId(request);
  const db = env.PAYMENTS_DB;
  let order = await query(db, 'SELECT * FROM payment_orders WHERE id = ?', id).first();
  if (!order) fail('not_found', 404);
  // The original purchase already authorized issuance. Resume its exact persisted request after a reload,
  // even if the browser lost the form fields or the provider created the coupon before a connection failure.
  order = await recoverCoupon(order, env);
  if (order.coupon_id && ['active', 'pending_confirmation'].includes(order.status)) {
    // Claim the refresh atomically: concurrent tabs cannot bypass the 15-second provider interval.
    const claim = await query(db, `UPDATE payment_orders SET checked_at = ?
      WHERE id = ? AND checked_at < ? AND status IN ('active', 'pending_confirmation') RETURNING id`, Date.now(), id, Date.now() - 15000).first();
    if (claim) {
      const coupon = await studio(env, 'GET', `/payment-coupons/${encodeURIComponent(order.coupon_id)}`);
      verifyCoupon(coupon, order, env);
      order = await saveCoupon(db, order, coupon);
    }
  }
  if (order.status === 'paid' && (!order.ticket_code || order.email_status !== 'sent')) order = await deliverTicket(env, id);
  // Payments the webhook hasn't reported yet (or whose event failed) reach PostHog from here.
  if (analyticsConfigured(env) && order.status === 'paid' && !order.paid_tracked_at) {
    const tracking = trackPaid(env, [id], 'status_check');
    if (ctx) ctx.waitUntil(tracking); else await tracking;
  }
  // A payment-code email that failed is retried while the buyer keeps the page open.
  await emailCoupon(env, ctx, order);
  return json({ ok: true, order: publicOrder(order, env) });
}

export async function verifyWebhook(raw, headers, secrets, now = Date.now()) {
  const timestamp = headers.get('X-360Studio-Timestamp');
  const signature = headers.get('X-360Studio-Signature');
  const ms = Date.parse(timestamp ?? '');
  if (!timestamp || !/^sha256=[a-f0-9]{64}$/.test(signature ?? '') || !Number.isFinite(ms) || Math.abs(now - ms) > 300000) return false;
  const bytes = Uint8Array.from(signature.slice(7).match(/../g), (x) => parseInt(x, 16));
  for (const secret of secrets.filter(Boolean)) {
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    if (await crypto.subtle.verify('HMAC', key, bytes, encoder.encode(`${timestamp}.${raw}`))) return true;
  }
  return false;
}

async function webhook(request, env, ctx) {
  if (!env.PAYMENTS_DB || !env.STUDIO_WEBHOOK_SECRET) fail('disabled', 503);
  const raw = await readBody(request, 262144);
  if (!await verifyWebhook(raw, request.headers, [env.STUDIO_WEBHOOK_SECRET, env.STUDIO_WEBHOOK_PREVIOUS_SECRET])) fail('invalid_signature', 401);
  const eventId = request.headers.get('X-360Studio-Event-Id');
  if (!eventId || eventId.length > 160) fail('bad_request');
  const body = parse(raw);
  if (body?.event === 'webhook.test' && body.test === true) return json({ ok: true });
  if (!Array.isArray(body) || !body.length || body.length > 5000) fail('bad_request');
  const db = env.PAYMENTS_DB;
  const digest = await hash(raw);
  const previous = await query(db, 'SELECT body_hash FROM payment_webhook_events WHERE event_id = ?', eventId).first();
  if (previous) {
    if (previous.body_hash !== digest) fail('event_conflict', 409);
    return json({ ok: true });
  }
  const couponIds = [];
  const externalRefs = [];
  for (const item of body) {
    const data = item?.data;
    if (item?.event !== 'payment_coupon.paid' || item.version !== 1 || !data
      || typeof data.payment_coupon_id !== 'string' || typeof data.payment_reference !== 'string'
      || !Number.isFinite(data.amount) || data.currency !== 'PEN'
      || typeof data.paid_at !== 'string' || !Number.isFinite(Date.parse(data.paid_at))) fail('bad_request');
    if (data.external_ref && typeof data.external_ref !== 'string') fail('bad_request');
    couponIds.push(data.payment_coupon_id);
    if (data.external_ref) externalRefs.push(data.external_ref);
  }
  // One indexed lookup for the whole native delivery, rather than one D1 subrequest per coupon.
  const found = await query(db, `SELECT id, coupon_id, external_ref, payment_reference, amount_minor
    FROM payment_orders WHERE coupon_id IN (SELECT value FROM json_each(?))
    OR (coupon_id IS NULL AND external_ref IN (SELECT value FROM json_each(?)))`,
  JSON.stringify(couponIds), JSON.stringify(externalRefs)).all();
  const orders = new Map(found.results.filter((order) => order.coupon_id).map((order) => [order.coupon_id, order]));
  const pendingRefs = new Set(found.results.filter((order) => !order.coupon_id).map((order) => order.external_ref));
  const updates = [];
  const paid = [];
  for (const { data } of body) {
    const order = orders.get(data.payment_coupon_id);
    if (!order) {
      // A webhook may overtake the create response. Do not acknowledge our still-unlinked order.
      if (data.external_ref && pendingRefs.has(data.external_ref)) fail('order_not_ready', 503);
      continue; // The same Business may also collect payments unrelated to this conference.
    }
    if (data.payment_reference !== order.payment_reference || Math.abs(data.amount - order.amount_minor / 100) > 1e-9
      || (data.external_ref && data.external_ref !== order.external_ref)
      || (data.simulated === true && env.STUDIO_API_BASE_URL !== API_BASES[0])) fail('payment_mismatch', 409);
    updates.push(query(db, `UPDATE payment_orders SET status = 'paid', paid_at = COALESCE(paid_at, ?)
      WHERE id = ? AND status != 'paid' AND EXISTS
      (SELECT 1 FROM payment_webhook_events WHERE event_id = ? AND body_hash = ?)`, data.paid_at, order.id, eventId, digest));
    // A code collision rolls the whole delivery back and 360studio retries it with fresh codes.
    updates.push(ticketStatement(db, order.id));
    paid.push(order.id);
  }
  // D1 batch is one transaction: accept the entire delivery, including every coupon, or retry all of it.
  await db.batch([
    query(db, 'INSERT OR IGNORE INTO payment_webhook_events(event_id, body_hash, received_at) VALUES (?, ?, ?)', eventId, digest, new Date().toISOString()),
    ...updates,
  ]);
  // A different signed payload may have raced for the same event ID after the first receipt check.
  const receipt = await query(db, 'SELECT body_hash FROM payment_webhook_events WHERE event_id = ?', eventId).first();
  if (receipt?.body_hash !== digest) fail('event_conflict', 409);
  // The buyer may have closed the page: email the entries after acknowledging 360studio. A failure, or the rest
  // of a large grouped delivery, is picked up by the buyer's next status check or the cron, never a webhook retry.
  if (emailConfigured(env) && paid.length) {
    const delivery = Promise.all(paid.slice(0, EMAILS_PER_RUN).map((id) => sendTicket(env, id)));
    if (ctx) ctx.waitUntil(delivery); else await delivery;
  }
  // Server-side `ticket_paid` (worker/analytics.js): counts buyers who never return to the page.
  if (analyticsConfigured(env) && paid.length) {
    const tracking = trackPaid(env, paid, 'webhook');
    if (ctx) ctx.waitUntil(tracking); else await tracking;
  }
  return json({ ok: true });
}

export async function payments(request, env, ctx) {
  const path = new URL(request.url).pathname;
  try {
    if (path === '/api/payments/webhook' && request.method === 'POST') return await webhook(request, env, ctx);
    if (!['GET', 'POST'].includes(request.method)) fail('method_not_allowed', 405);
    if (path === '/api/payments/catalog' && request.method === 'GET') {
      const ready = configured(env);
      const left = ready ? await seats(env) : { soldOut: false, remaining: 0 };
      return json({
        ok: true, enabled: ready && env.PAYMENTS_ENABLED === 'true', sandbox: env.STUDIO_API_BASE_URL === API_BASES[0],
        sold_out: left.soldOut, seats_available: left.remaining > 0,
        turnstile_site_key: ready ? env.TURNSTILE_SITE_KEY ?? null : null, tickets: catalog(),
      });
    }
    if (path !== '/api/payments/order') fail('not_found', 404);
    if (!configured(env)) fail('disabled', 503);
    if (request.method === 'POST') {
      if (request.headers.get('Origin') !== new URL(request.url).origin) fail('forbidden', 403);
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) fail('bad_request');
      return await createOrder(request, env, ctx);
    }
    return await getOrder(request, env, ctx);
  } catch (error) {
    if (error instanceof PaymentError) return json({ ok: false, error: error.code }, error.status);
    // Never echo provider bodies, headers, customer data, or credentials into the public response/log.
    console.error('Payment integration failed', error?.name ?? 'Error');
    return json({ ok: false, error: 'server' }, 500);
  }
}
