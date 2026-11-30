-- Bill generation: price historical logs at a frozen rate, and stop erasing
-- already-applied adjustments (audit 2026-11-28 — two independent money bugs).
--
-- Bug A (rate drift): generate_month_bill_rpc priced every delivered log at
-- the CURRENT brand_rates row. Raising a brand's rate therefore repriced
-- already-delivered history: regenerating last month's bill changed the
-- amount owed for milk that was delivered at the old rate. Fix: snapshot the
-- rate onto the log row the first time it is billed (daily_logs.rate_snapshot)
-- and price COALESCE(snapshot, live rate). Later rate changes no longer
-- restate history. (A full effective-dated brand_rates table would be the
-- "correct" fix, but it is a much larger change; the snapshot is the minimal
-- correct one and is visible on the row.)
--
-- Bug B (adjustment erasure): regeneration recomputed `amount` from logs only
-- and overwrote the bill, silently discarding every applied adjustment
-- (apply_adjustment_rpc reduces bills.amount by the adjustment). Fix: add back
-- the sum of adjustments already applied to THAT bill. apply_adjustment_rpc
-- now also stamps `bill_id` on a standalone adjustment when it is applied, so
-- the sum is complete.

ALTER TABLE "public"."daily_logs"
  ADD COLUMN IF NOT EXISTS "rate_snapshot" numeric;

COMMENT ON COLUMN "public"."daily_logs"."rate_snapshot" IS
  'Rate (per liter) used the FIRST time this log row was billed. NULL = not yet billed. Existing rows keep pricing at the live brand_rates until a regeneration stamps them.';

-- preserve_adjustments: every applied adjustment registered against this bill,
-- regardless of who issued it. Positive values are discounts (apply =
-- reduce outstanding), so the sum is ADDED BACK after regeneration.
CREATE OR REPLACE FUNCTION "public"."generate_month_bill_rpc"("p_customer_id" "uuid", "p_month" "text") RETURNS "jsonb"
  LANGUAGE "plpgsql" SECURITY DEFINER
  SET "search_path" TO 'public'
  AS $function$
DECLARE
  v_amount numeric := 0;
  v_existing_bill record;
  v_line record;
  v_rate numeric;
  v_missing text := '';
  v_month_start date;
  v_month_end date;
  v_brand_name text;
  v_adjustments numeric := 0;
