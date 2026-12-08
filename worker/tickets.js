import { encode } from 'uqr';
import event from '../src/data/event.json' with { type: 'json' };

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

const escape = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (minor) => new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(minor / 100);

export async function ticketEmail(order, env) {
  const sandbox = env.STUDIO_API_BASE_URL?.includes('sandbox');
  const rows = [
    ['Código de entrada', order.ticket_code], ['Nombre', order.customer_name], ['Correo', order.customer_email],
    ['Entrada', order.ticket_name], ['Total pagado', money(order.amount_minor)],
    ['Fecha', `${event.dateLong}, ${event.hours}`], ['Lugar', `${event.venue}. ${event.address}, ${event.city}`],
  ];
  const help = `¿Algún problema con tu entrada? Responde este correo o escríbenos a ${event.contactEmail}.`;
  const html = `<!doctype html><html lang="es"><body style="margin:0;padding:24px;background:#F3F8FF;font-family:Arial,Helvetica,sans-serif;color:#021C3F">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#FFFFFF;border:3px solid #021C3F;border-radius:18px">
<tr><td style="padding:24px 24px 8px;background:#042B59;border-radius:15px 15px 0 0;color:#FFF275;font-size:22px;font-weight:bold">${escape(event.name)}</td></tr>
<tr><td style="padding:24px">
<p style="margin:0 0 12px;font-size:18px;font-weight:bold">¡Hola, ${escape(order.customer_name)}! Tu pago está confirmado.</p>
<p style="margin:0 0 20px;font-size:15px;line-height:1.5">Esta es tu entrada. Muestra el QR o el código en el ingreso el día del evento.</p>
<p style="margin:0 0 8px;text-align:center"><img src="cid:ticket-qr" width="232" height="232" alt="QR de tu entrada ${escape(order.ticket_code)}" style="display:inline-block;border:3px solid #021C3F;border-radius:12px"></p>
<p style="margin:0 0 24px;text-align:center;font-size:26px;font-weight:bold;letter-spacing:2px">${escape(order.ticket_code)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;line-height:1.5">
${rows.map(([label, value]) => `<tr><td style="padding:6px 12px 6px 0;color:#0553B1;font-weight:bold;vertical-align:top">${label}</td><td style="padding:6px 0;text-align:right">${escape(value)}</td></tr>`).join('\n')}
</table>
<p style="margin:24px 0 0;font-size:14px;line-height:1.5">${escape(help)}</p>
</td></tr></table></body></html>`;
  const text = [
    `¡Hola, ${order.customer_name}! Tu pago está confirmado.`, '',
    'Esta es tu entrada. Muestra el código en el ingreso el día del evento.', '',
    ...rows.map(([label, value]) => `${label}: ${value}`), '', help,
  ].join('\n');
  return {
    to: { email: order.customer_email, name: order.customer_name },
    from: { email: env.TICKET_EMAIL_FROM, name: 'FlutterConf Perú' },
    replyTo: event.contactEmail,
    subject: `${sandbox ? '[PRUEBA] ' : ''}Tu entrada para ${event.name} · ${order.ticket_code}`,
    html, text,
    attachments: [{ content: await qrPNG(order.ticket_code), filename: `${order.ticket_code}.png`, type: 'image/png', disposition: 'inline', contentId: 'ticket-qr' }],
  };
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
    const result = await env.TICKET_EMAIL.send(await ticketEmail(order, env));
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

/** Cron: tickets whose webhook delivery failed, or whose buyer closed the page before the email went out. */
export async function deliverPending(env) {
  if (!env.PAYMENTS_DB) return;
  const due = await query(env.PAYMENTS_DB, `SELECT id FROM payment_orders WHERE status = 'paid'
    AND (ticket_code IS NULL OR (? AND (email_status IS NULL OR (email_status != 'sent' AND email_attempted_at < ?))))
    ORDER BY paid_at LIMIT ?`, emailConfigured(env) ? 1 : 0, Date.now() - EMAIL_RETRY_MS, EMAILS_PER_RUN).all();
  for (const { id } of due.results) {
    try { await deliverTicket(env, id); } catch (error) { console.error('Ticket delivery failed', error?.name ?? 'Error'); }
  }
}
