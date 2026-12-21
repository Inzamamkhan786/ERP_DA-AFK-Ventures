-- Direct Fulfilment: daily vendor challans, weekly invoices, returns, and payments.
CREATE TABLE "df_invoices" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "invoiceDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "df_invoices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "df_invoices_seq_key" ON "df_invoices"("seq");
CREATE UNIQUE INDEX "df_invoices_number_key" ON "df_invoices"("number");
CREATE UNIQUE INDEX "df_invoices_vendorId_periodEnd_key" ON "df_invoices"("vendorId", "periodEnd");
CREATE INDEX "df_invoices_vendorId_idx" ON "df_invoices"("vendorId");

CREATE TABLE "df_challans" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "challanDate" DATE NOT NULL,
    "brand" TEXT,
    "status" TEXT NOT NULL DEFAULT 'CONFIRMED',
    "invoiceId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "df_challans_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "df_challans_seq_key" ON "df_challans"("seq");
CREATE UNIQUE INDEX "df_challans_vendorId_number_key" ON "df_challans"("vendorId", "number");
CREATE INDEX "df_challans_vendorId_challanDate_idx" ON "df_challans"("vendorId", "challanDate");
CREATE INDEX "df_challans_invoiceId_idx" ON "df_challans"("invoiceId");

CREATE TABLE "df_challan_lines" (
    "id" TEXT NOT NULL,
    "challanId" TEXT NOT NULL,
    "productId" TEXT,
    "masterSku" TEXT NOT NULL,
    "asin" TEXT,
    "qty" INTEGER NOT NULL,
    "rate" DECIMAL(12,2) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "df_challan_lines_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "df_challan_lines_challanId_idx" ON "df_challan_lines"("challanId");

CREATE TYPE "DfReturnCondition" AS ENUM ('USABLE', 'DAMAGED');
CREATE TYPE "DfReturnStatus" AS ENUM ('HELD_AT_COCOBLUE', 'AT_AFK_WAREHOUSE', 'RETURNED_TO_VENDOR');

CREATE TABLE "df_returns" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "returnDate" DATE NOT NULL,
    "orderId" TEXT,
    "masterSku" TEXT NOT NULL,
    "asin" TEXT,
    "qty" INTEGER NOT NULL,
    "rate" DECIMAL(12,2) NOT NULL,
    "condition" "DfReturnCondition" NOT NULL,
    "status" "DfReturnStatus" NOT NULL,
    "note" TEXT,
    "settledAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "df_returns_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "df_returns_seq_key" ON "df_returns"("seq");
CREATE UNIQUE INDEX "df_returns_number_key" ON "df_returns"("number");
CREATE INDEX "df_returns_vendorId_idx" ON "df_returns"("vendorId");

CREATE TABLE "df_payments" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "vendorId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "deduction" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "utr" TEXT NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "df_payments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "df_payments_seq_key" ON "df_payments"("seq");
CREATE INDEX "df_payments_vendorId_idx" ON "df_payments"("vendorId");

ALTER TABLE "df_invoices" ADD CONSTRAINT "df_invoices_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "df_challans" ADD CONSTRAINT "df_challans_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "df_challans" ADD CONSTRAINT "df_challans_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "df_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "df_challan_lines" ADD CONSTRAINT "df_challan_lines_challanId_fkey" FOREIGN KEY ("challanId") REFERENCES "df_challans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "df_returns" ADD CONSTRAINT "df_returns_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "df_payments" ADD CONSTRAINT "df_payments_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
