/**
 * Asks ticket holders who gave only a first name for their full name, which the venue needs on its guest list.
 * Transactional (they bought a ticket), so it is a plain note with no images, links or tracking; they answer by reply.
 */
import { readFileSync } from 'node:fs';

const event = JSON.parse(readFileSync(new URL('../../src/data/event.json', import.meta.url), 'utf8'));

export const id = 'nombre-completo';
const brand = event.name.replace(/ \d{4}$/, '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const paragraphs = (name) => [
  `Hola, ${name}:`,
  `Gracias por comprar tu entrada para ${brand}. Bloom Tower nos pide la lista de asistentes con nombre y apellidos para dejarte pasar al edificio, y en tu registro solo aparece "${name}".`,
  '¿Me respondes este correo con tu nombre completo hoy antes de las 17:00? Así te incluimos en la lista que enviamos al venue.',
  'Aparte de eso, tu entrada sigue igual de válida y no tienes que hacer nada más.',
  ['Gracias,', 'Juanjo', `Co-organizador de ${brand}`],
];

/** `base` and `r` are accepted for the shared campaign interface; this email tracks nothing. */
export function render({ name }) {
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body><div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;max-width:600px">
${paragraphs(name).map((p) => `<p>${Array.isArray(p) ? p.map(esc).join('<br>') : esc(p)}</p>`).join('\n')}
</div></body></html>`;
  const text = paragraphs(name).map((p) => (Array.isArray(p) ? p.join('\n') : p)).join('\n\n');
  return { subject: `${name}, necesitamos tu nombre completo para tu entrada`, html, text, headers: [] };
}
