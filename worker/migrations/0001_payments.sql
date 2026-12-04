-- Amounts are immutable order snapshots in céntimos, never values supplied by the browser.
CREATE TABLE payment_orders (
  id TEXT PRIMARY KEY,
  external_ref TEXT NOT NULL UNIQUE,
  ticket_id TEXT NOT NULL,
  ticket_name TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  consent_at TEXT NOT NULL,
  provider_request TEXT NOT NULL,
  coupon_id TEXT UNIQUE,
  payment_coupon_code TEXT,
  payment_reference TEXT,
  payment_url TEXT,
  bank_deeplinks TEXT,
  status TEXT NOT NULL DEFAULT 'creating'
    CHECK (status IN ('creating', 'active', 'pending_confirmation', 'paid', 'voided')),
  paid_at TEXT,
  checked_at INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE payment_webhook_events (
  event_id TEXT PRIMARY KEY,
  body_hash TEXT NOT NULL,
  received_at TEXT NOT NULL
);

-- Only hashes of IP addresses are kept, for short-lived issuance quotas.
CREATE TABLE payment_rate_limits (
  bucket TEXT PRIMARY KEY,
  minute INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
