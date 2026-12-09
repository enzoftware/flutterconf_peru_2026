-- How the entry was obtained: bought through 360Pay, or won in a raffle (granted by the organizers, nothing charged).
-- Existing orders are all purchases. amount_minor keeps the ticket's face value; count revenue with origin = 'purchase'.
ALTER TABLE payment_orders ADD COLUMN origin TEXT NOT NULL DEFAULT 'purchase' CHECK (origin IN ('purchase', 'raffle'));
-- For a raffle entry: who ran the raffle, e.g. the community that hosted it. NULL for purchases.
ALTER TABLE payment_orders ADD COLUMN raffled_by TEXT;
