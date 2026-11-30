-- payments.bill_id: ON DELETE CASCADE -> ON DELETE RESTRICT (audit 2026-11-28).
--
-- Cascade silently destroyed the money ledger: deleting a bill (or any
-- cascade path to it) deleted every payment row that proved cash was
-- collected. A payment is the only record that a given amount was received —
-- losing it makes the ledger unrecoverable. RESTRICT makes the failure loud:
-- delete the payments first (there is no delete path in the app), or the
-- delete is refused.

ALTER TABLE "public"."payments"
  DROP CONSTRAINT IF EXISTS "payments_bill_id_fkey";

ALTER TABLE "public"."payments"
  ADD CONSTRAINT "payments_bill_id_fkey"
  FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id")
  ON DELETE RESTRICT;