/**
 * Pre-registration campaign, "personal letter" version: the same news as preregistro.mjs written as a plain note
 * from Juanjo, to give it a better chance at Gmail's Primary tab instead of Promotions.
 *
 * Gmail picks the tab itself, but marketing signals push towards Promotions: image headers, buttons, prices in the
 * subject, tracking pixels and links, List-Unsubscribe. So this version has none of them: the subject carries the
 * person's name, the body is short paragraphs with one plain link, no colors (each client's own theme handles light
 * and dark mode), no images and no open pixel. Opens are not measured; replies are the signal.
 */
import { readFileSync } from 'node:fs';

const json = (path) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));
const event = json('src/data/event.json');
const agenda = json('src/content/agenda.json');

export const id = 'preregistro-personal';
const brand = event.name.replace(/ \d{4}$/, '');
const link = 'https://flutterperu.com/#entradas';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const talks = agenda.filter(({ items: [item] }) => item.speaker)
  .map(({ time, items: [item] }) => `${time} · ${item.title}, con ${item.speaker}`);

const paragraphs = (name) => [
  `Hola, ${name}:`,
  `Te escribo porque te anotaste en el pre-registro de ${brand} cuando todavía era solo una idea. Gracias por eso, de verdad nos animó a seguir adelante.`,
  `Ya tenemos todo listo. Es el sábado 19 de diciembre, de 9:00 a 15:00, en Bloom Tower (${event.address}, ${event.district}). Estas son las charlas:`,
  talks,
  `La entrada cuesta S/30 y con eso cubrimos el coffee break y el espacio de networking. Solo hay ${event.capacity} lugares, así que si quieres venir te recomiendo separar el tuyo pronto:`,
  link,
  'Si tienes cualquier duda, respóndeme este correo y te leo yo.',
  ['Un abrazo,', 'Juanjo', `Co-organizador de ${brand}`],
];
const footer = 'Te escribo porque te pre-registraste en flutterperu.com. Si prefieres no recibir más correos del evento, respóndeme con la palabra BAJA.';

/** `base` and `r` are accepted for the shared campaign interface; this version tracks nothing. */
export function render({ name }) {
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body><div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;max-width:600px">
${paragraphs(name).map((p) => (Array.isArray(p)
    ? `<p>${p.map(esc).join('<br>')}</p>`
    : p === link ? `<p><a href="${link}">${link.replace('https://', '')}</a></p>` : `<p>${esc(p)}</p>`)).join('\n')}
<p style="font-size:12px;opacity:.75">${esc(footer)}</p>
</div></body></html>`;
  const text = [...paragraphs(name).map((p) => (Array.isArray(p) ? p.join('\n') : p)), footer].join('\n\n');
  return { subject: `${name}, ya tenemos agenda para ${brand}`, html, text, headers: [] };
}
