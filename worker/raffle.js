import tickets from '../src/content/tickets.json' with { type: 'json' };

/**
 * Raffle entries: a winner gets a paid entry without going through 360Pay. The order is a normal `paid` row
 * with `origin = 'raffle'` and `raffled_by` (who ran the raffle), so the cron issues its entry code and emails
 * it like any other ticket (worker/tickets.js → deliverPending), it takes a seat, and the door finds it in D1.
 * It is never sent to PostHog as a sale. Created with `npm run raffle` (scripts/raffle-ticket.mjs).
 */
const EMAIL = /^[a-z0-9_][a-z0-9._%+-]*@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const NAME = /^\p{L}[\p{L}\p{M}' .-]*$/u;

/** Same normalization and rules as the checkout (validateBuyer in worker/payments.js). */
export function raffleWinner({ name, email, by }) {
  const winner = {
    name: String(name ?? '').trim().replace(/\s+/g, ' '),
    email: String(email ?? '').trim().toLowerCase(),
    by: String(by ?? '').trim().replace(/\s+/g, ' '),
  };
  if (winner.name.length < 2 || winner.name.length > 80 || !NAME.test(winner.name)) throw new Error('invalid name');
  if (winner.email.length > 120 || !EMAIL.test(winner.email)) throw new Error('invalid email');
  if (winner.by.length < 2 || winner.by.length > 120) throw new Error('missing who ran the raffle (--by)');
  return winner;
}

// `wrangler d1 execute --command` takes literal SQL, so values are quoted here; this is the only escaping needed.
const sql = (value) => (value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`);

/**
 * One idempotent INSERT: running it twice for the same winner and raffle adds nothing.
 * `id` is any unique string; `now` an ISO timestamp.
 */
export function raffleInsert(input, { id, now }) {
  const { name, email, by } = raffleWinner(input);
  const [ticket] = tickets;
  return `INSERT INTO payment_orders
  (id, external_ref, ticket_id, ticket_name, amount_minor, customer_name, customer_email, consent_at,
   provider_request, status, paid_at, created_at, origin, raffled_by)
SELECT ${[`raffle-${id}`, `raffle-${id}`, ticket.id, ticket.name].map(sql).join(', ')}, ${Math.round(ticket.price * 100)},
  ${[name, email, now, '{}', 'paid', now, now, 'raffle', by].map(sql).join(', ')}
WHERE NOT EXISTS (SELECT 1 FROM payment_orders
  WHERE origin = 'raffle' AND customer_email = ${sql(email)} AND raffled_by = ${sql(by)});`;
}
