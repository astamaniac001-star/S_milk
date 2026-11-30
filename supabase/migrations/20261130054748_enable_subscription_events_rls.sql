-- subscription_events: actually ENABLE row level security.
--
-- The original audit-trail migration (20261128091422) set
-- `FORCE ROW LEVEL SECURITY` but never `ENABLE ROW LEVEL SECURITY`.
-- In PostgreSQL FORCE only changes how RLS behaves *when it is enabled*;
-- it does NOT enable it. The live table therefore had RLS off while the
-- four operator-only policies sat inert, and `authenticated` holds
-- SELECT/INSERT/UPDATE/DELETE on the table. Any signed-in non-operator
-- could read or forge the audit trail.
--
-- Corrective migration: enable RLS (FORCE is already set, so it also
-- applies to the table owner) and re-assert the closed posture for anon.
-- The operator-only policies from 20261128091422 then take effect.

ALTER TABLE "public"."subscription_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."subscription_events" FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."subscription_events" FROM "anon";
