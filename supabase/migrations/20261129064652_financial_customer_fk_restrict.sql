-- Financial history must survive a customer deletion.
--
-- Every customer_id FK was ON DELETE CASCADE, so deleting a customer erased
-- bills, payments, adjustments and credit notes with it. There is no UI path
-- that deletes a customer (deactivateCustomer is the supported action), but a
-- manual delete or a future admin feature would have destroyed the ledger
-- silently — the same class of hole as payments.bill_id CASCADE
-- (20261128091840_payments_fk_restrict).
--
-- These four tables are money records: block the parent delete instead.
-- Operational rows (daily_logs, subscriptions, pause_periods) keep CASCADE —
-- they are delivery state, not financial history.
--
-- Callers that legitimately remove a probe/test customer delete the dependent
-- ledger rows first (see e2e/vitest/_cleanup.mjs and
-- e2e/integration-full-flow.test.js#cleanupAll), which still works.

ALTER TABLE public.bills
  DROP CONSTRAINT bills_customer_id_fkey,
  ADD CONSTRAINT bills_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;

ALTER TABLE public.payments
  DROP CONSTRAINT payments_customer_id_fkey,
  ADD CONSTRAINT payments_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;

ALTER TABLE public.adjustments
  DROP CONSTRAINT adjustments_customer_id_fkey,
  ADD CONSTRAINT adjustments_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;

ALTER TABLE public.credit_notes
  DROP CONSTRAINT credit_notes_customer_id_fkey,
  ADD CONSTRAINT credit_notes_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;
