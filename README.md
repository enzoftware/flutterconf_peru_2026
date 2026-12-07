# FlutterConf Perú 2026

Landing page and design system for **FlutterConf Perú 2026**: a full day of Flutter and Dart on **Saturday 19 December 2026, 9:00–15:00, at Bloom Tower, Magdalena del Mar (Lima)**.

- **Site:** https://enzoftware.github.io/flutterconf_peru_2026/ (GitHub Pages, deployed from `main`)
- **Design system:** [`brand/`](brand/README.md). The brand book, the FlutterChicha font, Dash, tokens and social templates all live there. Browse it and download the kit at https://enzoftware.github.io/flutterconf_peru_2026/brand/.
- **Design decisions:** [`DESIGN.md`](DESIGN.md) · **Guide for agents and contributors:** [`AGENTS.md`](AGENTS.md)

## Getting started

```bash
nvm use            # Node 24 (minimum 22.23)
npm ci
npm run dev        # http://localhost:4321/flutterconf_peru_2026/
npm run build      # types + static build in dist/
```

## Editing content (organizing teams)

All content is JSON in `src/content/` (plus `src/data/event.json`). Edit the file, open a PR, and the preview builds by itself. If a field is missing or has the wrong type, the build fails and tells you which one.

| Team | Files |
| --- | --- |
| Logística y Sponsors | `tickets.json`, `sponsorTiers.json`, `faq.json`, `src/data/event.json` (venue, links) |
| Speakers | `speakers.json`, `agenda.json`, `topics.json` |
| Comunicaciones | `social.json`, `posts.json`, `stats.json` |
| Landing | everything else |

Speaker photos and sponsor logos go in `public/` (for example `public/speakers/ana.jpg`). Reference them without a leading slash: `"photo": "speakers/ana.jpg"`.

## Payments with 360Pay

The launch landing includes a single entry at S/30 per person, with no ticket-type selector.
The Cloudflare Worker creates payment coupons, stores immutable orders in D1, verifies signed payment
notifications and reconciles payment status. See [360Pay setup](integrations/360pay/README.md) for the
required database, Business credentials, Workspace, payment prefix and webhook configuration.
The checkout stays unavailable until those are configured. GitHub Pages only serves the static site.

## Deployment

Every push to `main` builds and publishes to GitHub Pages (`.github/workflows/deploy.yml`). PRs run the type check, the build and Lighthouse (`.github/workflows/ci.yml`). To move to another host or a custom domain, set `SITE_URL` and `BASE_PATH` (for example `BASE_PATH=/`) in the build environment.

**flutterperu.com** is a Cloudflare Worker that serves `dist/` as static assets (`wrangler.jsonc`, response headers in `public/_headers`). Every published GitHub release deploys it (`.github/workflows/deploy-cloudflare.yml`, which needs the `CLOUDFLARE_API_TOKEN` secret and the `CLOUDFLARE_ACCOUNT_ID` variable); it can also run by hand from the Actions tab. To deploy from your machine: `npx wrangler login` once, then `npm run deploy:cf`. `npm run build:cf && npm run preview:cf` serves the same build locally at `http://localhost:8787/`.

**Staging and PR previews** also run on Cloudflare. Every push to `main` deploys `staging.flutterperu.com` (`.github/workflows/deploy-staging.yml`), and every PR from this repository gets a preview URL in a PR comment (`.github/workflows/preview.yml`). Both use the 360Pay sandbox and the staging database, and search engines are told not to index them. Environments and secrets: `integrations/360pay/README.md`.
