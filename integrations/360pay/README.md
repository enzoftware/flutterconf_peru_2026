# 360Pay checkout

The landing sells one entry per checkout at a single price of **S/30** per person.
The authoritative catalog is `src/content/tickets.json`, imported into both Astro and the Worker.
Changing a price only affects new orders; existing orders and provider replays keep their original snapshot.
Issuance stops at the event capacity (see Abuse protection). A paid order gets an entry code with a QR, shown on
the page and emailed to the buyer (see Tickets and email). There is no check-in app yet: staff look codes up in D1.

## Architecture

```text
Landing #entradas → same-origin Cloudflare Worker /api/payments/order
                                  ↓ immutable order + request in D1
                                  ↓ POST /v1/payment-coupons → 360Pay
                                  ↓ code, payment_reference, payment_url, bank_deeplinks

360studio → signed POST /api/payments/webhook → atomic D1 confirmation
Landing → authenticated GET /api/payments/order → saved status + provider reconciliation
```

The API key, Workspace and assigned payment prefix only live in the Worker. The browser cannot set
an amount, currency, coupon ID, or paid state. The checkout replaces the newsletter form on the active landing;
the original Google Sheets integration remains in the repository for reference.
Astro still generates static pages. GitHub Pages can display the landing but cannot execute this backend:
its checkout stays unavailable. Use the Cloudflare deployment for payments.

API and webhook contracts verified against the public documentation on 2026-12-03:

