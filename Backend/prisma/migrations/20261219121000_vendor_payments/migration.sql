-- Vendor payables: one payment row per UTR entry against a GRN.
CREATE TABLE "vendor_payments" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "vendorPoId" TEXT NOT NULL,
    "grnId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "utr" TEXT NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_payments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "vendor_payments_seq_key" ON "vendor_payments"("seq");
CREATE INDEX "vendor_payments_vendorPoId_idx" ON "vendor_payments"("vendorPoId");
CREATE INDEX "vendor_payments_grnId_idx" ON "vendor_payments"("grnId");
CREATE INDEX "vendor_payments_utr_idx" ON "vendor_payments"("utr");

ALTER TABLE "vendor_payments" ADD CONSTRAINT "vendor_payments_vendorPoId_fkey" FOREIGN KEY ("vendorPoId") REFERENCES "vendor_pos"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vendor_payments" ADD CONSTRAINT "vendor_payments_grnId_fkey" FOREIGN KEY ("grnId") REFERENCES "grns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
