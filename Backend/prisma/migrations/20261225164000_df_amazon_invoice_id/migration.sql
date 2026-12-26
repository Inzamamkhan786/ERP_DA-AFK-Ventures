-- Invoice ID written by the team on the Amazon orders file, shown on Self-Shipped orders.
ALTER TABLE "df_manifest_lines" ADD COLUMN "invoiceId" TEXT;
ALTER TABLE "df_amazon_lines" ADD COLUMN "invoiceId" TEXT;
