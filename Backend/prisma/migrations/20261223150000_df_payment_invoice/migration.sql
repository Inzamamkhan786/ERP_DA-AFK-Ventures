ALTER TABLE "df_payments" ADD COLUMN "invoiceTraceNumber" TEXT;
CREATE INDEX "df_payments_invoiceTraceNumber_idx" ON "df_payments"("invoiceTraceNumber");