BEGIN
  -- Operator-only — explicit guard (matches sibling RPCs; AGENTS §13).
  IF NOT public.is_operator() THEN
    RAISE EXCEPTION 'Unauthorized: only the operator may generate bills';
  END IF;

  -- Strict YYYY-MM with a real month (01..12).
  IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'Invalid month format (expected YYYY-MM between 01 and 12): %', p_month;
  END IF;

  v_month_start := (p_month || '-01')::date;
  v_month_end := (v_month_start + INTERVAL '1 month')::date;

  -- Brand-aware pricing: each delivered (product, brand) pair is priced at
  -- that brand's rate for that milk type (brand_rates). Rows without a brand
  -- (legacy/unbranded) fall back to the legacy most-recent-Active-brand
  -- heuristic. A branded row with no rate fails loudly — silently pricing it
  -- with a different brand's rate is the exact bug this schema fixes.
  FOR v_line IN
    SELECT product, brand_id, MIN(rate_snapshot) AS rate_snapshot, SUM(qty) AS qty
      FROM daily_logs
     WHERE customer_id = p_customer_id
       AND date >= v_month_start
       AND date < v_month_end
       AND delivered = true
     GROUP BY product, brand_id
     ORDER BY product, brand_id
  LOOP
    v_rate := NULL;
    v_brand_name := NULL;

    -- 2026-11-28: a row already billed once carries its rate — price it at
    -- THAT, so a later brand_rates change never restates delivered history.
    -- (MIN over the group: unsnapshotted rows in a group whose older rows are
    -- already frozen inherit that frozen rate.)
    v_rate := v_line.rate_snapshot;

    IF v_rate IS NULL AND v_line.brand_id IS NOT NULL THEN
      SELECT brand_name INTO v_brand_name
        FROM milk_brands WHERE id = v_line.brand_id;
      SELECT rate_per_liter INTO v_rate
        FROM brand_rates
        WHERE brand_id = v_line.brand_id AND milk_type = v_line.product;

      IF v_rate IS NOT NULL THEN
        -- Freeze it on every row of this (product, brand) group that has not
        -- been billed yet. Only unsnapshotted rows are touched.
        UPDATE daily_logs
           SET rate_snapshot = v_rate
         WHERE customer_id = p_customer_id
           AND date >= v_month_start
           AND date < v_month_end
           AND delivered = true
           AND product = v_line.product
           AND brand_id IS NOT DISTINCT FROM v_line.brand_id
           AND rate_snapshot IS NULL;
      END IF;
    END IF;

    IF v_rate IS NULL AND v_line.brand_id IS NULL THEN
      SELECT rate_per_liter, brand_name INTO v_rate, v_brand_name
        FROM milk_brands
        WHERE default_milk_type = v_line.product AND status = 'Active'
        ORDER BY created_at DESC
        LIMIT 1;

      IF v_rate IS NOT NULL THEN
        UPDATE daily_logs
           SET rate_snapshot = v_rate
         WHERE customer_id = p_customer_id
           AND date >= v_month_start
           AND date < v_month_end
           AND delivered = true
           AND product = v_line.product
           AND brand_id IS NULL
           AND rate_snapshot IS NULL;
      END IF;
    END IF;

    IF v_rate IS NULL THEN
      v_missing := v_missing
        || (CASE WHEN v_missing = '' THEN '' ELSE ', ' END)
        || v_line.product
        || COALESCE(' (brand: ' || v_brand_name || ')', '');
    ELSE
      v_amount := v_amount + (v_line.qty * v_rate);
    END IF;
  END LOOP;

  -- FAIL LOUDLY if any delivered (product, brand) has no rate (prevents
  -- silent ₹0 / wrong-rate bills). Zero delivered logs => zero-amount bill,
  -- no rate needed.
  IF v_missing <> '' THEN
    RAISE EXCEPTION 'No active rate found for milk type(s): %', v_missing;
  END IF;

  SELECT * INTO v_existing_bill FROM bills WHERE customer_id = p_customer_id AND month = p_month FOR UPDATE;

  IF v_existing_bill IS NOT NULL THEN
    -- 2026-11-28: preserving applied adjustments. Regeneration used to write
    -- `amount = <logs total>`, discarding every applied discount. Add the
    -- applied adjustments back BEFORE the guards so the amount we protect is
    -- the amount we are about to write.
    SELECT COALESCE(SUM(COALESCE(a.amount, 0)), 0) INTO v_adjustments
      FROM adjustments a
     WHERE a.bill_id = v_existing_bill.id
       AND COALESCE(a.applied, false) = true;
    v_amount := v_amount + v_adjustments;

    IF v_existing_bill.locked = true THEN
      RAISE EXCEPTION 'Cannot regenerate a locked bill.';
    END IF;

    -- 2026-11-21 audit P1-1: regeneration recomputed the amount from logs
    -- and overwrote `amount` with no floor. When a delivered log is
    -- corrected to skipped (or a rate drops), the new amount could fall
    -- BELOW what was already collected — chk_bills_paid_lte_amount aborted
    -- the whole transaction with an unmappable raw 23514 and dead-ended the
    -- workflow. Guard it explicitly and mirror apply_adjustment_rpc's
    -- credit-note guidance. (billing.js maps this to code OVERPAY.)
    IF v_amount < v_existing_bill.amount_paid THEN
      RAISE EXCEPTION 'REGUNDERFLOW: cannot regenerate bill — new amount (%) is less than already paid (%). Issue a credit note for the difference instead.', v_amount, v_existing_bill.amount_paid;
    END IF;

    UPDATE bills SET
        amount = v_amount,
        status = CASE
          WHEN v_existing_bill.amount_paid >= v_amount THEN 'Paid'
          WHEN v_existing_bill.amount_paid > 0 THEN 'Partial'
          ELSE 'Unpaid'
        END,
        version = version + 1,
        updated_at = now()
    WHERE id = v_existing_bill.id;
  ELSE
    INSERT INTO bills (id, customer_id, month, amount, amount_paid, status, locked, version)
    VALUES (gen_random_uuid(), p_customer_id, p_month, v_amount, 0, 'Unpaid', false, 1);
  END IF;

  RETURN jsonb_build_object('success', true, 'amount', v_amount);
END;
$function$;

ALTER FUNCTION "public"."generate_month_bill_rpc"("p_customer_id" "uuid", "p_month" "text") OWNER TO "postgres";

