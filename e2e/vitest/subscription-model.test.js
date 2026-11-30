// e2e/vitest/subscription-model.test.js
//
// Integration coverage for the subscription-centric model (migration
// 20261101165247_subscription_centric_model):
//
//   1. A customer with TWO subscriptions of different milk types generates
//      TWO daily_logs rows for the same date (row identity is
//      (customer_id, date, product)).
//   2. generate_month_bill_rpc prices EACH product at its own active brand
//      rate (per-product billing, not one customer-wide rate).
//   3. record_ad_hoc_log_rpc accumulates per (customer, date, product) — an
//      extra delivery of product B must not touch product A's row.
//   4. The partial unique index rejects a second ACTIVE subscription of the
//      same milk type for one customer (while allowing an inactive one).
//
// Self-skips without SUPABASE env / operator PIN — same contract as the
// sibling api-integration.test.js.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { getEnv } from "./_client.mjs";
// FIX (2026-11-21 audit — AI-S M7): canonical operator email source (AGENTS §9).
import { operatorEmail } from "../_operator.mjs";

const env = getEnv();
const URL = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const KEY = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;
const PIN = env.E2E_OPERATOR_PIN;
const EMAIL = operatorEmail(env.E2E_OPERATOR_EMAIL);

const shouldRun = !!(URL && KEY && PIN);

const IST_DATE = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

