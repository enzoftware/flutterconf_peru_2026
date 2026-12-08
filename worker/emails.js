import event from '../src/data/event.json' with { type: 'json' };

/**
 * Transactional emails in the "Afiche nocturno" style: navy night background, chicha stripes, the neon Monchila
 * title with Dash as an inline PNG (public/email/, rendered by `npm run social`) and paper cards with hard shadows.
 * Email clients ignore most CSS, so the layout is tables with inline styles. Bungee and Rubik load where the client
 * allows web fonts and fall back to Arial elsewhere.
 */
const C = { ink: '#021C3F', navy: '#042B59', blue: '#0553B1', sky: '#8FC2FF', yellow: '#FFF275', red: '#F25D50', purple: '#6200EE', green: '#1CDAC5', paper: '#F3F8FF' };
const UI = "'Bungee','Arial Black',Arial,sans-serif";
const BODY = "'Rubik',Arial,Helvetica,sans-serif";
const HEROES = { coupon: ['email/hero-codigo.png', '¡Ya casi entras!'], ticket: ['email/hero-entrada.png', '¡Pago confirmado!'] };

export const escape = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const money = (minor) => new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(minor / 100);
const firstName = (name) => name.split(' ')[0];
const [weekday, day, , month] = event.dateLong.split(' '); // Sábado 19 de diciembre de 2026
const DATE_SHORT = `${weekday.slice(0, 3).toUpperCase()} ${day} ${month.slice(0, 3).toUpperCase()} 2026`;

const heroCache = new Map();
/** The hero PNG from the static assets, or null (tests, or a build without public/email/) so the title falls back to text. */
async function hero(env, kind) {
  const [path] = HEROES[kind];
  if (!env.ASSETS) return null;
  if (!heroCache.has(path)) {
    heroCache.set(path, env.ASSETS.fetch(new Request(`https://assets.local/${path}`))
      .then(async (res) => (res.ok && res.headers.get('Content-Type')?.startsWith('image/png') ? new Uint8Array(await res.arrayBuffer()) : null))
      .catch(() => null));
  }
  const content = await heroCache.get(path);
  if (!content) heroCache.delete(path);
  return content && { content, filename: path.split('/').pop(), type: 'image/png', disposition: 'inline', contentId: `hero-${kind}` };
}

const label = (text, color = C.ink) => `<div style="font-family:${UI};font-size:11px;letter-spacing:1.5px;color:${color};text-transform:uppercase">${text}</div>`;

function button(href, text, background = C.yellow) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" class="btn" style="display:inline-table;margin:0 10px 12px 0"><tr>
<td bgcolor="${background}" style="background:${background};border:3px solid ${C.ink};border-radius:10px;box-shadow:4px 4px 0 ${C.red}">
<a href="${escape(href)}" style="display:block;padding:13px 22px;font-family:${UI};font-size:15px;line-height:1.2;color:${C.ink};text-decoration:none">${text}</a></td></tr></table>`;
}

/** Paper card with an ink outline and a red offset shadow (box-shadow where supported). */
const card = (inner) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px"><tr>
<td class="card" bgcolor="${C.paper}" style="background:${C.paper};border:3px solid ${C.ink};border-radius:14px;box-shadow:6px 6px 0 ${C.red};padding:22px;color:${C.ink};font-family:${BODY}">${inner}</td></tr></table>`;

