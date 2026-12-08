-- Payment-code email delivery: NULL until the first attempt, then sending → sent, or failed (retried while the seat is held).
ALTER TABLE payment_orders ADD COLUMN coupon_email_status TEXT CHECK (coupon_email_status IN ('sending', 'sent', 'failed'));
ALTER TABLE payment_orders ADD COLUMN coupon_email_attempted_at INTEGER;
