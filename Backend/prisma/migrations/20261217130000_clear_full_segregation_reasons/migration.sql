-- A reason describes units the vendor could not supply. Full acceptances have none.
UPDATE "segregation_requests"
SET reason = NULL
WHERE "acceptedQty" >= "requestedQty"
  AND reason IS NOT NULL;
