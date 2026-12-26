-- Keep the original Amazon orders file Admin uploaded, so the Self-Shipped verification list can be tracked.
ALTER TABLE "df_amazon_uploads" ADD COLUMN "storedName" TEXT;
ALTER TABLE "df_amazon_uploads" ADD COLUMN "mimeType" TEXT;
