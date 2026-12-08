import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { campaignOpen } from './campaign.js';
import { parseCsv, recipients, firstName, recipientId } from '../scripts/campaign.mjs';
import { render } from '../scripts/campaigns/preregistro.mjs';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function open(query, env, userAgent = 'Mozilla/5.0') {
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const request = new Request(`https://flutterperu.com/api/email/open?${query}`, { headers: { 'User-Agent': userAgent } });
  return campaignOpen(request, env, ctx).then(async (res) => { await Promise.all(waits); return res; });
}

test('open pixel answers an uncached GIF and sends email_opened without the address', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response('{}'); };
  const res = await open('c=preregistro&r=0123456789abcdef', { POSTHOG_KEY: 'phc_test' }, 'Mozilla/5.0 (via ggpht.com GoogleImageProxy)');
  assert.equal(res.headers.get('Content-Type'), 'image/gif');
  assert.match(res.headers.get('Cache-Control'), /no-store/);
  assert.equal(new TextDecoder().decode((await res.arrayBuffer()).slice(0, 6)), 'GIF89a');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.event, 'email_opened');
  assert.equal(sent[0].body.distinct_id, 'email_0123456789abcdef');
  assert.deepEqual([sent[0].body.properties.campaign, sent[0].body.properties.proxy], ['preregistro', 'gmail']);
  assert.equal(sent[0].body.properties.$process_person_profile, false);
});

test('open pixel sends nothing without POSTHOG_KEY or with malformed parameters', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{}'); };
  assert.equal((await open('c=preregistro&r=0123456789abcdef', {})).status, 200);
  assert.equal((await open('c=preregistro&r=maria@example.com', { POSTHOG_KEY: 'k' })).status, 200);
  assert.equal((await open('c=<script>&r=0123456789abcdef', { POSTHOG_KEY: 'k' })).status, 200);
  assert.equal(calls, 0);
});

test('CSV parsing keeps quoted commas, quotes and newlines', () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\n'), [['a', 'b'], ['x, y', 'say "hi"\nthere']]);
});

test('recipients: only consented, valid, unique and not excluded addresses', () => {
  const csv = [
    'Fecha (Lima),Nombre,Correo,Perfil,Ciudad,Acepta correos',
    '2026-11-01,MARÍA josé Torres,maria.torres@gmail.com,dev-flutter,Lima,Sí',
    '2026-11-02,María,mariatorres+fc@googlemail.com,dev-flutter,Lima,Sí',
    '2026-11-03,Pedro,pedro@example.com,otro,Lima,No',
    '2026-11-04,Bot,bot@mailinator.com,otro,Lima,Sí',
    "2026-11-05,'=Ana,ana@example.com,otro,Cusco,Sí",
    '2026-11-06,Luis,luis@example.com,otro,Lima,Sí',
  ].join('\n');
  const { list, skipped } = recipients(csv, new Set(['luis@example.com']));
  assert.deepEqual(list.map((p) => [p.name, p.email]), [['María', 'maria.torres@gmail.com'], ['=ana', 'ana@example.com']]);
  assert.deepEqual(skipped, { consent: 1, invalid: 1, duplicate: 1, excluded: 1 });
  assert.equal(firstName('  juanjo  leon'), 'Juanjo');
  assert.equal(recipientId('preregistro', 'Maria.Torres@gmail.com'), recipientId('preregistro', 'mariatorres+x@googlemail.com'));
});

test('pre-registration email: escaped name, tracked links and pixel, no address inside', () => {
  const r = recipientId('preregistro', 'maria@example.com');
  const { subject, html, text } = render({ name: '<María>', r }, 'https://flutterperu.com');
  assert.match(subject, /agenda/);
  assert.match(html, /Hola, &#60;María&#62;\./);
  assert.ok(html.includes(`/api/email/open?c=preregistro&amp;r=${r}`));
  assert.ok(html.includes(`utm_campaign=venta_entradas&#38;r=${r}#entradas`));
  assert.ok(html.includes('https://flutterperu.com/email/speakers/alejandro-cumpa.jpg'));
  assert.ok(!html.includes('maria@example.com') && !text.includes('maria@example.com'));
  assert.match(text, /Compra tu entrada \(S\/30\): https:\/\/flutterperu\.com\/\?utm_source=preregistro/);
});