- [OpenAPI](https://api.360studio.app/docs/json/api)
- [API reference](https://api.360studio.app/docs/api)
- [Webhook guide](https://api.360studio.app/docs/webhooks)

## Business configuration

In **Client → Administración → API y webhooks → API keys**, obtain:

- A Business API key with `payment_coupons:write` and `payment_coupons:read`.
- The ID of an active Workspace with Payments enabled.
- The Business's assigned payment prefix. This integration accepts 1–6 uppercase alphanumeric characters
  and appends six unambiguous characters (no 0/O/1/I). New codes are 7–12 characters in total, depending on
  the prefix; for example, a three-character prefix produces a nine-character code. D1 reserves each code
  uniquely before calling the provider and retries a colliding candidate. Existing codes never change.

The create request uses `Authorization: Bearer …` and **`x-workspace-id`**, and contains
`payment_coupon_code`, `customer_name`, `amount`, `currency`, `external_ref`, `description`, `expiry_date`.
The API can create the limited payment contact from the code and customer name, so no additional contact-write
scope is needed. The attendee email, profile (the original “¿Cómo te describes?” choices) and checkout consent
are kept in D1; they are not newsletter opt-ins. The form uses the original name/email fields and profile chips,
with “Comprar entrada” as its submit label.

`payment_coupon_code` is the generated customer code; `payment_reference` identifies the coupon.
Neither is a bank transaction number. Open the returned `payment_url` for bank-specific payment instructions.
URLs are supplied by 360Pay; the integration does not construct bank links.
The checkout keeps the coupon reference internal. `PaymentMethods.astro` presents bank names in a compact
horizontal radio group with only bank names: a single row on desktop, wrapping on mobile. The selected bank
is underlined, and keyboard focus remains visible, using the site's colors, outlines and typography.
Yape, BCP and Interbank use the provider's exact
bank URL: desktop shows its QR, and mobile/coarse-pointer layouts show **Abrir {bank}**.
BBVA and Scotiabank use five numbered payment-by-code steps, including the saved order's actual amount;
they do not show a QR or app-opening button, even if a bank link exists. A null link does not hide these banks.
The instructions live in the build-validated `paymentInstructions` collection and record their official sources:
[BBVA](https://www.bbva.pe/blog/mis-finanzas/ahorro/asocia-tu-cuenta-para-el-pago-de-servicios-basicos-en-peru.html),
[Scotiabank](https://www.scotiabank.com.pe/Personas/Canales-digitales/canales/scotia-digital), and
[360Pay's bank-service code method](https://360pay.pe/).
Every option keeps the same coupon, amount and automatic confirmation.
Polling and reloads of the same tab preserve the selected bank. There is no external generic payment picker
or `payment_url` fallback.
The `uqr` runtime dependency generates the QR locally without sending payment links to an external QR service.
The total always comes from the saved order, currently PEN 30.00 for new purchases.

The expiry date is the event start in Lima. **360Pay treats this date as informational**: it does not
automatically stop an active coupon from being payable. Switching off new sales does not annul already
issued coupons. Manage an annulment explicitly through 360studio when needed.

## Local setup

Use Node 24 (`nvm use`) and `npm ci`. Worker credentials belong in `.dev.vars`, never `.env` or a `PUBLIC_` variable:

```sh
cp .dev.vars.example .dev.vars
```

Fill in the sandbox key, Workspace and prefix. The webhook signing secret is optional for sandbox-only
issuance and polling; webhook delivery stays disabled until that secret is configured. Production requires it.
`.dev.vars.example` selects
`https://sandbox.api.360studio.app/v1`; it must use a `pk_test_…` key.
The default deployed configuration selects production and requires `pk_live_…`. Mixed environments are refused.

```sh
npx wrangler d1 migrations apply PAYMENTS_DB --local
npm run build:cf
npm run preview:cf
```

Open `http://localhost:8787/#entradas`. `npm run dev` and `npm run preview` only serve Astro;
they do not provide the payment routes. With incomplete configuration, the form stays disabled.
The page uses production-ready wording in every environment. Sandbox remains a provider setting;
it does not grant a real entry even though the visual confirmation uses the same customer-facing copy.

The public webhook requires HTTPS and cannot target localhost. Test real webhook delivery on staging or a PR
preview (below). Do not point a production subscription at local data.

## Environments

| | Production | Staging | PR previews |
| --- | --- | --- | --- |
| URL | `flutterperu.com` | `staging.flutterperu.com` | `pr-<n>-flutterconf-peru-2026-staging.jjleoncamilo.workers.dev` |
| Worker | `flutterconf-peru-2026` | `flutterconf-peru-2026-staging` | preview versions of the staging Worker |
| Deploys | published GitHub release (`deploy-cloudflare.yml`) | push to `main` (`deploy-staging.yml`) | PR opened or updated (`preview.yml`) |
| 360Pay | live, `pk_live_…` | sandbox, `pk_test_…` | sandbox (staging secrets) |
| D1 | `flutterconf-peru-2026-payments` | `flutterconf-peru-2026-payments-staging` | the staging database |

Both databases exist and their IDs are in `wrangler.jsonc` (`env.staging` for staging). Staging and previews
are built with `npm run build:staging`: no PostHog key and an `X-Robots-Tag: noindex` header.
A preview version shares the staging Worker's bindings and secrets, so a sandbox purchase on a preview is
confirmed by the staging webhook and shows as paid on the preview. Previews do not apply the PR's D1
migrations; staging gets them when the PR merges. `wrangler versions upload` never changes the active version.

## Cloudflare configuration

1. Authenticate with `npx wrangler login`.
2. Set the Worker secrets of each environment with `npx wrangler secret put NAME` (production) and
   `npx wrangler secret put NAME --env staging` (staging, sandbox values):

   ```text
   STUDIO_API_KEY
   STUDIO_WORKSPACE_ID
   STUDIO_PAYMENT_PREFIX
   STUDIO_WEBHOOK_SECRET
   TURNSTILE_SECRET_KEY
   ```

   Wrangler refuses `secret put` while the Worker's latest version is not the deployed one, which happens on
   staging after any PR preview upload. Run `npm run deploy:staging` from an up-to-date `main` first.

   Where the values come from in 360studio (open the Business overview, then **Administración → API y webhooks**):
   - `STUDIO_API_KEY`: **API keys**. The full key is only shown when it is created or rotated.
   - `STUDIO_WORKSPACE_ID`: **API keys → Workspaces y acceso por API key → `x-workspace-id`**.
   - `STUDIO_PAYMENT_PREFIX`: **API keys → Datos de integración → Prefijo de recaudo**.
   - `STUDIO_WEBHOOK_SECRET`: **Webhooks**, shown when the subscription is created.

3. The deploy workflows apply the schema. By hand: `npx wrangler d1 migrations apply PAYMENTS_DB --remote --env=""`
   (production) or `--env staging`.
4. Deploy by hand with `npm run deploy:cf` (production) or `npm run deploy:staging`.

In 360studio **API y webhooks → Webhooks**, create a **Pago confirmado / PAYMENT_PAID** subscription per
environment, in the matching sandbox or live Business configuration:

```text
https://flutterperu.com/api/payments/webhook          production
https://staging.flutterperu.com/api/payments/webhook  staging and PR previews
```

Save each full signing secret as that environment's `STUDIO_WEBHOOK_SECRET`. Keep the default payload shape:
**Incluir campos no mapeados** on, and no payload mapping or additional fields. With that switch off and no mapping,
360studio sends an empty JSON body and the Worker answers `400 bad_request`, even to **Enviar prueba**. The public `/v1` API cannot create or manage webhook subscriptions. Use **Enviar prueba**
and verify an HTTP 200 delivery in the history, then run a coordinated sandbox payment before enabling production.

The deploy workflows run the tests, apply D1 migrations and deploy the Worker. Worker secrets are managed
in Cloudflare independently of the public build-time PostHog/Google Sheets variables. The `CLOUDFLARE_API_TOKEN`
repository secret needs **Account · D1 · Edit** in addition to the Worker deployment permissions.

`PAYMENTS_ENABLED=false` stops **new** orders while keeping existing orders, recovery and webhooks available.
During a planned signing-secret rotation, optionally configure `STUDIO_WEBHOOK_PREVIOUS_SECRET` until older
deliveries have been resolved. Remove it immediately if it was compromised.

## Abuse protection

A new order passes these checks in order; retries and polling of an existing order skip them:

1. **Cloudflare Turnstile.** The widget "FlutterConf Perú checkout" (managed mode, `flutterperu.com` and
   `jjleoncamilo.workers.dev`) loads on the first interaction with the form and stays invisible unless Cloudflare
   needs a click. Its public site key is `TURNSTILE_SITE_KEY` in `wrangler.jsonc` and reaches the page through
   `/api/payments/catalog`; the Worker verifies each token with `TURNSTILE_SECRET_KEY` before touching D1 or 360Pay,
   so scripts never spend the quota. A Turnstile outage fails closed (`verification_unavailable`).
   Production refuses to sell without it; locally, `.dev.vars.example` uses Cloudflare's always-pass test keys.
2. **Quotas.** 10 new orders per hashed IP per 10 minutes and 60 overall per minute. IP buckets are deleted after an hour.
3. **Per email.** One address may hold 3 unpaid orders from the last 30 minutes (`email_limit`). Paid entries, for
   example for friends, do not count.
4. **Seats.** Paid orders plus unpaid orders from the last 30 minutes may not exceed `event.capacity`
   (50, `src/data/event.json`; staging overrides it with `PAYMENTS_CAPACITY`). The check is part of the insert, so
   simultaneous buyers cannot overfill the room. Full with paid orders returns `sold_out`; full with recent unpaid
   holds returns `seats_held` until they expire. An expired hold stays payable at 360Pay and still confirms if paid,
   so a late payment can exceed the capacity slightly; annul abandoned coupons in 360studio if that matters.
   The catalog reports `sold_out` and `seats_available`, and the form says so instead of opening.

At the edge, a Cloudflare WAF rate-limiting rule on `POST /api/payments/order` blocks floods before they invoke the Worker.

## Recovery and confirmation

- The browser creates a random UUID recovery token. Only its SHA-256 hash is stored. The token travels in
  the Authorization header and is kept in this tab's session storage, never in URLs or analytics.
- D1 stores the exact provider request before emission. A timeout or concurrent retry reuses the same
  `external_ref`, code, price and expiry. Changing buyer data on the same attempt returns a conflict.
- Reloading the tab recovers an issued code. If issuance was interrupted, the authenticated status request
  replays the exact saved provider request without asking for attendee details again. Closing the browser session loses automatic recovery; organizers can find the order
  in D1 by attendee email or its coupon identifiers. The interface never offers to pay a second time after
  an uncertain response.
- See Abuse protection for Turnstile, quotas, seats and the per-email limit. Existing-order retries and
  recovery skip all of them.
- A webhook verifies HMAC-SHA256 over **timestamp + "." + unchanged raw body**, with a five-minute window.
  `PAYMENT_PAID` must be an array, including a single payment. Every element is validated before a single
  atomic D1 batch saves confirmations and the stable `X-360Studio-Event-Id` receipt.
  A single indexed lookup resolves the whole delivery, keeping the D1 request count bounded for grouped
  bank payments. Receipt-hash guards also reject conflicting event IDs that arrive concurrently.
- Coupon ID, reference, amount, currency and optional external reference must match the saved order.
  Duplicate deliveries are acknowledged without repeating state changes. Unrelated Business coupons are
  ignored. If a webhook overtakes the creation response, it returns 503 so 360studio retries.
- A webhook test never marks an order paid. Simulated payment notifications cannot confirm production orders.
- Polling independently reads `GET /v1/payment-coupons/{id}` with the same Workspace header. This recovers
  missed notifications and limits provider refreshes to one per order per 15 seconds. Only provider `paid`
  or a validated payment webhook confirms payment; `active` and `pending_confirmation` remain unpaid.
- Delayed responses cannot overwrite an already confirmed payment. Confirmation is automatic, without a
  manual consultation button or a fixed check limit. The page polls every 15 seconds while visible and online,
  backs off to 30–60 seconds during errors, and resumes on return to the tab or reconnection. It stops after
  a terminal status. Repeated checks do not redraw the QR or replace unchanged text selections.
- A validated `paid` response replaces the payment controls with `PaymentConfirmation.astro`: Dash, a green
  check, a short one-time animation and the paid total. Code/copy controls, banks and QR are hidden; the code
  text and active bank URL are cleared. `pending_confirmation` continues to show the pending payment view.
  The confirmation uses the same customer-facing wording in every environment. Reduced-motion preferences
  disable the celebration.

## Tickets and email

- **Entry code.** When an order becomes paid, it gets a `ticket_code` such as `FC26-7KQM-X3RD` (40 random bits, no
  0/O/1/I, unique index). The webhook sets it in the same D1 batch that marks the order paid; a status check or the
  cron sets it for orders paid by polling or before this feature. It never changes. The QR encodes only the code.
- **On the page.** A paid status response adds `ticket_code`, `attendee` (name and email) and `email`
  (`off`, `sending`, `sent` or `failed`). Unpaid responses still carry no customer data. The confirmation shows the QR,
  the code, the attendee's details and where the email went. While the email is `sending` the page keeps checking.
  A `mailto:` link to `contactEmail` (`src/data/event.json`, `entradas@flutterperu.com`) carries the code in its subject.
- **Email.** `worker/tickets.js` sends one email per ticket through Cloudflare Email Sending (`send_email` binding
  `TICKET_EMAIL`, sender `TICKET_EMAIL_FROM`), with the QR as an inline PNG, the code and the event details. Sandbox
  emails start with `[PRUEBA]`. An atomic claim in D1 (`email_status`) prevents duplicates between the webhook, the page
  and the cron. A failed send is retried after two minutes by the next status check or the cron (`*/10 * * * *`),
  at most eight per run to stay under the Free plan's 50 subrequests. Logs keep only the Email Service error code.
  Without `TICKET_EMAIL_FROM` emails are off and the page asks the buyer to keep a screenshot.
- **Payment-code email.** Once the 360Pay coupon exists, the buyer also gets the code by email (`couponEmail` in
  `worker/emails.js`): the code, the total, a «Pagar ahora» button (`payment_url`) and the steps per bank. It goes out
  after the response (`waitUntil`) with its own atomic claim (`coupon_email_status`, migration `0005`), so replays of
  the same purchase never send it twice. A failure is retried by status checks and the cron only while the order is
  unpaid and its seat is held (30 minutes). Unpaid status responses add `code_email` (`off`, `sending`, `sent`,
  `failed`) without any customer data, and the page mentions the email once it is sent.
- **Design.** Both emails use the "Afiche nocturno" style (`worker/emails.js`) in a Gmail-safe form. Everything dark
  (chicha stripes, brand, date, the neon Monchila title and Dash) is one inline PNG header from `public/email/`
  (rendered by `npm run social`, read through the `ASSETS` binding), because Gmail's dark mode recolors HTML
  backgrounds and text but never images. The rest is light: white page, cards with an ink outline and a hard red
  shadow, yellow buttons, all in Arial (Gmail loads no web fonts). Without the PNG the header falls back to HTML.
  The ticket email adds a Google Calendar link, a «Cómo llegar» link and an `.ics` invite.
- **Deliverability.** SPF, DKIM (`d=flutterperu.com`) and DMARC pass in Gmail. A new sending domain still lands in
  spam until it builds reputation: mark test emails as «No es spam», add the domain to Google Postmaster Tools and
  avoid bulk test sends to many new addresses at once.
- **Check at the door.** `SELECT customer_name, status, origin, origin_detail FROM payment_orders WHERE ticket_code = 'FC26-…'`.
- **Granted entries (raffles and organizers).** Free entries without 360Pay, with
  `npm run grant -- <raffle|organizer> --name "<full name>" --email <email> [--by "<text>"]` (dry run; add `--send` to
  save it, `--env staging` for staging). It inserts a `paid` order with that `origin` and an `origin_detail`
  (migration `0007`, `worker/grants.js`):
  - `raffle`: `--by` is who ran the raffle, e.g. "Comunidad de diegoveloper" (required). Saved once per email and raffle.
    It takes a seat of the event capacity. The email header says «¡Ganaste tu entrada!» and names the raffle.
  - `organizer`: `--by` is an optional role or team, e.g. "Logística". Saved once per email. It does **not** take a
    seat on sale, so the team never reduces the entries sold. The email header says «¡Gracias, equipo!».

  The cron issues the entry code and emails the ticket within 10 minutes, with a row that says where the entry came
  from instead of a total. Granted entries are never sent to PostHog as `ticket_paid`. `amount_minor` keeps the
  ticket's face value, so count revenue with `origin = 'purchase'`. List them with
  `SELECT origin, origin_detail, customer_name, customer_email, ticket_code, email_status FROM payment_orders WHERE origin != 'purchase'`.

### Email setup (once per account)

1. **Sending.** Onboard the domain: `npx wrangler email sending enable flutterperu.com`, then add the DNS records that
   `npx wrangler email sending dns get flutterperu.com` lists (Cloudflare adds them when the zone is in the same account).
   Sending to any address needs the **Workers Paid** plan; on Free, only verified destination addresses receive mail.
2. **Inbox for `entradas@flutterperu.com`.** Cloudflare has no mailbox, but Email Routing forwards to one:
   ```sh
   npx wrangler email routing enable flutterperu.com
   npx wrangler email routing addresses create <organizer inbox>   # confirm the verification email
   npx wrangler email routing rules create flutterperu.com --name entradas --match-type literal \
     --match-field to --match-value entradas@flutterperu.com --action-type forward --action-value <organizer inbox>
   ```
   Buyers who reply to the ticket email reach the same inbox (`replyTo`).
3. Locally, `wrangler dev` simulates the binding and writes each email (HTML, text, QR) under `.wrangler/tmp/email/`.

D1 contains attendee personal data. Restrict administrative access and establish the event's retention period.
Back up the production database and preserve order snapshots when editing the catalog.

## Analytics

The checkout sends a PostHog funnel from the browser (`src/scripts/checkout.ts` lists every event and
property): `checkout_viewed` → `checkout_started` → `checkout_submitted` → `checkout_code_issued` →
`checkout_bank_selected` / `checkout_bank_opened` / `checkout_code_copied` → `checkout_paid` →
`checkout_ticket_email`, plus `checkout_invalid` / `checkout_failed` with a `reason`, `checkout_abandoned`
(beacon, before a code exists), `checkout_status` (`pending_confirmation`, `voided`), `checkout_resumed`
and `checkout_availability`. Clicks on `entradas@flutterperu.com` send `contact_email_click` with
`label` (`checkout`, `ticket`, `footer`).

No name, email, payment code, ticket code or recovery token goes to PostHog. `checkout_paid` fires when
the buyer's tab sees the order paid (live or after a reload), once per order and tab, so it undercounts
buyers who pay and never come back.

The Worker closes that gap with a server-side `ticket_paid` event (`worker/analytics.js`), sent once per
paid order by whichever path sees the payment first: the webhook, the buyer's status check or the cron.
Properties: `source` (`webhook`, `status_check`, `cron`), `ticket`, `amount`, `currency`, `role`, `sandbox`.
Its `distinct_id` is a hash of the order id and it creates no person profile, so it is not joined to the
visitor's browser events: count sales with `ticket_paid`, and use the `checkout_*` funnel for behavior.

- **On/off:** the Worker var `POSTHOG_KEY`, the same public project key as `PUBLIC_POSTHOG_KEY`.
  `deploy-cloudflare.yml` passes it with `wrangler deploy --var`; staging and PR previews leave it out and
  send nothing. A manual `npm run deploy:cf` drops it unless you add `--var POSTHOG_KEY:<key>`.
- **Exactly once:** migration `0006_paid_analytics.sql` adds `paid_tracked_at`. An order is claimed there
  before the request and released if PostHog fails, so the cron retries it (up to 50 orders per run).
- **Backfill:** the first cron run after turning it on sends every earlier paid order, timestamped with
  its `paid_at`.

D1 stays the source of truth for sales.

## Validation

`npm test` includes real SQLite migrations and queries, with a simulated HTTP provider. It covers prices,
authorization, retries after a lost response, concurrency, pending status, reconciliation, HMAC verification,
rotation, duplicate and grouped deliveries, atomic rollback, early webhooks, simulation isolation, and quotas.
`npm run build` checks Astro/TypeScript and the static build. `npx wrangler deploy --dry-run` checks the Worker bundle.

For a live acceptance test, verify a sandbox code, its payment URL, a signed delivery recorded as HTTP 200,
the D1 order status `paid`, and the visible confirmation. A browser click or HTTP 200 from creation is not
proof that money was received.
