-- Self-Shipped Direct Fulfilment: signature uploaded by the vendor before the challan can be downloaded.
ALTER TABLE "df_challans" ADD COLUMN "signatureFileName" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "signatureStoredName" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "signatureMimeType" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "signatureUploadedAt" TIMESTAMP(3);