-- Stamp the target bill on a standalone adjustment when it is applied. The
-- adjustment sum above (and the More page's Apply path) relies on bill_id;
-- without it, applying a standalone adjustment then regenerating the month
-- still erased that discount.
CREATE OR REPLACE FUNCTION "public"."apply_adjustment_rpc"("p_adjustment_id" "uuid", "p_bill_id" "uuid", "p_version" integer) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_adj record;
  v_bill record;
  v_new_amount numeric;
BEGIN
  -- Operator-only — explicit guard (matches sibling RPCs).
  IF NOT public.is_operator() THEN
    RAISE EXCEPTION 'Unauthorized: only the operator may apply adjustments';
  END IF;

  -- 2026-11-21 audit P2-1: `v_adj.version != p_version` evaluated to NULL
  -- for a NULL p_version, and `IF NULL` SKIPS the branch — a direct RPC call
  -- with NULL bypassed compare-and-set entirely. Reject nullish versions
  -- explicitly, then compare with IS DISTINCT FROM.
  IF p_version IS NULL THEN
    RAISE EXCEPTION 'BAD_REQUEST: version is required for OCC';
  END IF;

  -- Fetch and lock the adjustment
  SELECT * INTO v_adj FROM adjustments WHERE id = p_adjustment_id FOR UPDATE;
  IF v_adj IS NULL THEN RAISE EXCEPTION 'Adjustment not found'; END IF;

  -- Check version for Optimistic Concurrency Control (OCC)
  IF v_adj.version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'CONFLICT: Adjustment was modified by another process.';
  END IF;

  -- Check if already applied (COALESCE: a NULL `applied` must not slip past
  -- the `= true` test the old code used).
  IF COALESCE(v_adj.applied, false) THEN
    RAISE EXCEPTION 'Adjustment has already been applied.';
  END IF;

  -- Fetch and lock the bill
  SELECT * INTO v_bill FROM bills WHERE id = p_bill_id FOR UPDATE;
  IF v_bill IS NULL THEN RAISE EXCEPTION 'Bill not found'; END IF;
  IF v_bill.locked = true THEN
    RAISE EXCEPTION 'Cannot apply adjustment to a locked bill.';
  END IF;

  -- AI-m audit H-3 (2026-08-01): adjustment and bill must belong to the
  -- same customer. Without this guard, a misclick could apply a credit
  -- owed to one customer to another customer's bill.
  IF v_adj.customer_id IS DISTINCT FROM v_bill.customer_id THEN
    RAISE EXCEPTION 'Adjustment and bill belong to different customers';
  END IF;

  -- 2026-11-21 audit P2-2: when the adjustment was ISSUED against a bill,
  -- it must be applied to that bill — not any other month of the same
  -- customer (cross-month misapplication). NULL bill_id (standalone
  -- adjustment) keeps the caller-chosen target.
  IF v_adj.bill_id IS NOT NULL AND v_adj.bill_id IS DISTINCT FROM p_bill_id THEN
    RAISE EXCEPTION 'BAD_REQUEST: adjustment is registered against a different bill';
  END IF;

  -- Calculate new amount (Assumes v_adj.amount is a positive discount.
  -- The adjustments.amount CHECK constraint blocks 0 only — sign is the
  -- caller's responsibility per AGENTS.md §14.)
  v_new_amount := v_bill.amount - v_adj.amount;

  -- CRITICAL: Prevent violating the chk_bills_paid_lte_amount constraint
  IF v_new_amount < v_bill.amount_paid THEN
    RAISE EXCEPTION 'Adjustment would make total bill amount (%) less than amount already paid (%). Please issue a credit note instead.', v_new_amount, v_bill.amount_paid;
  END IF;

  -- Apply the adjustment and recompute status atomically
  UPDATE bills
  SET amount = v_new_amount,
      status = CASE
        WHEN v_new_amount <= v_bill.amount_paid THEN 'Paid'
        WHEN v_bill.amount_paid > 0 THEN 'Partial'
        ELSE 'Unpaid'
      END,
      version = v_bill.version + 1,
      updated_at = now()
  WHERE id = p_bill_id;

  -- Mark adjustment as applied, stamp the target bill (so regeneration and
  -- reporting can find it), and bump its version.
  UPDATE adjustments
  SET applied = true,
      bill_id = p_bill_id,
      version = version + 1,
      updated_at = now()
  WHERE id = p_adjustment_id;

  RETURN jsonb_build_object('success', true, 'new_amount', v_new_amount);
END;
$$;

ALTER FUNCTION "public"."apply_adjustment_rpc"("p_adjustment_id" "uuid", "p_bill_id" "uuid", "p_version" integer) OWNER TO "postgres";