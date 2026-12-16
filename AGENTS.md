# AGENTS.md

Guide for AI coding agents (Claude Code, Codex, Cursor, …) working on this repository. Read this first, then `DESIGN.md` for the visual and motion rules.

## What this is

- **FlutterConf Perú 2026** landing page: one day of Flutter and Dart. Saturday 19 December 2026, 9:00–15:00, at Bloom Tower (Flora Tristán 310, 16th floor), Magdalena del Mar, Lima.
- **Launch mode:** `/` includes the date, venue and confirmed speakers (without talks yet), the 360Pay checkout (`#entradas`, with `#registro` kept as an anchor alias), and social links. **Sales closed on 16 Dec 2026:** `index.astro` renders `TicketsClosed.astro` in place of `Checkout.astro` (same anchors), the CTAs point to `#agenda`, and production runs with `PAYMENTS_ENABLED=false`, so no new orders while pending and paid ones keep working. To reopen, swap the component back, restore the CTAs and set the variable to `"true"`. The checkout replaces the former "Avísame primero" newsletter section and keeps its two-column layout with Dash above the form. It sells one entry at the confirmed single price of S/30 per person from `src/content/tickets.json`, with no ticket-type selector. It requires the Cloudflare Worker, D1 and Business credentials; GitHub Pages serves static content only. `/` is the only page of the landing: nothing links to another path. The full landing (speakers, agenda, FAQ) is parked in `src/pages/_full-landing/`, which Astro never routes because of the `_` prefix. When that content is real, move it back to `src/pages/index.astro` and drop the `noindex` prop.
- **The Chicha Dash design system** in `brand/`: tokens, the FlutterChicha font, Dash and ornament SVGs, component guidelines and social media templates. It is also published as a page at `/brand/`, with live fonts, components and downloads.
- Site copy is in **Spanish (Peru)** and uses "tú". Code, comments and these docs are in English.

## Stack