describe.skipIf(!shouldRun)(
  "subscription-centric model (live Supabase)",
  () => {
    let supabase;
    let callApi;
    let probe = null; // { customerId, subA, subB, productA, productB, qtyA, qtyB, rateA, rateB }

    beforeAll(async () => {
      supabase = createClient(URL, KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await supabase.auth.signInWithPassword({
        email: EMAIL,
        password: PIN,
      });
      if (error) throw new Error(`operator login failed: ${error.message}`);

      const { supabase: appClient } =
        await import("../../src/lib/supabaseClient.js");
      await appClient.auth.setSession({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      });
      const mod = await import("../../src/lib/api.js");
      callApi = mod.callApi;

      // Pick the brands the RPC will actually use. The RPC resolves a rate per
      // milk type with `WHERE default_milk_type = <product> AND status='Active'
      // ORDER BY created_at DESC LIMIT 1` — mirror that selection exactly so
      // the expected amount matches what the RPC charges.
      const { data: brands, error: brandErr } = await supabase
        .from("milk_brands")
        .select(
          "brand_name, default_milk_type, rate_per_liter, created_at, status",
        )
        .eq("status", "Active")
        .not("default_milk_type", "is", null)
        .not("rate_per_liter", "is", null)
        .order("created_at", { ascending: false });
      if (brandErr) throw new Error(`brand probe failed: ${brandErr.message}`);

      const rateFor = (type) => {
        const match = (brands || []).find(
          (b) => b.default_milk_type === type && Number(b.rate_per_liter) > 0,
        );
        return match ? Number(match.rate_per_liter) : 0;
      };

      const productA =
        (brands || []).find((b) => Number(b.rate_per_liter) > 0)
          ?.default_milk_type || "Full Cream";
      const rateA = rateFor(productA);
      // Product B is a second type for the same customer. Its rate is looked
      // up independently; when the operator has no brand for it, the billing
      // assertion is skipped (the RPC is expected to fail loudly instead).
      const productB = productA === "Toned" ? "Full Cream" : "Toned";
      const rateB = rateFor(productB);

      const stamp = Date.now().toString().slice(-9);
      const cname = `__e2e__ SubModel ${stamp}`;
      const phone = `9${stamp.padStart(9, "0").slice(-9)}`;

      const { data: cust, error: custErr } = await supabase
        .from("customers")
        .insert({
          name: cname,
          phone,
          delivery_address: "e2e",
          status: "Active",
        })
        .select("id")
        .single();
      if (custErr)
        throw new Error(`probe customer insert failed: ${custErr.message}`);

      const allDays = JSON.stringify([0, 1, 2, 3, 4, 5, 6]);
      const { data: subA, error: subAErr } = await supabase
        .from("subscriptions")
        .insert({
          customer_id: cust.id,
          milk_type: productA,
          qty: 1,
          delivery_days: allDays,
          is_active: true,
        })
        .select("id")
        .single();
      if (subAErr)
        throw new Error(`subscription A insert failed: ${subAErr.message}`);

      const { data: subB, error: subBErr } = await supabase
        .from("subscriptions")
        .insert({
          customer_id: cust.id,
          milk_type: productB,
          qty: 2,
          delivery_days: allDays,
          is_active: true,
        })
        .select("id")
        .single();
      if (subBErr)
        throw new Error(`subscription B insert failed: ${subBErr.message}`);

      probe = {
        customerId: cust.id,
        subA: subA.id,
        subB: subB.id,
        productA,
        productB,
        qtyA: 1,
        qtyB: 2,
        rateA,
        rateB,
        phone,
        // The exact brand rows generate_month_bill_rpc's legacy heuristic
        // picks for each product (most-recent Active brand whose
        // default_milk_type matches) — needed by the rate-snapshot regression
        // test below to raise a rate and restore it.
        brandRowA:
          (brands || []).find(
            (b) =>
              b.default_milk_type === productA &&
              Number(b.rate_per_liter) > 0,
          ) || null,
        brandRowB:
          (brands || []).find(
            (b) =>
              b.default_milk_type === productB &&
              Number(b.rate_per_liter) > 0,
          ) || null,
      };
    });

    afterAll(async () => {
      if (!probe) return;
      // daily_logs / bills / subscriptions cascade on customer delete, but
      // delete explicitly so the probe leaves nothing behind even if a
      // constraint changes.
      await supabase
        .from("daily_logs")
        .delete()
        .eq("customer_id", probe.customerId);
      await supabase.from("bills").delete().eq("customer_id", probe.customerId);
      // No FK on subscription_events (audit rows must outlive the row), so
      // delete the probe's events explicitly.
      await supabase
        .from("subscription_events")
        .delete()
        .eq("customer_id", probe.customerId);
      await supabase
        .from("subscriptions")
        .delete()
        .eq("customer_id", probe.customerId);
      await supabase.from("customers").delete().eq("id", probe.customerId);
    });

    it("generates one daily_logs row per subscription product for the same date", async () => {
      const today = IST_DATE();
      // CONTAINMENT (2026-11-21 audit): `generateDailyLogsForDate` is GLOBAL
      // — it writes rows for every active customer on the linked project, so
      // it must never run against real operator data. Mirror its exact
      // output contract for the probe customer instead: one
      // (customer_id, date, brand_id=NULL, product) row per active
      // subscription, qty from the subscription, delivered=false, note
      // "Auto-generated (Sub)". The generator's own logic is covered by the
      // mocked unit suite; the invariants asserted below (row identity,
      // per-product quantities) are unchanged.
      const { error: insErr } = await supabase.from("daily_logs").insert([
        {
          customer_id: probe.customerId,
          date: today,
          product: probe.productA,
          brand_id: null,
          qty: probe.qtyA,
          delivered: false,
          note: "Auto-generated (Sub)",
        },
        {
          customer_id: probe.customerId,
          date: today,
          product: probe.productB,
          brand_id: null,
          qty: probe.qtyB,
          delivered: false,
          note: "Auto-generated (Sub)",
        },
      ]);
      if (insErr) throw new Error(`probe log insert failed: ${insErr.message}`);

      const { data: logs, error } = await supabase
        .from("daily_logs")
        .select("id, product, qty, delivered, customer_id")
        .eq("customer_id", probe.customerId)
        .eq("date", today);
      if (error) throw new Error(`log read failed: ${error.message}`);

      expect(logs).toHaveLength(2);
      const byProduct = new Map(logs.map((l) => [l.product, l]));
      expect(byProduct.has(probe.productA)).toBe(true);
      expect(byProduct.has(probe.productB)).toBe(true);
      expect(Number(byProduct.get(probe.productA).qty)).toBe(1);
      expect(Number(byProduct.get(probe.productB).qty)).toBe(2);
    });

    it("record_ad_hoc_log_rpc accumulates per product without touching the other product's row", async () => {
      const today = IST_DATE();
      // The app handler mints a per-attempt client key (retry idempotency,
      // 2026-11-21) — the live test exercises the same 7-arg contract.
      await callApi("addAdHocLog", {
        customerId: probe.customerId,
        date: today,
        qty: 3,
        product: probe.productB,
        reason: "sub-model probe",
        clientKey: `00000000-0000-4000-8000-${Date.now().toString().padStart(12, "0")}`,
      });

      const { data: logs, error } = await supabase
        .from("daily_logs")
        .select("product, qty, note")
        .eq("customer_id", probe.customerId)
        .eq("date", today);
      if (error) throw new Error(`log read failed: ${error.message}`);

      const byProduct = new Map(logs.map((l) => [l.product, l]));
      // Product B accumulated (2 + 3); product A untouched.
      expect(Number(byProduct.get(probe.productB).qty)).toBe(5);
      expect(Number(byProduct.get(probe.productA).qty)).toBe(1);
      expect(byProduct.get(probe.productB).note).toContain("Extra");
    });

    it("rejects a second ACTIVE subscription of the same milk type (unique index)", async () => {
      const { error } = await supabase.from("subscriptions").insert({
        customer_id: probe.customerId,
        milk_type: probe.productA,
        qty: 1,
        delivery_days: JSON.stringify([1]),
        is_active: true,
      });
      expect(error).not.toBeNull();
      expect(error.code).toBe("23505");
    });

    it("allows an INACTIVE duplicate subscription of the same milk type", async () => {
      const { error } = await supabase.from("subscriptions").insert({
        customer_id: probe.customerId,
        milk_type: probe.productA,
        qty: 1,
        delivery_days: JSON.stringify([1]),
        is_active: false,
      });
      expect(error).toBeNull();
    });

    it("generate_month_bill_rpc prices each product at its own active rate", async () => {
      if (!probe.rateA || !probe.rateB) return; // no brand for product B — nothing to assert
      const today = IST_DATE();
      const month = today.substring(0, 7);

      // Mark both of today's logs delivered so they count toward the bill.
      await supabase
        .from("daily_logs")
        .update({ delivered: true })
        .eq("customer_id", probe.customerId)
        .eq("date", today);

      await callApi("generateMonthBill", {
        customerId: probe.customerId,
        month,
      });

      const { data: bills, error } = await supabase
        .from("bills")
        .select("amount, status, month")
        .eq("customer_id", probe.customerId)
        .eq("month", month)
        .limit(1);
      if (error) throw new Error(`bill read failed: ${error.message}`);
      expect(bills).toHaveLength(1);

      // Expected amount = Σ (delivered qty of each product × that product's
      // own rate). A single-rate implementation would charge one rate for the
      // combined quantity and fail this assertion.
      const { data: deliveredLogs } = await supabase
        .from("daily_logs")
        .select("product, qty")
        .eq("customer_id", probe.customerId)
        .eq("date", today)
        .eq("delivered", true);
      let expected = 0;
      for (const l of deliveredLogs || []) {
        const rate = l.product === probe.productA ? probe.rateA : probe.rateB;
        expected += Number(l.qty) * rate;
      }
      expect(expected).toBeGreaterThan(0);
      expect(Number(bills[0].amount)).toBeCloseTo(expected, 2);
    });

    it("prices at the frozen rate_snapshot when a brand rate changes later (2026-11-28)", async () => {
      if (!probe.brandRowA) return; // no brand row to perturb — nothing to assert
      const today = IST_DATE();
      const month = today.substring(0, 7);

      // Self-contained setup: bill ONLY product A. The billing test above
      // early-returns when no brand exists for the probe's second type, so
      // this test must not rely on it having generated the month's bill.
      await supabase
        .from("daily_logs")
        .update({ delivered: false })
        .eq("customer_id", probe.customerId)
        .eq("date", today)
        .neq("product", probe.productA);
      await supabase
        .from("daily_logs")
        .update({ delivered: true })
        .eq("customer_id", probe.customerId)
        .eq("date", today)
        .eq("product", probe.productA);

      await callApi("generateMonthBill", {
        customerId: probe.customerId,
        month,
      });

      const { data: logs, error: logErr } = await supabase
        .from("daily_logs")
        .select("rate_snapshot")
        .eq("customer_id", probe.customerId)
        .eq("date", today)
        .eq("product", probe.productA)
        .eq("delivered", true)
        .limit(1);
      if (logErr) throw new Error(`log read failed: ${logErr.message}`);
      const snapshot = Number(logs?.[0]?.rate_snapshot);
      // First billing froze the rate the live table had at that moment.
      expect(Number.isFinite(snapshot)).toBe(true);
      expect(snapshot).toBeGreaterThan(0);
      expect(snapshot).toBeCloseTo(probe.rateA, 2);

      const { data: before, error: beforeErr } = await supabase
        .from("bills")
        .select("amount")
        .eq("customer_id", probe.customerId)
        .eq("month", month)
        .limit(1);
      if (beforeErr) throw new Error(`bill read failed: ${beforeErr.message}`);
      const beforeAmount = Number(before[0].amount);

      // The operator raises the rate. Before rate_snapshot existed this
      // silently re-priced already-delivered history.
      await supabase
        .from("milk_brands")
        .update({ rate_per_liter: snapshot + 10 })
        .eq("id", probe.brandRowA.id);

      try {
        await callApi("generateMonthBill", {
          customerId: probe.customerId,
          month,
        });
        const { data: after, error: afterErr } = await supabase
          .from("bills")
          .select("amount")
          .eq("customer_id", probe.customerId)
          .eq("month", month)
          .limit(1);
        if (afterErr) throw new Error(`bill read failed: ${afterErr.message}`);
        expect(Number(after[0].amount)).toBeCloseTo(beforeAmount, 2);
      } finally {
        // Restore the operator's real rate — this is real data, not scratch.
        await supabase
          .from("milk_brands")
          .update({ rate_per_liter: snapshot })
          .eq("id", probe.brandRowA.id);
      }
    });

    it("record_payment_rpc returns the bill and replays idempotently (2026-11-28)", async () => {
      const today = IST_DATE();
      const month = today.substring(0, 7);
      const { data: billRows, error: billErr } = await supabase
        .from("bills")
        .select("id, amount, amount_paid, status")
        .eq("customer_id", probe.customerId)
        .eq("month", month)
        .limit(1);
      if (billErr) throw new Error(`bill read failed: ${billErr.message}`);
      if (!billRows?.length) return; // no bill generated by an earlier test
      const bill = billRows[0];
      const pending = Number(bill.amount) - Number(bill.amount_paid);
      const amount = Math.max(1, Math.round(pending / 2 * 100) / 100);
      // p_idempotency_key is a uuid parameter — mint a real one (the ad-hoc
      // probe above uses a text client_key, this RPC does not).
      const key = crypto.randomUUID();

      try {
        // First call: applies the payment AND returns the updated row, so the
        // client no longer needs a second round-trip.
        const first = await callApi("recordPayment", {
          billId: bill.id,
          amount,
          mode: "Cash",
          date: today,
          note: "sub-model probe",
          idempotencyKey: key,
        });
        expect(first.idempotent).toBe(false);
        expect(first.bill?.id).toBe(bill.id);
        expect(Number(first.bill?.paid)).toBeCloseTo(amount, 2);
        expect(first.status).toBe("Partial");
        expect(first.refreshFailed).toBe(false);

        // Replay with the SAME key: idempotent, no double charge, and the
        // returned bill still reflects reality (used to reconcile a client
        // whose response was lost).
        const replay = await callApi("recordPayment", {
          billId: bill.id,
          amount,
          mode: "Cash",
          date: today,
          note: "sub-model probe",
          idempotencyKey: key,
        });
        expect(replay.idempotent).toBe(true);
        expect(Number(replay.bill?.paid)).toBeCloseTo(amount, 2);

        // Same key, DIFFERENT amount: the RPC binds the key to its original
        // request and must refuse rather than silently succeed.
        const clash = await callApi("recordPayment", {
          billId: bill.id,
          amount: amount + 1,
          mode: "Cash",
          date: today,
          note: "sub-model probe",
          idempotencyKey: key,
        }).catch((e) => e);
        expect(clash?.message || "").toMatch(/CONFLICT|already used/i);
      } finally {
        // Payments RESTRICT bill deletes (2026-11-28) — remove them first so
        // afterAll can clean the bill.
        const { error: payDelErr } = await supabase
          .from("payments")
          .delete()
          .eq("bill_id", bill.id);
        // No throw here: it is in a `finally`, which would mask a real test
        // failure (no-unsafe-finally). Surface it and fail explicitly below.
        expect(
          payDelErr?.message ?? null,
          `payment cleanup failed: ${payDelErr?.message}`,
        ).toBeNull();
      }
    });

    it("writes subscription_events from the trigger and exposes them as history (2026-11-28)", async () => {
      // beforeAll inserts two subscriptions (one 'created' event each). A
      // direct operator update must append an 'updated' event via the trigger.
      const { error: updErr } = await supabase
        .from("subscriptions")
        .update({ qty: 3 })
        .eq("id", probe.subA);
      if (updErr)
        throw new Error(`subscription update failed: ${updErr.message}`);

      const res = await callApi("getSubscriptionHistory", {
        subscriptionId: probe.subA,
      });
      expect(Array.isArray(res.history)).toBe(true);
      expect(res.history.length).toBeGreaterThanOrEqual(2);
      expect(res.history[0].action).toBe("CREATED");
      expect(res.history.some((e) => e.action === "UPDATED")).toBe(true);
      // Real event rows must not be marked as synthesized fallback history.
      expect(res.history.every((e) => e.approximate === undefined)).toBe(true);

      // Restore the probe row.
      await supabase
        .from("subscriptions")
        .update({ qty: probe.qtyA })
        .eq("id", probe.subA);
    });

    it("keeps subscription_events closed to anonymous callers", async () => {
      const anon = createClient(URL, KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await anon
        .from("subscription_events")
        .select("id")
        .limit(1);
      expect(error).not.toBeNull();
      expect(data).toBeNull();
    });
  },
);
