-- Identity document (DNI, carné de extranjería or passport) the venue needs on its guest list.
-- Normalized to uppercase letters and digits. NULL for orders placed before the checkout asked for it.
ALTER TABLE payment_orders ADD COLUMN customer_document TEXT;
