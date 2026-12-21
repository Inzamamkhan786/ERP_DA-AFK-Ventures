ALTER TABLE "vendor_pos" ADD COLUMN "number" TEXT;

UPDATE "vendor_pos" v SET "number" = 'PO-' || p."poNo" || '-' || lpad(n.rn::text, 3, '0')
FROM "purchase_orders" p,
     (SELECT id, row_number() OVER (PARTITION BY "salesOrderId" ORDER BY seq) AS rn FROM "vendor_pos") n
WHERE v."salesOrderId" = p.id AND n.id = v.id;

ALTER TABLE "vendor_pos" ALTER COLUMN "number" SET NOT NULL;
CREATE UNIQUE INDEX "vendor_pos_number_key" ON "vendor_pos"("number");
