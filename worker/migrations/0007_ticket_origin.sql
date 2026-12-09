-- How the entry was obtained: bought through 360Pay, won in a raffle, or given to an organizer (nothing charged).
-- Existing orders are all purchases. amount_minor keeps the ticket's face value; count revenue with origin = 'purchase'.
ALTER TABLE payment_orders ADD COLUMN origin TEXT NOT NULL DEFAULT 'purchase' CHECK (origin IN ('purchase', 'raffle', 'organizer'));
-- Raffle: who ran it, e.g. the community that hosted it (required). Organizer: their role or team (optional).
-- NULL for purchases.
ALTER TABLE payment_orders ADD COLUMN origin_detail TEXT;
