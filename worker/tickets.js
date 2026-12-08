import { encode } from 'uqr';
import { couponEmail, ticketEmail } from './emails.js';

// Entry codes: "FC26-" and eight characters without 0/O/1/I, so staff can type one when a QR does not scan.
const TICKET_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
// A failed or interrupted email is retried after this long, by a later status check or the cron.
const EMAIL_RETRY_MS = 2 * 60000;
// Keep each invocation under the Workers Free limit of 50 subrequests: about three D1/email calls per ticket.
export const EMAILS_PER_RUN = 8;
const query = (db, sql, ...args) => db.prepare(sql).bind(...args);

export function ticketCode(bytes = crypto.getRandomValues(new Uint8Array(8))) {
  const chars = Array.from(bytes, (byte) => TICKET_ALPHABET[byte & 31]).join('');
  return `FC26-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** The ticket email is on once the sending domain is onboarded: the binding plus the sender address. */
export const emailConfigured = (env) => Boolean(env.TICKET_EMAIL && env.TICKET_EMAIL_FROM);

/** What the buyer's page says about the email: off (not configured), sending, sent or failed. */
export function emailState(order, env) {
  if (!emailConfigured(env)) return 'off';
  return order.email_status === 'sent' || order.email_status === 'failed' ? order.email_status : 'sending';
}

/** Gives a paid order its entry code once. The webhook runs it in the same batch that marks the order paid. */
export const ticketStatement = (db, id) => query(db, `UPDATE payment_orders SET ticket_code = ?
  WHERE id = ? AND status = 'paid' AND ticket_code IS NULL`, ticketCode(), id);

async function issueTicket(db, id) {
  // Collisions are astronomically rare at 40 random bits, but the unique index decides, not chance.
  for (let attempt = 0; ; attempt++) {
    try {
      await ticketStatement(db, id).run();
      return;
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of out.subarray(4, 8 + data.length)) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}

/** Grayscale PNG of a QR code. Email clients block SVG and data URIs, but show inline (cid:) PNGs. */
export async function qrPNG(text, scale = 8) {
  const { data, size } = encode(text, { ecc: 'M', border: 4 });
  const width = size * scale;
  const raw = new Uint8Array((width + 1) * width);
  for (let y = 0; y < width; y++) {
    const row = y * (width + 1); // each scanline starts with filter type 0
    for (let x = 0; x < width; x++) raw[row + 1 + x] = data[Math.floor(y / scale)][Math.floor(x / scale)] ? 0 : 255;
  }
  const deflated = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, width);
  header.set([8, 0, 0, 0, 0], 8); // 8-bit grayscale, no interlace
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('IDAT', deflated), pngChunk('IEND', new Uint8Array())];
  const png = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) { png.set(part, offset); offset += part.length; }
  return png;
}

export async function sendTicket(env, id) {
  const db = env.PAYMENTS_DB;
  const now = Date.now();
  // Claim the send atomically: a webhook, a status check and the cron never email the same ticket twice.
  const order = await query(db, `UPDATE payment_orders SET email_status = 'sending', email_attempted_at = ?
    WHERE id = ? AND status = 'paid' AND ticket_code IS NOT NULL
    AND (email_status IS NULL OR (email_status != 'sent' AND email_attempted_at < ?)) RETURNING *`, now, id, now - EMAIL_RETRY_MS).first();
  if (!order) return;
  try {
    const result = await env.TICKET_EMAIL.send(await ticketEmail(order, env, await qrPNG(order.ticket_code)));
    await query(db, `UPDATE payment_orders SET email_status = 'sent', email_message_id = ? WHERE id = ?`, result?.messageId ?? null, id).run();
  } catch (error) {
    // Never log the address or the message: only the Email Service error code.
    console.error('Ticket email failed', error?.code ?? error?.name ?? 'Error');
    await query(db, `UPDATE payment_orders SET email_status = 'failed' WHERE id = ?`, id).run();
  }
}

/** Issue the entry code of a paid order and email it once. Safe to call any number of times. */
export async function deliverTicket(env, id) {
  await issueTicket(env.PAYMENTS_DB, id);
  if (emailConfigured(env)) await sendTicket(env, id);
  return query(env.PAYMENTS_DB, 'SELECT * FROM payment_orders WHERE id = ?', id).first();
}

/** What the buyer's page says about the payment-code email: off, sending, sent or failed. */
export function couponEmailState(order, env) {
  if (!emailConfigured(env)) return 'off';
  return order.coupon_email_status === 'sent' || order.coupon_email_status === 'failed' ? order.coupon_email_status : 'sending';
}

/** Whether an unpaid order still owes its payment-code email: never tried, or a failed/interrupted try is old enough. */
export const couponEmailDue = (order, env, now = Date.now()) => emailConfigured(env) && order.status === 'active'
  && Boolean(order.coupon_id) && (order.coupon_email_status == null
    || (order.coupon_email_status !== 'sent' && order.coupon_email_attempted_at < now - EMAIL_RETRY_MS));

/**
 * Emails the payment code of an unpaid order once, while its seat is still held (`holdMinutes`). A late retry
 * would only invite a payment for a seat nobody keeps, and a paid order gets its ticket email instead.
 */
export async function sendCoupon(env, id, holdMinutes) {
  const db = env.PAYMENTS_DB;
  const now = Date.now();
  // The same atomic claim as the ticket: order replays, status checks and the cron never send it twice.
  const order = await query(db, `UPDATE payment_orders SET coupon_email_status = 'sending', coupon_email_attempted_at = ?
    WHERE id = ? AND status = 'active' AND coupon_id IS NOT NULL AND created_at > ?
    AND (coupon_email_status IS NULL OR (coupon_email_status != 'sent' AND coupon_email_attempted_at < ?)) RETURNING *`,
  now, id, new Date(now - holdMinutes * 60000).toISOString(), now - EMAIL_RETRY_MS).first();
  if (!order) return;
  try {
    await env.TICKET_EMAIL.send(await couponEmail(order, env, holdMinutes));
    await query(db, `UPDATE payment_orders SET coupon_email_status = 'sent' WHERE id = ?`, id).run();
  } catch (error) {
    console.error('Payment code email failed', error?.code ?? error?.name ?? 'Error');
    await query(db, `UPDATE payment_orders SET coupon_email_status = 'failed' WHERE id = ?`, id).run();
  }
}

/**
 * Cron: tickets whose webhook delivery failed, or whose buyer closed the page before the email went out, then
 * payment-code emails that failed while their seat is still held. Both share the per-run subrequest budget.
 */
export async function deliverPending(env, holdMinutes) {
  if (!env.PAYMENTS_DB) return;
  const now = Date.now();
  const due = await query(env.PAYMENTS_DB, `SELECT id FROM payment_orders WHERE status = 'paid'
    AND (ticket_code IS NULL OR (? AND (email_status IS NULL OR (email_status != 'sent' AND email_attempted_at < ?))))
    ORDER BY paid_at LIMIT ?`, emailConfigured(env) ? 1 : 0, now - EMAIL_RETRY_MS, EMAILS_PER_RUN).all();
  for (const { id } of due.results) {
    try { await deliverTicket(env, id); } catch (error) { console.error('Ticket delivery failed', error?.name ?? 'Error'); }
  }
  const left = EMAILS_PER_RUN - due.results.length;
  if (!emailConfigured(env) || !holdMinutes || left <= 0) return;
  const codes = await query(env.PAYMENTS_DB, `SELECT id FROM payment_orders WHERE status = 'active' AND coupon_id IS NOT NULL
    AND created_at > ? AND (coupon_email_status IS NULL OR (coupon_email_status != 'sent' AND coupon_email_attempted_at < ?))
    ORDER BY created_at LIMIT ?`,
  new Date(now - holdMinutes * 60000).toISOString(), now - EMAIL_RETRY_MS, left).all();
  for (const { id } of codes.results) await sendCoupon(env, id, holdMinutes);
}
