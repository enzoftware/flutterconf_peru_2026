-- Reserve customer codes before provider calls, including interrupted orders and historical long codes.
CREATE UNIQUE INDEX payment_orders_request_code
  ON payment_orders (json_extract(provider_request, '$.payment_coupon_code'));
