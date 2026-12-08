/**
 * Pre-registration campaign: tells the devs who signed up before launch about the agenda and the S/30 tickets.
 * Sent by scripts/campaign.mjs, one email per person. Options picked in the "Correo para el pre-registro"
 * prototype: the "agenda" subject, the "¡Separa tu lugar!" hero, the short copy, the agenda with speaker photos
 * and Juanjo's signature.
 *
 * Built for Gmail's forced dark mode like worker/emails.js: everything dark lives in the hero PNG, the rest is ink on
 * white. Apple Mail and Outlook.com get a designed dark version (prefers-color-scheme, [data-ogsc]/[data-ogsb]).
 * Tables, inline styles and Arial, because email clients ignore most CSS and load no web fonts.
 */
import { readFileSync } from 'node:fs';

const json = (path) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));
const event = json('src/data/event.json');
const agenda = json('src/content/agenda.json');
const speakers = new Map(json('src/content/speakers.json').map((s) => [s.name, s]));

export const id = 'preregistro';
export const subject = `Ya salió la agenda de ${event.name.replace(/ \d{4}$/, '')} (y las entradas a S/30)`;
const preheader = 'Seis ponentes, de Flutter Internals a agentes de IA. Son 50 lugares: separa el tuyo.';
const price = 'S/30';

const FONT = 'Arial,Helvetica,sans-serif';
const C = { ink: '#021C3F', blue: '#0553B1', yellow: '#FFF275', red: '#F25D50', line: '#CFDBEA', muted: '#3C4F6B' };
const DARK = {
  bg: 'background:#021C3F!important', card: 'background:#042B59!important;border-color:#8FC2FF!important',
  tx: 'color:#F3F8FF!important', mut: 'color:#8FC2FF!important', lbl: 'color:#FFF275!important',
  lk: 'color:#1CDAC5!important', ln: 'border-color:#0553B1!important', rule: 'border-color:#0553B1!important',
};
const darkCss = (prefix = '') => Object.entries(DARK)
  .map(([cls, rule]) => `${prefix && (rule.startsWith('background') ? '[data-ogsb] ' : '[data-ogsc] ')}.${cls}{${rule}}`).join('\n');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sp = (h) => `<div style="height:${h}px;line-height:${h}px;font-size:1px">&nbsp;</div>`;
const label = (t) => `<div class="lbl" style="font-family:${FONT};font-size:11px;font-weight:bold;letter-spacing:1.5px;color:${C.blue};text-transform:uppercase">${t}</div>`;
const photoFile = (speaker) => speaker.photo.split('/').pop();
const speakerLine = (s) => (s.badge ? `${s.badge} · ${s.company}` : s.company ? `${s.role} · ${s.company}` : s.role);
const [weekday, day, , month, , year] = event.dateLong.split(' '); // Sábado 19 de diciembre de 2026

/** Links to the landing carry UTM tags and the recipient hash, so PostHog shows clicks per campaign and person. */
export const ctaUrl = (base, r) => `${base}/?${new URLSearchParams({ utm_source: 'preregistro', utm_medium: 'email', utm_campaign: 'venta_entradas', r })}#entradas`;

function button(href, text) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btn"><tr>
<td bgcolor="${C.yellow}" style="background:${C.yellow};border:3px solid ${C.ink};border-radius:10px;box-shadow:4px 4px 0 ${C.red};padding:14px 24px;mso-padding-alt:14px 24px">
<a href="${esc(href)}" style="display:inline-block;font-family:${FONT};font-size:16px;font-weight:bold;letter-spacing:.5px;line-height:1.2;color:${C.ink};text-decoration:none;text-transform:uppercase">${text}</a></td></tr></table>`;
}

function facts() {
  const sub = (t) => `<span class="mut" style="font-weight:normal;color:${C.muted}">${t}</span>`;
  const rows = [
    ['Fecha', `${weekday} ${day} de ${month} de ${year}<br>${sub(esc(event.hours))}`],
    ['Lugar', `Bloom Tower, piso 16<br>${sub(`Flora Tristán 310, ${esc(event.district)}, ${esc(event.city)}`)}<br><a href="${esc(event.mapsUrl)}" class="lk" style="font-weight:bold;font-size:13px;color:${C.blue}">Ver en el mapa</a>`],
    ['Entrada', `${price} ${sub('· precio único por persona')}`],
    ['Cupos', `${event.capacity} lugares`],
  ];
  const cells = rows.map(([k, v], i) => {
    const top = i ? `border-top:1px solid ${C.line};` : '';
    return `<tr><td width="88" valign="top" class="ln" style="padding:11px 12px 11px 0;${top}font-family:${FONT};font-size:12px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${C.blue}"><span class="lbl">${k}</span></td>
