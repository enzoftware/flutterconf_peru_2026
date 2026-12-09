/**
 * Server-side PostHog event for every paid order: `ticket_paid`, sent once per order whichever path saw the
 * payment first (the 360Pay webhook, the buyer's status check or the cron). Granted entries (raffle, organizer) are
 * not sales and are never sent. The browser's `checkout_paid`
 * misses buyers who pay in their bank app and never come back to the page; this one does not.
 *
 * Off unless POSTHOG_KEY (the public project key, the same as PUBLIC_POSTHOG_KEY) is set, so staging and
 * PR previews send nothing. No name, email, payment code, ticket code or recovery token is sent: the
 * distinct_id is a hash of the order id, and the event creates no person profile.
 *
 * Exactly once: the order is claimed in D1 (`paid_tracked_at`) before the request and released if PostHog
 * fails, so the cron retries it. Paid orders from before this existed are sent by the cron as a backfill,
 * with their original paid_at as the event time.
 */
const CAPTURE = 'https://us.i.posthog.com/batch/';
// Orders per cron run; the request is one subrequest whatever the count.
const PER_RUN = 50;
const encoder = new TextEncoder();
const query = (db, sql, ...args) => db.prepare(sql).bind(...args);
const sha256 = async (value) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))),
  (x) => x.toString(16).padStart(2, '0')).join('');

export const analyticsConfigured = (env) => Boolean(env.POSTHOG_KEY && env.PAYMENTS_DB);

async function paidEvent(order, source, sandbox) {
  const h = await sha256(order.id);
  return {
    event: 'ticket_paid',
    // Same uuid for the same order, so PostHog drops a copy if one ever slips through.
    uuid: `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`,
    distinct_id: `order_${h.slice(32, 48)}`,
    timestamp: order.paid_at ?? new Date().toISOString(),
    properties: {
      source, ticket: order.ticket_id, amount: order.amount_minor / 100, currency: 'PEN',
      role: order.customer_role ?? undefined, sandbox,
      $process_person_profile: false, $lib: 'flutterconf-worker',
    },
  };
}

/** Sends `ticket_paid` for the given paid orders that haven't been sent yet. Never throws. */
export async function trackPaid(env, ids, source) {
  if (!analyticsConfigured(env) || !ids.length) return;
  const db = env.PAYMENTS_DB;
  let claimed = [];
  try {
    const result = await query(db, `UPDATE payment_orders SET paid_tracked_at = ?
      WHERE id IN (SELECT value FROM json_each(?)) AND status = 'paid' AND origin = 'purchase' AND paid_tracked_at IS NULL
      RETURNING id, ticket_id, amount_minor, customer_role, paid_at`, Date.now(), JSON.stringify(ids)).all();
    claimed = result.results;
    if (!claimed.length) return;
    const sandbox = env.STUDIO_API_BASE_URL?.includes('sandbox') ?? false;
    const response = await fetch(CAPTURE, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ api_key: env.POSTHOG_KEY, batch: await Promise.all(claimed.map((o) => paidEvent(o, source, sandbox))) }),
    });
    if (!response.ok) throw new Error(`PostHog ${response.status}`);
  } catch (error) {
    console.error('ticket_paid capture failed', error?.message ?? 'Error');
    if (!claimed.length) return;
    // Release the claim: the next cron run sends these orders again.
    await query(db, 'UPDATE payment_orders SET paid_tracked_at = NULL WHERE id IN (SELECT value FROM json_each(?))',
      JSON.stringify(claimed.map((o) => o.id))).run().catch(() => {});
  }
}

/** Cron: paid orders whose event is still missing (a failed request, or paid before this existed). */
export async function trackPending(env) {
  if (!analyticsConfigured(env)) return;
  const due = await query(env.PAYMENTS_DB, `SELECT id FROM payment_orders WHERE status = 'paid' AND origin = 'purchase' AND paid_tracked_at IS NULL
    ORDER BY paid_at LIMIT ?`, PER_RUN).all();
  await trackPaid(env, due.results.map((o) => o.id), 'cron');
}
