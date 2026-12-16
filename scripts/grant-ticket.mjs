/**
 * Gives someone a free entry. Run: `npm run grant -- <raffle|organizer> --name "<full name>" --email <email> --dni <number> [--by "<text>"]`.
 *
 *   raffle | organizer  The kind of entry (worker/grants.js)
 *   --name <name>       Full name, as it should appear on the ticket
 *   --email <email>     Where the ticket goes
 *   --dni <number>      DNI, carné de extranjería or passport, for the venue's guest list (required)
 *   --by <text>         Raffle: who ran it, e.g. "Comunidad de diegoveloper" (required).
 *                       Organizer: their role or team, e.g. "Logística" (optional). Stored in D1 and shown in the email
 *   --env staging       Use the staging database (default: production)
 *   --send              Really insert it. Without it, it only prints the SQL
 *
 * The entry is a `paid` order with that `origin`. The Worker cron (every 10 minutes) issues its FC26 code and emails
 * the ticket, as for any paid order. Running it twice for the same person adds nothing (for raffles: the same raffle).
 * Needs the migrations applied (0007) and `npx wrangler login`.
 */
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { grantInsert, grantee, sqlValue } from '../worker/grants.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const DATABASES = { production: 'flutterconf-peru-2026-payments', staging: 'flutterconf-peru-2026-payments-staging' };
const run = promisify(execFile);

async function d1(target, command) {
  const env = { ...process.env };
  if (!env.CLOUDFLARE_API_TOKEN) delete env.CF_API_TOKEN;
  const args = ['wrangler', 'd1', 'execute', DATABASES[target], '--remote', '--json', '--command', command];
  if (target === 'staging') args.push('--env', 'staging');
  const { stdout } = await run('npx', args, { cwd: root, env, maxBuffer: 1 << 20 });
  return JSON.parse(stdout).flatMap((result) => result.results ?? []);
}

const { values, positionals: [origin] } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' }, email: { type: 'string' }, dni: { type: 'string' }, by: { type: 'string' },
    env: { type: 'string', default: 'production' }, send: { type: 'boolean', default: false },
  },
});
if (!DATABASES[values.env]) throw new Error('--env must be production or staging');
const person = grantee(origin, values);
const insert = grantInsert(origin, values, { id: randomUUID(), now: new Date().toISOString() });

if (!values.send) {
  console.log(`Dry run (${values.env}). Add --send to insert:\n\n${insert}`);
} else {
  await d1(values.env, insert);
  const rows = await d1(values.env, `SELECT id, customer_name, customer_email, origin, origin_detail, status, ticket_code, email_status
    FROM payment_orders WHERE origin = ${sqlValue(origin)} AND customer_email = ${sqlValue(person.email)}
    ${origin === 'raffle' ? `AND origin_detail = ${sqlValue(person.detail)}` : ''}`);
  if (!rows.length) throw new Error('the entry was not found after the insert');
  console.log(rows);
  const [row] = rows;
  console.log(row.ticket_code
    ? `Already issued: ${row.ticket_code} (email ${row.email_status ?? 'pending'}).`
    : 'Saved. The cron issues the entry code and emails the ticket within 10 minutes.');
}