const rows = (items) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:${BODY};font-size:14px;line-height:1.45">
${items.map(([name, value]) => `<tr><td style="padding:7px 12px 7px 0;border-top:1px solid #CFDBEA;vertical-align:top;white-space:nowrap">${label(name, C.blue)}</td><td style="padding:7px 0;border-top:1px solid #CFDBEA;text-align:right;font-weight:bold;color:${C.ink}">${value}</td></tr>`).join('\n')}
</table>`;

function layout({ kind, preheader, heroImage, lead, body, recipient }) {
  const [, title] = HEROES[kind];
  const stripes = [C.yellow, C.red, C.purple, C.green].map((color) => `<td width="25%" height="10" bgcolor="${color}" style="background:${color};font-size:0;line-height:0">&nbsp;</td>`).join('');
  const heading = heroImage
    ? `<img src="cid:${heroImage.contentId}" width="600" alt="${escape(title)}" style="display:block;width:100%;max-width:600px;height:auto;border:0">`
    : `<div style="padding:28px 32px 8px;font-family:${UI};font-size:34px;line-height:1.1;color:${C.yellow};text-shadow:3px 3px 0 ${C.red}">${escape(title)}</div>`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light">
<title>${escape(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Bungee&amp;family=Rubik:wght@400;700&amp;display=swap" rel="stylesheet">
<style>
:root{color-scheme:dark light}
body{margin:0;padding:0;background:${C.ink}}
a{color:${C.yellow}}
@media (max-width:480px){.pad{padding-left:18px!important;padding-right:18px!important}.card{padding:18px!important}
.btn{display:table!important;width:100%!important;margin-right:0!important}.btn a{text-align:center}.code{font-size:26px!important}}
</style></head>
<body style="margin:0;padding:0;background:${C.ink}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escape(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${C.ink}" style="background:${C.ink}"><tr><td align="center" style="padding:16px 8px 32px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${C.ink}" bgcolor="${C.ink}">
<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${stripes}</tr></table></td></tr>
<tr><td class="pad" style="padding:20px 32px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="font-family:${UI};font-size:13px;letter-spacing:1px;color:${C.yellow}">FLUTTERCONF PERÚ</td>
<td align="right" style="font-family:${UI};font-size:12px;color:${C.sky}">${DATE_SHORT}</td></tr></table></td></tr>
<tr><td>${heading}</td></tr>
<tr><td class="pad" style="padding:12px 32px 4px;font-family:${BODY};font-size:17px;line-height:1.5;color:${C.paper}">${lead}</td></tr>
<tr><td class="pad" style="padding:20px 32px 8px;font-family:${BODY};color:${C.paper}">${body}</td></tr>
<tr><td class="pad" style="padding:22px 32px 0;border-top:2px dashed ${C.navy};font-family:${BODY};font-size:12px;line-height:1.6;color:${C.sky};text-align:center">
<p style="margin:0 0 6px">${escape(event.name)} · ${escape(event.dateLong)}, ${escape(event.hours)}<br>${escape(event.venue)}. ${escape(event.address)}, ${escape(event.city)}</p>
<p style="margin:0 0 6px">Recibes este correo porque compraste una entrada en flutterperu.com con ${escape(recipient)}.</p>
<p style="margin:0">¿Dudas? Responde este correo o escríbenos a <a href="mailto:${escape(event.contactEmail)}" style="color:${C.yellow}">${escape(event.contactEmail)}</a>.</p>
</td></tr></table></td></tr></table></body></html>`;
}

const sender = (env) => ({ email: env.TICKET_EMAIL_FROM, name: 'FlutterConf Perú' });
const testPrefix = (env) => (env.STUDIO_API_BASE_URL?.includes('sandbox') ? '[PRUEBA] ' : '');

/** Sent once the 360Pay coupon exists: the payment code, the total and how to pay it. */
export async function couponEmail(order, env, holdMinutes) {
  const heroImage = await hero(env, 'coupon');
  const code = order.payment_coupon_code;
  const help = `Te guardamos el lugar por ${holdMinutes} minutos. Después el código sigue sirviendo, pero ya no reservamos tu cupo.`;
  const steps = [
    ['Yape, BCP o Interbank', order.payment_url ? 'Toca «Pagar ahora» desde tu celular y elige tu app.' : 'Vuelve a la página de compra y elige tu app.'],
    ['BBVA o Scotiabank', 'En Pagar servicios busca 360Pay e ingresa tu código de pago.'],
    ['Listo', 'Cuando recibamos el pago te enviamos tu entrada a este correo.'],
  ];
  const stepList = steps.map(([title, text], i) => `<tr><td width="40" valign="top" style="padding:0 0 14px">
<div style="width:28px;height:28px;line-height:28px;border:2px solid ${C.yellow};border-radius:50%;text-align:center;font-family:${UI};font-size:13px;color:${C.yellow}">${i + 1}</div></td>
<td valign="top" style="padding:2px 0 14px;font-family:${BODY};font-size:14px;line-height:1.45;color:${C.paper}"><b>${title}</b><br>${text}</td></tr>`).join('');
  const html = layout({
    kind: 'coupon', heroImage, recipient: order.customer_email,
    preheader: `Paga ${money(order.amount_minor)} con el código ${code} desde Yape, BCP, Interbank, BBVA o Scotiabank.`,
    lead: `Hola, ${escape(firstName(order.customer_name))}. Tu código de pago está listo. Págalo para confirmar tu entrada.`,
    body: card(`${label('Tu código de pago')}
<div class="code" style="margin:8px 0 16px;font-family:${UI};font-size:32px;line-height:1.1;letter-spacing:4px;color:${C.ink}">${escape(code)}</div>
${rows([['Entrada', escape(order.ticket_name)], ['Total', money(order.amount_minor)]])}
<div style="height:18px;line-height:18px">&nbsp;</div>
${order.payment_url ? button(order.payment_url, 'Pagar ahora') : ''}
<p style="margin:4px 0 0;font-size:13px;line-height:1.5;color:#3C4F6B">${help}</p>`)
      + `${label('Cómo pagar', C.yellow)}<div style="height:12px;line-height:12px">&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${stepList}</table>`,
  });
  const text = [
    `Hola, ${firstName(order.customer_name)}. Tu código de pago está listo.`, '',
    `Código de pago: ${code}`, `Entrada: ${order.ticket_name}`, `Total: ${money(order.amount_minor)}`,
    ...(order.payment_url ? [`Pagar ahora: ${order.payment_url}`] : []), '',
    ...steps.map(([title, line], i) => `${i + 1}. ${title}: ${line}`), '', help, '',
    `${event.name} · ${event.dateLong}, ${event.hours} · ${event.venue}. ${event.address}, ${event.city}`,
    `¿Dudas? Responde este correo o escríbenos a ${event.contactEmail}.`,
  ].join('\n');
  return {
    to: { email: order.customer_email, name: order.customer_name }, from: sender(env), replyTo: event.contactEmail,
    subject: `${testPrefix(env)}Tu código de pago para ${event.name}: ${code}`,
    html, text, attachments: heroImage ? [heroImage] : [],
  };
}

