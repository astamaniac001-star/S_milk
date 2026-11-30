-- REVOKE ALL ... FROM PUBLIC on every SECURITY DEFINER RPC in public
-- (audit 2026-11-28 — repo hygiene, §13).
--
-- Every one of these functions already authorizes the caller (is_operator() or
-- an explicit guard), so this is defence-in-depth, not a behavior change:
-- `anon` (the public role the browser actually holds) must not be able to
-- EXECUTE a mutating/money-touching function even if a future version of the
-- function forgets its guard. The functions keep their existing grants to
-- authenticated/service_role, which are what the operator session uses.

REVOKE ALL ON FUNCTION "public"."record_ad_hoc_log_rpc"(uuid, date, numeric, text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."record_payment_rpc"(uuid, numeric, text, date, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."generate_month_bill_rpc"(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."apply_adjustment_rpc"(uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."apply_credit_note_rpc"(uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."confirm_milk_import_rpc"(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."delete_milk_import_rpc"(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."save_brand_rpc"(jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."rollover_month_rpc"(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."log_subscription_event"() FROM PUBLIC;