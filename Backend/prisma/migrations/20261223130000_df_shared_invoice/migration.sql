-- One uploaded invoice can cover several challans, so they share its invoice ID.
DROP INDEX "df_challans_invoiceTraceNumber_key";
CREATE INDEX "df_challans_invoiceTraceNumber_idx" ON "df_challans"("invoiceTraceNumber");
