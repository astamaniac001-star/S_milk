-- record_payment_rpc returns the updated bill row inside its transaction
-- (audit 2026-11-28 — CR-2).
--
-- Why: the client used to follow every payment RPC with a separate SELECT on
-- bills. That second round-trip is a second failure domain (a network blip
-- after COMMIT surfaced as "payment failed" while the money was taken), and
-- it costs a round-trip on the API-critical payment path.
--
-- Now the RPC returns the authoritative row as `bill` jsonb, and both the
-- `success` path and the idempotent/replay path include it, so a caller can
-- patch its in-memory bill from the transaction result alone. The 2026-11-21
-- semantics are preserved: a replay answers `idempotent: true` and applies
-- nothing, but it now hands back the CURRENT bill so the caller's display
-- stays correct after a lost response is retried.

CREATE OR REPLACE FUNCTION "public"."record_payment_rpc"("p_bill_id" "uuid", "p_amount" numeric, "p_mode" "text", "p_date" "date", "p_note" "text", "p_idempotency_key" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_bill record;
  v_existing_payment record;
  v_pending numeric;
  v_customer_id uuid;
BEGIN
  -- Operator-only — explicit guard (matches sibling RPCs; AGENTS §13).
  IF NOT public.is_operator() THEN
    RAISE EXCEPTION 'Unauthorized: only the operator may record payments';
  END IF;

  -- 1. Idempotency check (fast path).
  --    payments.idempotency_key is text; cast the uuid param to text so
  --    Postgres can resolve `text = text` (was: `text = uuid` -> 42883).
  --    2026-11-21 audit P1-3/M-1: the key is BOUND to its original request.
  --    The old check returned generic success for ANY replay — a key reused
  --    for a different bill or amount silently "succeeded" without applying
  --    anything. Also: the key must be present (UNIQUE constraints treat
  --    NULLs as distinct, so a NULL key deduplicated nothing).
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'BAD_REQUEST: idempotency key is required';
  END IF;

  SELECT id, bill_id, amount INTO v_existing_payment
    FROM payments
   WHERE idempotency_key = p_idempotency_key::text;
  IF v_existing_payment IS NOT NULL THEN
    IF v_existing_payment.bill_id IS DISTINCT FROM p_bill_id
       OR v_existing_payment.amount IS DISTINCT FROM p_amount THEN
      RAISE EXCEPTION 'CONFLICT: idempotency key was already used for a different payment';
    END IF;
    -- Same attempt, already applied. Return the bill as it stands so the
    -- caller can reconcile its UI without a second read.
    RETURN jsonb_build_object(
      'success', true,
      'idempotent', true,
      'bill', (SELECT to_jsonb(b) FROM bills b WHERE b.id = p_bill_id)
    );
  END IF;

  -- 2. Lock and validate bill.
  SELECT * INTO v_bill FROM bills WHERE id = p_bill_id FOR UPDATE;
  IF v_bill IS NULL THEN RAISE EXCEPTION 'Bill not found'; END IF;
  IF v_bill.locked = true THEN RAISE EXCEPTION 'This bill is locked.'; END IF;
  IF p_amount <= 0 THEN RAISE EXCEPTION 'Amount must be positive'; END IF;

  v_pending := v_bill.amount - v_bill.amount_paid;
  -- 2026-11-21 audit P1-2: EXACT check. The old `+ 0.01` epsilon let a
  -- rounded payment (e.g. 56.88) exceed a 3-decimal pending (56.875) and
  -- abort on chk_bills_paid_lte_amount with an unmappable 23514 — the
  -- friendly OVERPAY message never fired. PostgREST maps 23514 by message
  -- in lib/api/billing.js (OVERPAY), so operators now see actionable text.
  IF p_amount > v_pending THEN
    RAISE EXCEPTION 'Payment exceeds pending amount (%). Overpayment is not supported — record the exact pending amount and issue the excess as a credit note for the next cycle.', v_pending;
  END IF;

  v_customer_id := v_bill.customer_id;

  -- 3. Insert payment. Cast the uuid param to ::text for the text column.
  --    2026-11-21 audit P1-3: two concurrent requests with the same key both
  --    pass the SELECT above; the loser hit a raw 23505 on
  --    payments_idempotency_key_key while the winner committed — a "failed"
  --    toast for a payment that LANDED. Treat the unique violation as the
  --    idempotent success it semantically is.
  BEGIN
    INSERT INTO payments
         (id, bill_id, customer_id, amount, payment_mode, payment_date, note, idempotency_key, created_at)
    VALUES
         (gen_random_uuid(), p_bill_id, v_customer_id, p_amount, p_mode, p_date, p_note, p_idempotency_key::text, now());
  EXCEPTION WHEN unique_violation THEN
    -- The winner of the race owns this key; it already updated the bill.
    -- Return the bill it updated so the loser's caller reconciles instead
    -- of retrying (that retry would double the money if it re-minted a key).
    RETURN jsonb_build_object(
      'success', true,
      'idempotent', true,
      'bill', (SELECT to_jsonb(b) FROM bills b WHERE b.id = p_bill_id)
    );
  END;

  -- 4. Update bill atomically.
  UPDATE bills
     SET amount_paid = amount_paid + p_amount,
         status = CASE WHEN (amount_paid + p_amount) >= amount THEN 'Paid' ELSE 'Partial' END,
         version = version + 1,
         updated_at = now()
   WHERE id = p_bill_id;

  -- Return the post-update row. `bill` is the authoritative snapshot the
  -- client applies in place (no follow-up SELECT — the previous second
  -- round-trip turned a COMMITTED payment into a "failed" toast).
  RETURN jsonb_build_object(
    'success', true,
    'idempotent', false,
    'bill', (SELECT to_jsonb(b) FROM bills b WHERE b.id = p_bill_id)
  );
END;
$$;