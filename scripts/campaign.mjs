/**
 * Email campaigns from entradas@flutterperu.com through Cloudflare Email Sending (`wrangler email sending send`),
 * one email per person, so nobody sees the other addresses. Run: `npm run campaign -- <campaign> [options]`.
 *
 *   --list <file.csv>   Sign-ups exported from the Google Sheet (columns Nombre, Correo, Acepta correos)
 *   --send              Really send. Without it nothing is sent: it prints who would get the email and writes
 *                       exports/campaign/<campaign>/preview.html and .txt for the first recipient
 *   --test <email>      Send one copy to this address with "[PRUEBA]" in the subject (repeatable; no list needed)
 *   --name <name>       Name used in the --test copies (default "Juanjo")
 *   --base <url>        Host of the images and the open pixel (default https://flutterperu.com; a PR preview for tests)
 *   --exclude <file>    Addresses to skip, one per line (people who answered BAJA)
 *   --limit <n>         Send to the first n pending recipients only
 *   --delay <ms>        Pause between emails (default 1000; 8000 with --via gmail)
 *   --via gmail         Send from your own Gmail over SMTP instead of Cloudflare (see below)
 *
 * Every send is logged in exports/campaign/<campaign>/sent.csv (git-ignored: it holds emails), and a later run skips
 * whoever already got it, so an interrupted run resumes. Only rows that accepted emails, with a valid, non-disposable
 * address, are sent, once per address (googlemail/dots/+tags count as the same person, like the sign-up form).
 *
 * --via gmail sends each email from GMAIL_USER with a Google app password (GMAIL_APP_PASSWORD; needs 2-step
 * verification), both read from .env and never committed. It reads like a person-to-person email, which gives it a
 * better chance at Gmail's Primary tab, but Gmail caps a personal account at about 500 recipients a day, so a run
 * stops at 400; run it again the next day to continue. Replies go to that Gmail address.
 *
 * Auth: wrangler's own login (`npx wrangler login`). A CF_API_TOKEN in the shell (the deprecated name) takes
 * precedence and may lack Email Sending, so it is dropped unless CLOUDFLARE_API_TOKEN is set.
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { emailKey, isDisposable } from '../src/lib/registration.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const event = JSON.parse(readFileSync(join(root, 'src/data/event.json'), 'utf8'));
// Gmail allows a personal account about 500 recipients a day; leave room for the person's own email.
const GMAIL_PER_RUN = 400;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

const norm = (s) => s.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
/** First name as people write it: "MARÍA josé" → "María". The sheet prefixes formula-like values with '. */
export const firstName = (name) => {
  const word = name.replace(/^'/, '').trim().split(/\s+/)[0] ?? '';
  return word ? word[0].toLocaleUpperCase('es') + word.slice(1).toLocaleLowerCase('es') : '';
};
/** Recipient hash for the open pixel and links: stable per campaign and person, never the email itself. */
export const recipientId = (campaign, email) => createHash('sha256').update(`${campaign}:${emailKey(email)}`).digest('hex').slice(0, 16);

/** The rows of the sheet export that may get the campaign, plus why the others are skipped. */
export function recipients(csv, exclude = new Set()) {
  const [head = [], ...rows] = parseCsv(csv);
  const col = (...names) => head.findIndex((h) => names.includes(norm(h)));
  const name = col('nombre', 'name'), email = col('correo', 'email', 'e-mail'), consent = col('acepta correos', 'consent');
  if (name < 0 || email < 0) throw new Error('The CSV needs a header row with Nombre and Correo columns.');
  const list = [], skipped = { consent: 0, invalid: 0, duplicate: 0, excluded: 0 }, seen = new Set();
  for (const row of rows) {
    const address = (row[email] ?? '').trim().toLowerCase();
    if (consent >= 0 && !/^(si|yes|true|1)$/.test(norm(row[consent] ?? ''))) { skipped.consent++; continue; }
    if (!EMAIL_RE.test(address) || isDisposable(address) || !firstName(row[name] ?? '')) { skipped.invalid++; continue; }
    const key = emailKey(address);
    if (seen.has(key)) { skipped.duplicate++; continue; }
    seen.add(key);
    if (exclude.has(key)) { skipped.excluded++; continue; }
    list.push({ email: address, key, name: firstName(row[name]), fullName: row[name].replace(/^'/, '').trim().replace(/\s+/g, ' ') });
  }
  return { list, skipped };
}

const run = promisify(execFile);

let gmail;
/** Gmail SMTP with the app password from .env; timeouts so a stalled connection fails the email instead of hanging. */
async function sendGmail({ to, subject, html, text, headers }) {
  if (!gmail) {
    const { GMAIL_USER: user, GMAIL_APP_PASSWORD: pass } = process.env;
    if (!user || !pass) throw new Error('--via gmail needs GMAIL_USER and GMAIL_APP_PASSWORD in .env (a Google app password).');
    const { default: nodemailer } = await import('nodemailer');
    gmail = { user, transport: nodemailer.createTransport({
      service: 'gmail', auth: { user, pass: pass.replace(/\s/g, '') }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
    }) };
  }
  const extra = Object.fromEntries((headers ?? []).map((h) => [h.slice(0, h.indexOf(':')), h.slice(h.indexOf(':') + 1)]));
  await gmail.transport.sendMail({ from: { name: process.env.GMAIL_FROM_NAME || 'Juanjo', address: gmail.user }, to, subject, html, text, headers: extra });
}
/** `fromName` and `headers` come from the template's render(); the defaults suit a designed bulk email. */
async function send({ to, subject, html, text, fromName, headers }) {
  const env = { ...process.env };
  if (!env.CLOUDFLARE_API_TOKEN) delete env.CF_API_TOKEN;
  const sender = fromName ?? `Juanjo de ${event.name.replace(/ \d{4}$/, '')}`;
  const extra = (headers ?? [`List-Unsubscribe:<mailto:${event.contactEmail}?subject=BAJA>`]).flatMap((h) => ['--header', h]);
  const { stdout } = await run('npx', ['wrangler', 'email', 'sending', 'send',
    '--from', event.contactEmail, '--from-name', sender, '--reply-to', event.contactEmail, '--reply-to-name', sender,
    '--to', to, '--subject', subject, '--html', html, '--text', text, ...extra,
  ], { cwd: root, env, maxBuffer: 1 << 20 });
  if (!/Queued for/.test(stdout)) throw new Error(stdout.trim().split('\n').pop() || 'no confirmation from wrangler');
}

async function main() {
  const { values, positionals: [campaign] } = parseArgs({
    allowPositionals: true,
    options: {
      list: { type: 'string' }, send: { type: 'boolean' }, test: { type: 'string', multiple: true },
      name: { type: 'string', default: 'Juanjo' }, base: { type: 'string', default: 'https://flutterperu.com' },
      exclude: { type: 'string' }, limit: { type: 'string' }, delay: { type: 'string' }, via: { type: 'string', default: 'cloudflare' },
    },
  });
  if (!campaign || !/^[a-z0-9-]+$/.test(campaign) || !existsSync(join(root, `scripts/campaigns/${campaign}.mjs`))) {
    throw new Error('Usage: npm run campaign -- <campaign> --list sheet.csv [--send] | --test you@example.com (campaigns live in scripts/campaigns/)');
  }
  if (!['cloudflare', 'gmail'].includes(values.via)) throw new Error('--via is cloudflare (default) or gmail.');
  const viaGmail = values.via === 'gmail';
  if (viaGmail) { try { process.loadEnvFile(join(root, '.env')); } catch { /* the variables may come from the shell */ } }
  const deliver = viaGmail ? sendGmail : send;
  const delay = Number(values.delay ?? (viaGmail ? 8000 : 1000));
  const template = await import(`./campaigns/${campaign}.mjs`);
  const base = values.base.replace(/\/$/, '');
  const out = join(root, 'exports/campaign', campaign);
  mkdirSync(out, { recursive: true });

  if (values.test?.length) {
    for (const to of values.test) {
      const email = template.render({ name: values.name, r: recipientId(campaign, to) }, base);
      await deliver({ to, ...email, subject: `[PRUEBA] ${email.subject}` });
      console.log(`test sent to ${to}`);
    }
    return;
  }
  if (!values.list) throw new Error('Pass --list <sheet.csv> (or --test <email>).');
  const exclude = new Set(values.exclude ? readFileSync(values.exclude, 'utf8').split(/\r?\n/).filter((l) => l.includes('@')).map((l) => emailKey(l.trim())) : []);
  const { list, skipped } = recipients(readFileSync(values.list, 'utf8'), exclude);
  const log = join(out, 'sent.csv');
  const done = new Set(existsSync(log) ? parseCsv(readFileSync(log, 'utf8')).filter((r) => r[1] === 'ok').map((r) => r[0]) : []);
  const pending = list.filter((p) => !done.has(p.key)).slice(0, values.limit ? Number(values.limit) : viaGmail ? GMAIL_PER_RUN : undefined);
  console.log(`${list.length} recipients (${done.size} already sent, ${pending.length} to send now); skipped: ${JSON.stringify(skipped)}`);

  if (!values.send) {
    const sample = pending[0] ?? list[0];
    if (sample) {
      const email = template.render({ name: sample.name, fullName: sample.fullName, r: recipientId(campaign, sample.email) }, base);
      writeFileSync(join(out, 'preview.html'), email.html);
      writeFileSync(join(out, 'preview.txt'), `Subject: ${email.subject}\n\n${email.text}`);
      console.log(`Dry run, nothing sent. Preview for ${sample.name}: ${join(out, 'preview.html')}\nAdd --send to send.`);
    }
    return;
  }
  if (!existsSync(log)) writeFileSync(log, 'key,status,at,detail\n');
  let ok = 0, failed = 0;
  for (const [i, person] of pending.entries()) {
    const email = template.render({ name: person.name, fullName: person.fullName, r: recipientId(campaign, person.email) }, base);
    try {
      await deliver({ to: person.email, ...email });
      appendFileSync(log, `${person.key},ok,${new Date().toISOString()},\n`);
      ok++;
    } catch (error) {
      const detail = String(error?.stderr || error?.response || error?.message || error).replace(/\s+/g, ' ').replace(/"/g, "'").slice(0, 200);
      appendFileSync(log, `${person.key},error,${new Date().toISOString()},"${detail}"\n`);
      failed++;
      console.error(`failed: ${person.email}: ${detail}`);
    }
    console.log(`${i + 1}/${pending.length}`);
    if (i < pending.length - 1) await new Promise((resolve) => setTimeout(resolve, delay));
  }
  gmail?.transport.close();
  console.log(`Done: ${ok} sent, ${failed} failed. Log: ${log}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
