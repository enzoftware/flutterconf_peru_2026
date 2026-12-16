import tickets from '../src/content/tickets.json' with { type: 'json' };

/**
 * Free entries granted by the organizers, without 360Pay. Each one is a normal `paid` order with an `origin`:
 *
 *   raffle     a raffle winner; `origin_detail` says who ran the raffle (required)
 *   organizer  a member of the organizing team; `origin_detail` is their role or team (optional)
 *
 * The cron issues the entry code and emails the ticket like any paid order (worker/tickets.js → deliverPending),
 * and the door finds it in D1. Neither is sent to PostHog as a sale. A raffle entry takes a seat of the event
 * capacity; an organizer's does not, so the team never reduces the entries on sale.
 * Created with `npm run grant` (scripts/grant-ticket.mjs).
 */
export const GRANTS = {
  raffle: { detail: 'who ran the raffle (--by)', required: true },
  organizer: { detail: 'role or team (--by)', required: false },
};
const EMAIL = /^[a-z0-9_][a-z0-9._%+-]*@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const NAME = /^\p{L}[\p{L}\p{M}' .-]*$/u;
const DOCUMENT = /^[A-Z0-9]{6,12}$/;

/** Same normalization and rules as the checkout (validateBuyer in worker/payments.js). */
export function grantee(origin, { name, email, by, dni }) {
  const grant = GRANTS[origin];
  if (!grant) throw new Error(`unknown entry type "${origin}": use ${Object.keys(GRANTS).join(' or ')}`);
  const person = {
    origin,
    name: String(name ?? '').trim().replace(/\s+/g, ' '),
    email: String(email ?? '').trim().toLowerCase(),
    detail: String(by ?? '').trim().replace(/\s+/g, ' ') || null,
    // Required like at checkout: the venue's guest list needs it. Same normalization as normalizeDocument().
    document: String(dni ?? '').replace(/[\s.-]/g, '').toUpperCase() || null,
  };
  if (person.name.length < 2 || person.name.length > 80 || !NAME.test(person.name) || !/ .*\p{L}/u.test(person.name)) throw new Error('invalid name: use given name and surname');
  if (person.email.length > 120 || !EMAIL.test(person.email)) throw new Error('invalid email');
  if (!DOCUMENT.test(person.document ?? '')) throw new Error('invalid or missing DNI (--dni): 6 to 12 letters or digits');
  if (grant.required && (!person.detail || person.detail.length < 2)) throw new Error(`missing ${grant.detail}`);
  if (person.detail && person.detail.length > 120) throw new Error(`${grant.detail} is too long`);
  return person;
}

// `wrangler d1 execute --command` takes literal SQL, so values are quoted here; this is the only escaping needed.
export const sqlValue = (value) => (value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`);

/**
 * One idempotent INSERT: a raffle entry is saved once per email and raffle, an organizer entry once per email.
 * `id` is any unique string; `now` an ISO timestamp.
 */
export function grantInsert(origin, input, { id, now }) {
  const { name, email, detail, document } = grantee(origin, input);
  const [ticket] = tickets;
  const ref = `${origin}-${id}`;
  const same = origin === 'raffle' ? ` AND origin_detail = ${sqlValue(detail)}` : '';
  return `INSERT INTO payment_orders
  (id, external_ref, ticket_id, ticket_name, amount_minor, customer_name, customer_email, customer_document, consent_at,
   provider_request, status, paid_at, created_at, origin, origin_detail)
SELECT ${[ref, ref, ticket.id, ticket.name].map(sqlValue).join(', ')}, ${Math.round(ticket.price * 100)},
  ${[name, email, document, now, '{}', 'paid', now, now, origin, detail].map(sqlValue).join(', ')}
WHERE NOT EXISTS (SELECT 1 FROM payment_orders
  WHERE origin = ${sqlValue(origin)} AND customer_email = ${sqlValue(email)}${same});`;
}
