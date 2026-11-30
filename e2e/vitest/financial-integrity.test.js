// e2e/vitest/financial-integrity.test.js
//
// Live proof of the ledger delete guards (migrations
// 20261128091840_payments_fk_restrict + 20261129064652_financial_customer_fk_restrict):
//
//   - deleting a customer with a bill must fail with 23503, not cascade the
//     money record away;
//   - deleting a bill with a payment must fail with 23503, not erase the
//     payment row.
//
// These are destructive-shape checks that a mocked unit test cannot prove —
// the guard lives in PostgreSQL, not in app code. Self-skips without SUPABASE
// env / operator PIN, same contract as the sibling live suites.

import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { getEnv } from "./_client.mjs";
import { operatorEmail } from "../_operator.mjs";

const env = getEnv();
const URL = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const KEY = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;
const PIN = env.E2E_OPERATOR_PIN;
const EMAIL = operatorEmail(env.E2E_OPERATOR_EMAIL);

const shouldRun = !!(URL && KEY && PIN);

const IST_DATE = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

describe.skipIf(!shouldRun)("financial delete guards (live Supabase)", () => {
  let supabase;

  beforeAll(async () => {
    supabase = createClient(URL, KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await supabase.auth.signInWithPassword({
      email: EMAIL,
      password: PIN,
    });
    if (error) throw new Error(`operator login failed: ${error.message}`);
  });

  async function makeCustomer() {
    const { data, error } = await supabase
      .from("customers")
      .insert({ name: `__e2e__ FKGuard ${randomUUID()}` })
      .select("id")
      .single();
    if (error) throw new Error(`customer insert failed: ${error.message}`);
    return data.id;
  }

  async function makeBill(customerId) {
    const { data, error } = await supabase
      .from("bills")
      .insert({ customer_id: customerId, month: "2026-11", amount: 10 })
      .select("id")
      .single();
    if (error) throw new Error(`bill insert failed: ${error.message}`);
    return data.id;
  }

  it("blocks deleting a customer that owns a bill (no ledger cascade)", async () => {
    const customerId = await makeCustomer();
    let billId = null;
    try {
      billId = await makeBill(customerId);

      const { error } = await supabase
        .from("customers")
        .delete()
        .eq("id", customerId);

      expect(error, "customer delete must be refused").toBeTruthy();
      expect(error.code).toBe("23503");
      expect(error.message).toMatch(/bills_customer_id_fkey/);

      // The bill is still there — the delete did not partially cascade.
      const { data: bill } = await supabase
        .from("bills")
        .select("id")
        .eq("id", billId)
        .maybeSingle();
      expect(bill?.id).toBe(billId);
    } finally {
      if (billId) await supabase.from("bills").delete().eq("id", billId);
      await supabase.from("customers").delete().eq("id", customerId);
    }
  });

  it("blocks deleting a bill that has a payment (no payment cascade)", async () => {
    const customerId = await makeCustomer();
    let billId = null;
    try {
      billId = await makeBill(customerId);
      const { error: payErr } = await supabase.from("payments").insert({
        bill_id: billId,
        customer_id: customerId,
        amount: 5,
        payment_mode: "Cash",
        payment_date: IST_DATE(),
        idempotency_key: randomUUID(),
      });
      if (payErr) throw new Error(`payment insert failed: ${payErr.message}`);

      const { error } = await supabase.from("bills").delete().eq("id", billId);

      expect(error, "bill delete must be refused").toBeTruthy();
      expect(error.code).toBe("23503");
      expect(error.message).toMatch(/payments_bill_id_fkey/);
    } finally {
      if (billId) {
        await supabase.from("payments").delete().eq("bill_id", billId);
        await supabase.from("bills").delete().eq("id", billId);
      }
      await supabase.from("customers").delete().eq("id", customerId);
    }
  });
});
