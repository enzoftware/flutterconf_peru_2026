/**
 * Open pixel of the email campaigns sent with scripts/campaign.mjs: GET /api/email/open?c=<campaign>&r=<recipient>.
 *
 * Always answers a 1×1 transparent GIF, and sends a server-side PostHog `email_opened` event when POSTHOG_KEY is set
 * (so staging and PR previews send nothing). `r` is a hash of the recipient's email made by the script, never the
 * email itself, and the event creates no person profile.
 *
 * Opens are a trend, not a fact per person: Apple Mail Privacy Protection loads every image on delivery, and clients
 * that block images never load the pixel. Clicks (the `r` parameter on the email's links) are the reliable signal.
 */
const CAPTURE = 'https://us.i.posthog.com/capture/';
const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (c) => c.charCodeAt(0));
const CAMPAIGN = /^[a-z0-9-]{1,40}$/;
const RECIPIENT = /^[a-f0-9]{16}$/;

export function openedEvent(campaign, recipient, userAgent) {
  return {
    event: 'email_opened',
    distinct_id: `email_${recipient}`,
    properties: {
      campaign, recipient,
      // Image proxies fetch the pixel for the reader: Gmail's says so in its user agent.
      proxy: /GoogleImageProxy/.test(userAgent ?? '') ? 'gmail' : undefined,
      $process_person_profile: false, $lib: 'flutterconf-worker',
    },
  };
}

export async function campaignOpen(request, env, ctx) {
  const url = new URL(request.url);
  const campaign = url.searchParams.get('c') ?? '', recipient = url.searchParams.get('r') ?? '';
  if (env.POSTHOG_KEY && CAMPAIGN.test(campaign) && RECIPIENT.test(recipient)) {
    const event = openedEvent(campaign, recipient, request.headers.get('User-Agent'));
    ctx.waitUntil(fetch(CAPTURE, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ api_key: env.POSTHOG_KEY, ...event }),
    }).then((res) => { if (!res.ok) throw new Error(`PostHog ${res.status}`); })
      .catch((error) => console.error('email_opened capture failed', error?.message ?? 'Error')));
  }
  return new Response(GIF, {
    headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, max-age=0', 'X-Robots-Tag': 'noindex' },
  });
}
