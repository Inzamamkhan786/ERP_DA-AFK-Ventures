-- Pending requests created by the old stock-capped rule should ask for the full
-- uncovered quantity. Keep completed replies and confirmed orders unchanged.
BEGIN;

UPDATE "segregation_requests" AS request
SET "requestedQty" = line.qty - COALESCE((
  SELECT SUM(other.qty)
  FROM "purchase_order_allocations" AS other
  WHERE other."lineId" = request."lineId"
    AND other."vendorId" <> request."vendorId"
), 0)
FROM "purchase_order_lines" AS line
JOIN "purchase_orders" AS sales_order ON sales_order.id = line."poId"
WHERE request."lineId" = line.id
  AND request.status = 'PENDING'
  AND sales_order.status = 'UNCONFIRMED'
  AND EXISTS (
    SELECT 1
    FROM "purchase_order_allocations" AS allocation
    WHERE allocation."lineId" = request."lineId"
      AND allocation."vendorId" = request."vendorId"
  );

-- The existing allocation is still provisional until the vendor replies.
UPDATE "purchase_order_allocations" AS allocation
SET qty = request."requestedQty"
FROM "segregation_requests" AS request
JOIN "purchase_orders" AS sales_order ON sales_order.id = request."salesOrderId"
WHERE allocation."lineId" = request."lineId"
  AND allocation."vendorId" = request."vendorId"
  AND request.status = 'PENDING'
  AND sales_order.status = 'UNCONFIRMED';

COMMIT;
