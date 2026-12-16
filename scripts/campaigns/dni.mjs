/**
 * Asks ticket holders for their DNI (or carné de extranjería / passport), which the venue needs on its guest list.
 * Whoever still has a single-word name in the order (`fullName`, the name as listed) is also asked for their surname.
 * One buyer with several entries gets one email: list their attendees in `fullName` separated by " | ".
 * Transactional, so it is a plain note with no images, links or tracking; they answer by reply.
 */
import { readFileSync } from 'node:fs';

const event = JSON.parse(readFileSync(new URL('../../src/data/event.json', import.meta.url), 'utf8'));

export const id = 'dni';
const brand = event.name.replace(/ \d{4}$/, '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const paragraphs = (name, needsSurname, attendees) => [
  `Hola, ${name}:`,
  `Ya falta poco para ${brand}, el sábado 19 de diciembre. Para dejarte pasar al edificio, Bloom Tower nos pide la lista de asistentes con su número de DNI.`,
  attendees.length > 1
    ? `Compraste ${attendees.length} entradas. ¿Me respondes este correo con el número de DNI de cada asistente (${attendees.join(' y ')})? Si alguien no tiene DNI, su carné de extranjería o pasaporte también sirve.`
    : needsSurname
    ? '¿Me respondes este correo con tu nombre completo (nombre y apellidos) y tu número de DNI? Si no tienes DNI, tu carné de extranjería o pasaporte también sirve.'
    : '¿Me respondes este correo con tu número de DNI? Si no tienes DNI, tu carné de extranjería o pasaporte también sirve.',
  'Solo lo usamos para la lista de ingreso que enviamos al venue. Tu entrada sigue igual de válida y no tienes que hacer nada más.',
  ['Gracias,', 'Juanjo', `Co-organizador de ${brand}`],
];

/** `base` and `r` are accepted for the shared campaign interface; this email tracks nothing. */
export function render({ name, fullName = name }) {
  const attendees = fullName.split('|').map((n) => n.trim()).filter(Boolean);
  const needsSurname = attendees.length === 1 && !/\s/.test(attendees[0]);
  const body = paragraphs(name, needsSurname, attendees);
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body><div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;max-width:600px">
${body.map((p) => `<p>${Array.isArray(p) ? p.map(esc).join('<br>') : esc(p)}</p>`).join('\n')}
</div></body></html>`;
  const text = body.map((p) => (Array.isArray(p) ? p.join('\n') : p)).join('\n\n');
  const subject = attendees.length > 1 ? `${name}, necesitamos los DNI de tus entradas` : needsSurname ? `${name}, necesitamos tu nombre completo y DNI para tu entrada` : `${name}, necesitamos tu DNI para tu entrada`;
  return { subject, html, text, headers: [] };
}