<td valign="top" class="ln tx" style="padding:10px 0;${top}font-family:${FONT};font-size:15px;line-height:1.45;font-weight:bold;color:${C.ink}">${v}</td></tr>`;
  }).join('\n');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 26px"><tr>
<td class="card" bgcolor="#FFFFFF" style="background:#FFFFFF;border:3px solid ${C.ink};border-radius:14px;box-shadow:6px 6px 0 ${C.red};padding:22px;font-family:${FONT}">${label('El evento')}${sp(6)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${cells}
</table></td></tr></table>`;
}

function agendaTable(img) {
  const rows = agenda.map(({ time, items: [item] }, i) => {
    const s = item.speaker && speakers.get(item.speaker);
    const coffee = /^coffee break/i.test(item.title);
    const top = i ? `border-top:1px solid ${C.line};` : '';
    const bg = coffee ? ` bgcolor="${C.yellow}"` : '', bgs = coffee ? `background:${C.yellow};` : '';
    const sub = `${esc(item.meta)}${s ? `<br>${esc(speakerLine(s))}` : ''}${coffee ? `<br><span style="display:inline-block;margin-top:4px;font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${C.ink}">Lo cubre tu entrada</span>` : ''}`;
    const photo = s ? `<img src="${img(`speakers/${photoFile(s)}`)}" width="46" height="46" alt="${esc(s.name)}" style="display:block;width:46px;height:46px;border:2px solid ${C.ink};border-radius:50%">` : '';
    return `<tr><td width="54" valign="top"${bg} class="ln${coffee ? '' : ' lbl'}" style="${bgs}${top}padding:13px 8px 13px ${coffee ? '8px' : '0'};font-family:${FONT};font-size:14px;font-weight:bold;color:${coffee ? C.ink : C.blue};white-space:nowrap">${esc(time)}</td><td width="56" valign="top"${bg} class="ln" style="${bgs}${top}padding:12px 10px 12px 0">${photo}</td>
<td valign="top"${bg} class="ln" style="${bgs}${top}padding:12px ${coffee ? '8px' : '0'} 12px 0;font-family:${FONT}"><div${coffee ? '' : ' class="tx"'} style="font-size:15px;line-height:1.35;font-weight:bold;color:${C.ink}">${esc(item.title)}</div><div${coffee ? '' : ' class="mut"'} style="font-size:13px;line-height:1.45;color:${coffee ? C.ink : C.muted};padding-top:2px">${sub}</div></td></tr>`;
  }).join('\n');
  const talks = agenda.filter(({ items: [item] }) => item.speaker).length;
  const count = ['cero', 'una', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez'][talks] ?? talks;
  return `${label('La agenda')}${sp(4)}<div class="tx" style="font-family:${FONT};font-size:22px;font-weight:bold;line-height:1.2;color:${C.ink}">${count[0].toUpperCase() + count.slice(1)} charlas de Flutter y Dart</div>${sp(10)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 26px">${rows}</table>`;
}

const lead = (name) => `Hola, ${name}. Gracias por estar desde el pre-registro. ${event.name.replace(/ \d{4}$/, '')} es el ${weekday.toLowerCase()} ${day} de ${month}, con seis charlas de Flutter y Dart, y las entradas ya están a la venta a ${price} para cubrir el coffee break y el networking. Son ${event.capacity} lugares.`;
const signoff = 'Nos vemos el 19. Cualquier duda, responde este correo y te leo yo.';
const tracking = 'Medimos aperturas y clics de este correo para mejorar el evento, sin enviar tu correo a nuestras analíticas.';
const footerWhy = `Recibes este correo porque te pre-registraste en flutterperu.com y aceptaste recibir novedades. Si no quieres recibir más correos del evento, responde con la palabra BAJA.`;

/**
 * The email for one recipient. `base` serves /email/* and /api/email/open (https://flutterperu.com, or a PR preview
 * for tests: previews have no POSTHOG_KEY, so their pixel records nothing). `r` is the recipient hash.
 */
export function render({ name, r }, base) {
  const img = (path) => `${base}/email/${path}`;
  const cta = ctaUrl(base, r);
  const html = `<!doctype html>
<html lang="es" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting"><meta name="format-detection" content="telephone=no,address=no,email=no,date=no">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${esc(subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
body{margin:0;padding:0;background:#FFFFFF;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
table{border-collapse:collapse}img{border:0;outline:none;text-decoration:none}
a{color:${C.blue}}
@media (max-width:480px){.pad{padding-left:16px!important;padding-right:16px!important}.card{padding:18px!important}
.btn{width:100%!important}.btn td{text-align:center!important}}
@media (prefers-color-scheme:dark){
${darkCss()}}
${darkCss('ogs')}
</style></head>
<body class="bg" style="margin:0;padding:0;background:#FFFFFF">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(preheader)}${'&#8204;&nbsp;'.repeat(40)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFFFFF" class="bg" style="background:#FFFFFF"><tr><td align="center" class="pad" style="padding:16px 24px 32px">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
<tr><td><img src="${img('hero-lugar.png')}" width="600" alt="${esc(event.name)} · ${esc(event.dateLong)} · ¡Separa tu lugar!" style="display:block;width:100%;max-width:600px;height:auto;border:0;border-radius:14px;font-family:${FONT};font-size:22px;font-weight:bold;color:${C.ink}"></td></tr>
<tr><td style="padding:26px 0 0;font-family:${FONT}">
<p class="tx" style="margin:0 0 14px;font-family:${FONT};font-size:17px;line-height:1.55;color:${C.ink}">${esc(lead(name))}</p>
${sp(8)}${button(cta, `Compra tu entrada · ${price}`)}${sp(32)}
${facts()}
${agendaTable(img)}
${sp(4)}<div class="tx" style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:1.55;color:${C.ink}">${esc(signoff)}<br>Un abrazo,${sp(14)}<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="72" valign="middle" style="padding:0 14px 0 0"><img src="${img('juan-leon.jpg')}" width="58" height="58" alt="Juanjo" style="display:block;width:58px;height:58px;border:3px solid ${C.ink};border-radius:50%"></td>
<td valign="middle" style="font-family:${FONT}"><div class="tx" style="font-size:16px;font-weight:bold;color:${C.ink}">Juanjo</div><div class="mut" style="font-size:13px;line-height:1.45;color:${C.muted}">Co-organizador de ${esc(event.name.replace(/ \d{4}$/, ''))}</div></td></tr></table></div>
</td></tr>
<tr><td class="rule mut" style="padding:20px 0 0;border-top:2px dashed ${C.line};font-family:${FONT};font-size:12px;line-height:1.6;color:${C.muted};text-align:center">
<p style="margin:0 0 6px">${esc(event.name)} · ${esc(weekday)} ${day} de ${month}, ${esc(event.hours)}<br>${esc(event.venue.split(',')[0])}, ${esc(event.address)}, ${esc(event.district)}, ${esc(event.city)}</p>
<p style="margin:0 0 6px">Síguenos en <a href="https://www.linkedin.com/company/flutterconf-peru/" class="lk" style="color:${C.blue}">LinkedIn</a> para las novedades. ¿Dudas? Responde este correo o escríbenos a <a href="mailto:${esc(event.contactEmail)}" class="lk" style="color:${C.blue}">${esc(event.contactEmail)}</a>.</p>
<p style="margin:0 0 6px">${esc(footerWhy)}</p>
<p style="margin:0">${esc(tracking)}</p>
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
<img src="${base}/api/email/open?c=${id}&amp;r=${r}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">
</td></tr></table></body></html>`;

  const text = [
    lead(name), '',
    `Compra tu entrada (${price}): ${cta}`, '',
    'EL EVENTO', `Fecha: ${event.dateLong.toLowerCase()}, ${event.hours}`,
    `Lugar: Bloom Tower, piso 16. Flora Tristán 310, ${event.district}, ${event.city}`, `Mapa: ${event.mapsUrl}`,
    `Entrada: ${price}, precio único por persona`, `Cupos: ${event.capacity} lugares`, '',
    'LA AGENDA',
    ...agenda.map(({ time, items: [item] }) => `${time}  ${item.title} (${item.speaker ?? item.meta})`), '',
    signoff, 'Un abrazo,', 'Juanjo', `Co-organizador de ${event.name.replace(/ \d{4}$/, '')}`, '',
    `¿Dudas? Responde este correo o escríbenos a ${event.contactEmail}.`, footerWhy, tracking,
  ].join('\n');
  return { subject, html, text };
}
