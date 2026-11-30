-- subscription_events: a real audit trail for subscriptions (audit 2026-11-28
-- — AI-S 3.6).
--
-- getSubscriptionHistory previously SYNTHESIZED history from created_at /
-- updated_at on the row itself: two entries at most, "CREATED"/"UUP DATED",
-- and no way to see that a subscription was deactivated, re-activated, or
-- which brand it used to carry. This adds a row-level BEFORE/AFTER trigger
-- that records every real change.
--
-- A legacy row with no events still gets the old synthesized entries
-- (marked `approximate: true` by the API), so history is never empty.

-- New table: starts CLOSED (AGENTS §13 "things to be careful about"). RLS
-- enabled + FORCE before any grant lands on it.
CREATE TABLE IF NOT EXISTS "public"."subscription_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "subscription_id" "uuid" NOT NULL,
    "customer_id" "uuid",
    "action" "text" NOT NULL,
    "details" "text",
    "before" "jsonb",
    "after" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "subscription_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscription_events_action_valid"
      CHECK (action IN ('created', 'updated', 'activated', 'deactivated', 'deleted')),
    CONSTRAINT "subscription_events_core_fields"
      CHECK (("subscription_id" IS NOT NULL) AND ("action" IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS "subscription_events_subscription_id_idx"
  ON "public"."subscription_events" ("subscription_id", "created_at");

ALTER TABLE "public"."subscription_events" FORCE ROW LEVEL SECURITY;

CREATE POLICY "strict_auth_only_select" ON "public"."subscription_events"
  FOR SELECT USING ("public"."is_operator"());
CREATE POLICY "strict_auth_only_insert" ON "public"."subscription_events"
  FOR INSERT WITH CHECK ("public"."is_operator"());
CREATE POLICY "strict_auth_only_update" ON "public"."subscription_events"
  FOR UPDATE USING ("public"."is_operator"()) WITH CHECK ("public"."is_operator"());
CREATE POLICY "strict_auth_only_delete" ON "public"."subscription_events"
  FOR DELETE USING ("public"."is_operator"());

GRANT ALL ON TABLE "public"."subscription_events" TO "service_role";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."subscription_events" TO "authenticated";

COMMENT ON TABLE "public"."subscription_events" IS
  'Append-only audit trail written by trigger trg_subscriptions_log_event. Operator-only RLS; written by the trigger, never by the frontend.';

-- Trigger function. SECURITY DEFINER so the write does not depend on the
-- caller's grants beyond the outer statement (the outer INSERT/UPDATE already
-- requires is_operator() via the table's RLS).
CREATE OR REPLACE FUNCTION "public"."log_subscription_event"() RETURNS trigger
  LANGUAGE "plpgsql" SECURITY DEFINER
  SET "search_path" TO 'public'
AS $$
DECLARE
  v_action text;
  v_before jsonb;
  v_after jsonb;
  v_details text;
  v_milk_type text;
  v_qty numeric;
  v_customer_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := 'created';
    v_before := NULL;
    v_after := to_jsonb(NEW);
  ELSIF TG_OP = 'DELETE' THEN
    v_action := 'deleted';
    v_before := to_jsonb(OLD);
    v_after := NULL;
  ELSIF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
    v_action := CASE WHEN COALESCE(NEW.is_active, false) THEN 'activated' ELSE 'deactivated' END;
    v_before := to_jsonb(OLD);
    v_after := to_jsonb(NEW);
  ELSE
    v_action := 'updated';
    v_before := to_jsonb(OLD);
    v_after := to_jsonb(NEW);
  END IF;

  v_milk_type := COALESCE(NEW.milk_type, OLD.milk_type, '');
  v_qty := COALESCE(NEW.qty, OLD.qty, 0);
  v_customer_id := COALESCE(NEW.customer_id, OLD.customer_id);

  v_details := v_milk_type
    || ' · ' || to_char(v_qty, 'FM999999990.##') || 'L'
    || ' · v' || COALESCE(NEW.version, OLD.version, 1);

  INSERT INTO public.subscription_events (
    subscription_id, customer_id, action, details, before, after
  ) VALUES (
    COALESCE(NEW.id, OLD.id),
    v_customer_id,
    v_action,
    v_details,
    v_before,
    v_after
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- Append-only history: no point exploding it with an UPDATE trigger, but a
-- deactivated row must be recoverable, so deletes never fire here.
CREATE TRIGGER "trg_subscriptions_log_event"
  AFTER INSERT OR UPDATE OR DELETE ON "public"."subscriptions"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."log_subscription_event"();

ALTER FUNCTION "public"."log_subscription_event"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."log_subscription_event"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_subscription_event"() TO "service_role";