const compact = (date, time) => `${date.replaceAll('-', '')}T${time.replace(':', '')}00`;
const calendarUrl = () => `https://calendar.google.com/calendar/render?${new URLSearchParams({
  action: 'TEMPLATE', text: event.name, ctz: 'America/Lima',
  dates: `${compact(event.isoDate, event.start)}/${compact(event.isoDate, event.end)}`,
  location: `${event.venue}, ${event.address}, ${event.city}`,
})}`;

/** iCalendar invite, so Apple Mail, Outlook and Gmail offer "add to calendar" for the event itself. */
function invite(order) {
  const line = (value) => value.replace(/[\\;,]/g, (c) => `\\${c}`);
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//FlutterConf Peru//Entradas//ES', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${order.ticket_code}@flutterperu.com`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')}`,
    `DTSTART;TZID=America/Lima:${compact(event.isoDate, event.start)}`, `DTEND;TZID=America/Lima:${compact(event.isoDate, event.end)}`,
    `SUMMARY:${line(event.name)}`, `LOCATION:${line(`${event.venue}, ${event.address}, ${event.city}`)}`,
    `DESCRIPTION:${line(`Tu código de entrada: ${order.ticket_code}`)}`, 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

/** Sent once the order is paid: the entry with its QR (inline PNG `qr`), the event details and a calendar invite. */
export async function ticketEmail(order, env, qr) {
  const heroImage = await hero(env, 'ticket');
  const details = [
    ['Nombre', order.customer_name], ['Entrada', order.ticket_name], ['Total pagado', money(order.amount_minor)],
    ['Fecha', `${event.dateLong}, ${event.hours}`], ['Lugar', `${event.venue}. ${event.address}, ${event.city}`],
  ];
  const html = layout({
    kind: 'ticket', heroImage, recipient: order.customer_email,
    preheader: `Tu código de entrada es ${order.ticket_code}. Muestra el QR en el ingreso el ${weekday.toLowerCase()} ${day} de ${month}.`,
    lead: `${escape(firstName(order.customer_name))}, tu entrada ya está pagada. ¡Nos vemos en ${escape(event.name)}!`,
    body: card(`<div style="text-align:center">${label('Tu entrada')}
<img src="cid:ticket-qr" width="220" height="220" alt="QR de tu entrada ${escape(order.ticket_code)}" style="display:block;margin:12px auto 10px;width:220px;height:220px;border:3px solid ${C.ink};border-radius:12px;background:#FFFFFF">
<div class="code" style="margin:0 0 6px;font-family:${UI};font-size:28px;line-height:1.1;letter-spacing:2px;color:${C.ink}">${escape(order.ticket_code)}</div>
<p style="margin:0 0 18px;font-size:13px;color:#3C4F6B">Muestra el QR o este código en el ingreso.</p></div>
${rows(details.map(([name, value]) => [name, escape(value)]))}`)
      + button(calendarUrl(), 'Agregar al calendario') + button(event.mapsUrl, 'Cómo llegar', C.green),
  });
  const text = [
    `¡Hola, ${order.customer_name}! Tu pago está confirmado.`, '',
    'Esta es tu entrada. Muestra el código en el ingreso el día del evento.', '',
    `Código de entrada: ${order.ticket_code}`, `Correo: ${order.customer_email}`,
    ...details.map(([name, value]) => `${name}: ${value}`), '',
    `Cómo llegar: ${event.mapsUrl}`, '',
    `¿Algún problema con tu entrada? Responde este correo o escríbenos a ${event.contactEmail}.`,
  ].join('\n');
  return {
    to: { email: order.customer_email, name: order.customer_name }, from: sender(env), replyTo: event.contactEmail,
    subject: `${testPrefix(env)}Tu entrada para ${event.name} · ${order.ticket_code}`,
    html, text,
    attachments: [
      { content: qr, filename: `${order.ticket_code}.png`, type: 'image/png', disposition: 'inline', contentId: 'ticket-qr' },
      ...(heroImage ? [heroImage] : []),
      { content: invite(order), filename: 'flutterconf-peru-2026.ics', type: 'text/calendar', disposition: 'attachment' },
    ],
  };
}
