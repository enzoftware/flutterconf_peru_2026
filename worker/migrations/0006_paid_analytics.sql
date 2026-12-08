-- When the order's server-side `ticket_paid` event was handed to PostHog (worker/analytics.js). NULL: not sent yet.
ALTER TABLE payment_orders ADD COLUMN paid_tracked_at INTEGER;
