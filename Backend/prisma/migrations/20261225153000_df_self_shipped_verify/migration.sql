-- Amazon verification for Self-Shipped challans, and one stored record per uploaded invoice.
ALTER TABLE "df_manifest_lines" ADD COLUMN "verifiedQty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "df_manifest_lines" ADD COLUMN "invoicedQty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "df_manifest_lines" ADD COLUMN "verifyRemark" TEXT;
ALTER TABLE "df_manifest_lines" ADD COLUMN "verifiedAt" TIMESTAMP(3);

CREATE TABLE "df_amazon_uploads" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sheetName" TEXT NOT NULL,
    "imported" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "df_amazon_uploads_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "df_amazon_lines" (
    "id" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "orderId" TEXT NOT NULL,
    "trackingId" TEXT,
    "sku" TEXT,
    "asin" TEXT,
    "qty" INTEGER NOT NULL,
    "sourceKey" TEXT NOT NULL,

    CONSTRAINT "df_amazon_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "df_amazon_lines_sourceKey_key" ON "df_amazon_lines"("sourceKey");
CREATE INDEX "df_amazon_lines_orderId_idx" ON "df_amazon_lines"("orderId");
CREATE INDEX "df_amazon_lines_uploadId_idx" ON "df_amazon_lines"("uploadId");

ALTER TABLE "df_amazon_lines" ADD CONSTRAINT "df_amazon_lines_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "df_amazon_uploads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "df_uploaded_invoices" (
    "id" TEXT NOT NULL,
    "traceNumber" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "units" INTEGER NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "df_uploaded_invoices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "df_uploaded_invoices_traceNumber_key" ON "df_uploaded_invoices"("traceNumber");
CREATE INDEX "df_uploaded_invoices_vendorId_uploadedAt_idx" ON "df_uploaded_invoices"("vendorId", "uploadedAt");

ALTER TABLE "df_uploaded_invoices" ADD CONSTRAINT "df_uploaded_invoices_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "df_uploaded_invoice_challans" (
    "invoiceId" TEXT NOT NULL,
    "challanId" TEXT NOT NULL,

    CONSTRAINT "df_uploaded_invoice_challans_pkey" PRIMARY KEY ("invoiceId","challanId")
);

CREATE INDEX "df_uploaded_invoice_challans_challanId_idx" ON "df_uploaded_invoice_challans"("challanId");

ALTER TABLE "df_uploaded_invoice_challans" ADD CONSTRAINT "df_uploaded_invoice_challans_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "df_uploaded_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "df_uploaded_invoice_challans" ADD CONSTRAINT "df_uploaded_invoice_challans_challanId_fkey" FOREIGN KEY ("challanId") REFERENCES "df_challans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Challans that were already invoiced stay invoiced for every piece that was billed.
UPDATE "df_manifest_lines" AS line
SET "verifiedQty" = line."qty",
    "invoicedQty" = line."qty",
    "verifiedAt" = CURRENT_TIMESTAMP
FROM "df_challans" AS challan
WHERE line."challanId" = challan."id"
  AND challan."uploadedInvoiceStoredName" IS NOT NULL;