- [Astro](https://astro.build) 7, static output, TypeScript strict. No UI framework and no client islands.
- Plain CSS. Brand tokens come from `brand/tokens/tokens.css`, and the page styles are in `src/styles/landing.css`.
- All motion is one vanilla TypeScript scroll engine (`src/scripts/engine.ts`, about 3 KB gzipped).
- Content lives in **content collections** (`src/content/*.json`), and Zod validates it at build time.
- Deploy is GitHub Pages through GitHub Actions (`.github/workflows/deploy.yml`) on every push to `main`. It installs the licensed Monchila WOFF2s from the `MONCHILA_WOFF2` and `MONCHILA_SILUETA_WOFF2` secrets (see `brand/fonts/monchila/README.md`). PRs run `ci.yml` (type check, build, Lighthouse) without the font.
- Cloudflare has three environments: production `flutterperu.com` (every published release), staging `staging.flutterperu.com` (every push to `main`, 360Pay sandbox) and a preview per PR (`preview.yml` comments its `pr-<n>-…workers.dev` link). See `integrations/360pay/README.md` → Environments.

## Commands

| Command | What it does |
| --- | --- |
| `npm ci` | Install (Node ≥ 22.23; `.nvmrc` pins 24) |
| `npm run dev` | Regenerate tokens, start the dev server at `http://localhost:4321/flutterconf_peru_2026/` |
| `npm run build` | Tokens → `astro check` (types) → static build in `dist/` |
| `npm run preview` | Serve `dist/` |
| `npm run build:cf` | Build for flutterperu.com (`SITE_URL=https://flutterperu.com`, `BASE_PATH=/`) |
| `npm run preview:cf` | Serve `dist/` with the Cloudflare Worker runtime at `http://localhost:8787/` (run `build:cf` first) |
| `npm run deploy:cf` | `build:cf`, then `wrangler deploy` to the `flutterconf-peru-2026` Worker (needs `npx wrangler login`). CI does this on every published GitHub release (`deploy-cloudflare.yml`) |
| `npm run build:staging` | Build for staging.flutterperu.com and PR previews: root base path, no PostHog, `noindex` header (`scripts/noindex.mjs`) |
| `npm run deploy:staging` | `build:staging`, then deploy `env.staging` (`flutterconf-peru-2026-staging`, 360Pay sandbox). CI does this on every push to `main` (`deploy-staging.yml`) |
| `npm run tokens` | Regenerate `brand/tokens/tokens.css` from `brand/tokens/tokens.json` |
| `npm test` | Sign-up validation, `Code.gs` and 360Pay tests (Node test runner + built-in SQLite) |
| `npm run campaign -- <campaign> --list sheet.csv` | Email campaign from entradas@flutterperu.com via Cloudflare Email Sending, one email per person (`scripts/campaign.mjs`, templates in `scripts/campaigns/`). Dry run by default (writes a preview to `exports/campaign/`); `--send` sends, `--test you@x.com` sends one "[PRUEBA]" copy. Only rows that accepted emails; resumes from its `sent.csv` log. Needs `npx wrangler login`. `--via gmail` sends from your own Gmail instead (`GMAIL_USER`, `GMAIL_APP_PASSWORD` app password and optional `GMAIL_FROM_NAME` in `.env`; 400 per run, 8 s apart) |
| `npm run grant -- <raffle\|organizer> --name "…" --email x@y.com --dni … [--by "…"]` | Free entry without 360Pay: a `paid` order with `origin` `raffle` (`--by` = who ran the raffle, required) or `organizer` (`--by` = optional role/team) in D1; the cron emails the ticket. Organizers take no seat on sale. Dry run by default, `--send` saves it, `--env staging` for staging. See `integrations/360pay/README.md` → Tickets and email |
| `npm run check:keys` | Check the `.env` keys against PostHog and the Apps Script endpoint (prints no secrets, writes no rows) |
| `npm run evidence -- --at "top,#registro"` | Screenshot sections of a running preview at desktop and 390 px into `exports/evidence/`, for PR evidence (scrolls so the engine reveals them) |
| `npm run social` | Regenerate the link-preview PNGs (`public/social/`), the email heroes (`public/email/`) and the Dash icons from `src/data/event.json`. The title uses the neon Monchila lettering, so install Monchila first (`brand/fonts/monchila/README.md`); without it the title falls back to FlutterChicha. Needs Chrome and internet for Bungee |

**Keys:** copy `.env.example` to `.env`. `PUBLIC_POSTHOG_KEY`, `PUBLIC_POSTHOG_HOST` and `PUBLIC_REGISTER_ENDPOINT` are optional and typed in `astro.config.mjs` (`env.schema`, read through `astro:env/client`). The deploy reads them from repository secrets. Cookies need consent: `src/components/CookieBanner.astro` (Aceptar = PostHog with cookies, Rechazar or no answer = cookieless, nothing stored on the device). Visits without Aceptar only count if **Enable cookieless tracking** is on in PostHog (Settings → Project → Web analytics). On flutterperu.com, `build:cf` points `PUBLIC_POSTHOG_HOST` at `/ingest`, a reverse proxy to PostHog US in `worker/index.js`, so ad blockers don't drop visits. Never commit `.env`, and never put private keys (PostHog `phx_…`, Google service accounts) in a `PUBLIC_` variable, because they ship in the page.

**360Pay:** keep `STUDIO_API_KEY`, `STUDIO_WORKSPACE_ID`, `STUDIO_PAYMENT_PREFIX`, `STUDIO_WEBHOOK_SECRET` and `TURNSTILE_SECRET_KEY` only in `.dev.vars` / Cloudflare Worker secrets. Never use `PUBLIC_` variables for them. Apply D1 migrations before running the checkout. Setup: `integrations/360pay/README.md`. Preserve order price/request snapshots, idempotent `external_ref` replays and native array webhook signatures; `pending_confirmation` is not paid. New orders pass Turnstile, quotas, a per-email limit and the seat cap (`event.capacity`); see Abuse protection in that README. New orders get their payment code by email, and paid orders an entry code + QR on the page and by email (Cloudflare Email Sending, `worker/tickets.js` + `worker/emails.js`, cron retries); see Tickets and email.

Before you finish a change, run `npm run build`. It must end with `0 errors`.

**Evidence:** every PR that changes something visible or usable carries screenshots of the agent's own test run, uploaded with `gh image` (never committed). Follow `.claude/skills/pr-evidence/SKILL.md`: capture with `npm run evidence`, check each image, upload, and add an `## Evidence` section to the PR body.

## Map

```
integrations/google-sheets/ Apps Script that stores sign-ups in a Google Sheet (setup in its README)
brand/                      Design system (source of truth for anything visual)
  tokens/tokens.json        Colors, type, spacing, radius, shadows (edit this)
  tokens/tokens.css         GENERATED from tokens.json (never edit by hand)
  fonts/flutterchicha/      FlutterChicha, 5 stackable layers (TTF + WOFF2)
  fonts/archive/            Rejected explorations (ChichaV2), kept for history
  fonts/monchila/           Monchila, the neon title font of the landing and decks (licensed, git-ignored; README only)
  assets/{dash,formas,ornamentos}/   SVG exports (Dash with and without the Peruvian flag)
  components/*.md           Usage rules per component (Chicha, Boton, CartaPonente, …)
  css/components.css        Standalone component classes for marketing pages and templates
  templates/*.html          Post 1080², Story 1080×1920, Slide 1920×1080
  tools/flutterchicha/      Font generator (Python, see brand/README.md)
  tools/tokens/             tokens.json → tokens.css
  brand-book.md             Brand book (Spanish)
scripts/                    Node tools: social-images (link previews), evidence (PR screenshots), deck-pdf, check-keys, campaign (email campaigns, templates in scripts/campaigns/)
worker/index.js             Cloudflare Worker: /ingest PostHog proxy and /api/payments/* routes
worker/payments.js          360Pay issuance, authenticated status, signed webhooks and D1 persistence
worker/tickets.js           Entry codes, QR PNG, payment-code and ticket email delivery (send_email binding) and the cron that retries them
worker/analytics.js         Server-side PostHog `ticket_paid`, once per paid order (webhook, status check or cron)
worker/grants.js            Granted entries (raffle winners, organizers): free paid orders with an origin (scripts/grant-ticket.mjs)
worker/campaign.js          Open pixel of the email campaigns (/api/email/open → PostHog `email_opened`, no address sent)
worker/emails.js            Email templates ("Afiche nocturno"): payment code and ticket, HTML tables + plain text
public/email/               Neon title + Dash PNGs for the emails (generated by `npm run social`); speakers/ and juan-leon.jpg are 160 px square photos for the pre-registration campaign email (cropped by hand)
worker/migrations/          D1 schema; apply locally/remotely before using payments
integrations/360pay/        Business configuration and deployment instructions
.claude/skills/pr-evidence/ How agents capture and upload PR evidence with gh image
src/
  content/*.json            Editable content: speakers, agenda, tickets, sponsors, FAQ…
  content/decks/*.json      Sponsor decks, one file per sponsor (slug = file name)
  content.config.ts         Collection schemas (Zod)
  data/event.json           Event facts: date, hours, venue, links
  components/*.astro        One component per landing section + Neon, Chicha, Dash, Floater, Ribbon, KitLayers
  components/brand/         Pieces of the brand page
  pages/index.astro         The launch landing (date, venue, confirmed speakers, checkout, social)
  pages/_full-landing/      The full landing, parked and not routed until speakers/agenda/tickets are real
  components/launch/        Launch landing sections (hero + countdown, venue fan, confirmed speakers, save the date, checkout, follow)
  content/venue.json        Venue photo cards (photos in src/content/venue/; placeholders until then)
  lib/registration.ts       Sign-up validation shared by the form and mirrored in integrations/google-sheets/Code.gs
  scripts/analytics.ts      PostHog loader (no npm dependency, loads when idle), cookie consent and track() for custom events
  components/CookieBanner.astro  Cookie consent banner (Aceptar / Rechazar); the footer "Cookies" link reopens it
  styles/launch.css         Launch landing styles on top of landing.css
  pages/brand/index.astro   Brand page: renders brand/ live (tokens, FlutterChicha, components, SVGs, templates)
  pages/decks/[slug].astro  Sponsor deck viewer: review list, present mode (P), PDF export
  components/deck/          Deck slide layouts (DeckSlide picks one by `type`), Frame, Title
  layouts/Deck.astro        Deck layout (noindex, no scroll engine, loads Monchila if installed)
  pages/brand/files/     Serves brand/ files at build time (no copies in public/)
  pages/brand/downloads/    ZIP downloads built from brand/ at build time (src/lib/zip.ts)
  data/brand-demos.ts       HTML examples of the .fcp-* components shown on the brand page
  data/site.ts              Repo URL, GitHub link helper, base-path-aware url()
  lib/brand.ts              Which brand/ files are published, guide intros, sizes
  lib/art.ts                Dash SVG (with flag), Dash icon, M3 shapes, ornaments (build time)
  lib/palette.ts            Accent rotation, speaker fan geometry, Forma viva clip polygon
  scripts/engine.ts         Scroll engine (reveals, parallax, pins, counters, Forma viva, Dash peeking)
  styles/landing.css        Page styles (ported from the approved prototype)
  styles/deck.css           Sponsor deck styles (style A, "Afiche nocturno")
  scripts/deck.ts           Deck viewer: present mode, keyboard, print
  lib/deck.ts               Deck types, accent map, glyph check
  lib/monchila.ts           Monchila loader (deck TTF, web WOFF2), @font-face, glyph coverage
```

## Conventions

- **Content changes go in `src/content/*.json` or `src/data/event.json`**, not in components. Entries are ordered by `id` (`"01"`, `"02"`, …), and the schema in `src/content.config.ts` lists every field.
- **Visual values come from brand tokens.** Add a color or size to `brand/tokens/tokens.json` first, then run `npm run tokens`. Never introduce colors outside the Flutter brand palette plus its listed tints.
- **Headings on the landing** use `<Neon text={'Line one\nline two'} />` (Monchila neon, the deck lettering; it falls back to FlutterChicha without the local font). The brand page and the parked full landing use `<Chicha text={…} />`. Never hand-write the layer spans. A page that uses `<Neon>` passes `lettering="neon"` to `Base` so Monchila is preloaded instead of FlutterChicha.
- **Dash** is always `<Dash />` (or `dash()` from `src/lib/art.ts`) and is never redrawn or recolored. `flag` defaults to `true`. Pass `flag={false}` where many Dashes repeat, such as speaker photos and posts.
- **Motion:** add `data-r="up|pop|left|right|drop|zoom|spin"` for reveal-on-scroll and `data-p` for parallax (`--p`). Animate only `transform`, `opacity`, `clip-path` and custom properties, and keep a single scroll listener (the engine). Everything must still read with `prefers-reduced-motion: reduce`, which the engine and CSS already handle.
- **No new runtime dependencies** without a reason recorded in the PR. The JS budget is under 30 KB gzipped for the whole page.
- **Accessibility:**
  - Decorative SVGs get `aria-hidden="true"`.
  - Chicha text keeps its `.vh` copy for screen readers.
  - Interactive elements keep a visible focus state (green `#1CDAC5` ring).
  - Contrast targets WCAG AA.
- **Base path:** links to files under `public/` must use `import.meta.env.BASE_URL`, because the site is served from `/flutterconf_peru_2026/` on GitHub Pages. In-page anchors (`#agenda`) need nothing.
- **Fonts:** FlutterChicha is generated, never edited in a font editor. Change `brand/tools/flutterchicha/build.py`, rebuild, and commit the TTF and WOFF2 outputs together.
- **Brand page:** `/brand/` reads `brand/` at build time, so a change in `brand/` shows up there on the next build with no extra step. To publish a new folder or file type, add it to `PUBLISHED` in `src/lib/brand.ts`. A new component in `brand/css/components.css` also needs a demo in `src/data/brand-demos.ts`.
- **Commits:** small and descriptive (`feat:`, `fix:`, `docs:`, `chore:`, `brand:`). Open a PR to `main`; never push directly to `main`.
- **PR evidence:** if you tested it, show it. Screenshots (before/after for visual changes, desktop and 390 px) go in the PR's `## Evidence` section through `gh image`, following `.claude/skills/pr-evidence/SKILL.md`. Never upload secrets, real sign-up data, Monchila files or unpublished sponsor decks.

## Brand guardrails (from flutter.dev/brand)

- Palette:
  - Flutter Navy `#042B59`, Blue `#0553B1`, Sky `#027DFD`.
  - Accents Red `#F25D50`, Yellow `#FFF275`, Purple `#6200EE`, Green `#1CDAC5`.
  - The only derived tones are the ones already listed in `tokens.json`.
- Never make the Flutter logo the most prominent element, and never attach it to the event name. The event mark is the Dash icon plus "FlutterConf Perú".
- Turn ligatures off wherever "Flutter" is set (already global).
- Dash is the Flutter/Dart mascot. Don't distort, recolor or dress him, and don't use the flag alone as a logo.

## Sponsor decks

Each sponsor gets its own deck at `/decks/<slug>/`, built from `src/content/decks/<slug>.json`.

- **New sponsor:** copy an existing JSON file, rename it (the file name is the URL slug), and edit `sponsor`, `title` and the slides. The schema in `src/content.config.ts` (`deckSlide`) lists every field per slide `type`: `cover`, `stats`, `agenda`, `spotlight`, `benefits`, `closing`. Reorder, remove or repeat slides freely.
- **Privacy:** `publish` defaults to `false`, which keeps the deck out of the production build (`npm run dev` always shows it). Set it to `true` only if the deck may be public on GitHub Pages.
- **Present:** open the deck in `npm run dev` and press `P` (arrows to move, Esc to leave).
- **Export to PDF:** with `npm run dev` running, `npm run deck:pdf -- <slug>` (add `--base http://localhost:<port>/flutterconf_peru_2026` if dev is not on 4321) prints `exports/<slug>.pdf` with the local Chrome: one 1920×1080 page per slide. It fails if Monchila or an image did not load. `exports/` is git-ignored.
- **Style:** option A, "Afiche nocturno", from the deck style exploration. Sizes inside a slide use `--u` (1/1920 of the slide width), so slides scale to any screen and print at 1920×1080.
- **Lettering:** `lettering: "neon"` (default) stacks a gradient fill, an ink outline and an orange ring (`src/components/deck/Lettering.astro`); `"classic"` is flat yellow with a hard red shadow.
- **Titles use Monchila**, a licensed font that is never committed. Follow `brand/fonts/monchila/README.md` to install it; the fix script composes á é í ó ú ñ ü. The deck page and the build log list any title with a character the installed file can't draw.
- **New layout:** add a branch to the `deckSlide` union, a label in `SLIDE_LABEL` (`src/lib/deck.ts`), the markup in `src/components/deck/DeckSlide.astro` and its styles in `src/styles/deck.css`.

## Not done yet (good next tasks)

- Talks for the confirmed speakers (`talk` in `src/content/speakers.json`), more speakers, sponsor logos, ticket and CFP links.
- Subset the FlutterChicha WOFF2s to the glyphs used, and self-host Bungee and Rubik.
