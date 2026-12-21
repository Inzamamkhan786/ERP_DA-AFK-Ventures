-- expectedDate was free text; make it a real date, keeping values that are already yyyy-mm-dd and dropping the rest
ALTER TABLE "purchase_orders"
  ALTER COLUMN "expectedDate" TYPE DATE
  USING (CASE WHEN "expectedDate" ~ '^\d{4}-\d{2}-\d{2}' THEN LEFT("expectedDate", 10)::date ELSE NULL END);
