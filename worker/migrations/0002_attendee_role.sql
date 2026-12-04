-- Preserve existing order snapshots; older orders did not collect an attendee role.
ALTER TABLE payment_orders ADD COLUMN customer_role TEXT
  CHECK (customer_role IN ('estudiante', 'dev-flutter', 'dev-otro', 'diseno-producto', 'lider-empresa', 'otro'));
