-- milk_imports: a partial unique index on (supplier_name, invoice_number)
-- (audit 2026-11-28). Both columns already existed but nothing enforced
-- uniqueness, so the same supplier invoice could be entered twice — each row
-- adds to Confirmed stock and to purchase reporting. Rows without an invoice
-- number (legacy / no-reference purchases) stay exempt: NULLs are distinct,
-- and an empty string is normalized to NULL by the write path.
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_milk_imports_supplier_invoice"
  ON "public"."milk_imports" ("supplier_name", "invoice_number")
  WHERE "invoice_number" IS NOT NULL AND btrim("invoice_number") <> '';