-- The entry code checked at the door. It is issued once an order is paid and never changes.
ALTER TABLE payment_orders ADD COLUMN ticket_code TEXT;
CREATE UNIQUE INDEX payment_orders_ticket_code ON payment_orders (ticket_code);
-- Ticket email delivery: NULL until the first attempt, then sending → sent, or failed (retried later).
ALTER TABLE payment_orders ADD COLUMN email_status TEXT CHECK (email_status IN ('sending', 'sent', 'failed'));
ALTER TABLE payment_orders ADD COLUMN email_attempted_at INTEGER;
ALTER TABLE payment_orders ADD COLUMN email_message_id TEXT;
