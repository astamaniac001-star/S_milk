// src/lib/api/billing.test.js — the payment read path's contract.
//
// Pinned here because this file is on the money path and was at ~13%
// coverage: the RPC response now carries the updated bill (2026-11-28), and
// the round-trip/fallback/refreshFailed branches must not regress into either
// an extra read or a false "payment failed".

import { describe, it, expect, vi, beforeEach } from "vitest";
import { callApi } from "../api.js";
import { supabase } from "../supabaseClient.js";

vi.mock("../supabaseClient.js", () => ({
  supabase: {
    from: vi.fn(),
    rpc: vi.fn(),
    auth: { signInWithPassword: vi.fn(), updateUser: vi.fn() },
  },
}));

function selectChain(row) {
  const c = {};
  for (const m of ["select", "eq", "order", "limit", "neq", "single", "maybeSingle"]) {
    c[m] = vi.fn(() => c);
  }
  c.single = vi.fn(async () => ({ data: row, error: null }));
  c.then = vi.fn((resolve) => resolve({ data: row, error: null }));
  return c;
}

describe("getBills", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns an empty list when the payload is null instead of throwing", async () => {
    // Must-resolve-to-data (|| []) rather than .map on null: a null payload is
    // not an error, and must(error) only gates the error path.
    supabase.from.mockImplementationOnce(() => selectChain(null));
    const res = await callApi("getBills", { month: "2026-11" });
    expect(res.bills).toEqual([]);
  });

  it("maps bills to UI shape exactly once (id/custId/month/amount/paid/status)", async () => {
    supabase.from.mockImplementationOnce(() =>
      selectChain([
        {
          id: "B1",
          customer_id: "C1",
          month: "2026-11",
          amount: 100,
          amount_paid: 25,
          status: "Partial",
          locked: false,
          version: 2,
        },
      ]),
    );
    const res = await callApi("getBills", { month: "2026-11" });
    expect(res.bills).toEqual([
      {
        id: "B1",
        custId: "C1",
        month: "2026-11",
        amount: 100,
        paid: 25,
        status: "Partial",
        locked: false,
        version: 2,
      },
    ]);
  });
});

describe("recordPayment", () => {
  beforeEach(() => vi.clearAllMocks());

  it("consumes the RPC-returned bill without a second read", async () => {
    supabase.rpc.mockResolvedValue({
      data: {
        success: true,
        idempotent: false,
        bill: {
          id: "B1",
          customer_id: "C1",
          month: "2026-11",
          amount: 100,
          amount_paid: 75,
          status: "Partial",
          locked: false,
          version: 2,
        },
      },
      error: null,
    });

    const res = await callApi("recordPayment", {
      billId: "B1",
      amount: 50,
      mode: "Cash",
      date: "2026-11-28",
      note: "",
      idempotencyKey: "00000000-0000-4000-8000-000000000000",
    });

    expect(res.amountPaid).toBe(75);
    expect(res.status).toBe("Partial");
    expect(res.idempotent).toBe(false);
    expect(res.refreshFailed).toBe(false);
    expect(res.bill.paid).toBe(75);
    // THE POINT: no follow-up SELECT on bills.
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("falls back to a read when the RPC has no bill, and flags a failed read", async () => {
    supabase.rpc.mockResolvedValue({ data: { success: true }, error: null });
    supabase.from.mockImplementationOnce(() => {
      const c = {};
      c.select = vi.fn(() => c);
      c.eq = vi.fn(() => c);
      c.single = vi.fn(async () => ({ data: null, error: new Error("offline") }));
      return c;
    });

    const res = await callApi("recordPayment", {
      billId: "B1",
      amount: 50,
      mode: "Cash",
      date: "2026-11-28",
      note: "",
      idempotencyKey: "00000000-0000-4000-8000-000000000000",
    });

    expect(res.bill).toBeNull();
    expect(res.refreshFailed).toBe(true);
    expect(supabase.from).toHaveBeenCalledTimes(1);
  });

  it("maps an idempotent replay through untouched", async () => {
    supabase.rpc.mockResolvedValue({
      data: { success: true, idempotent: true, bill: { id: "B1", amount: 100, amount_paid: 50 } },
      error: null,
    });
    const res = await callApi("recordPayment", {
      billId: "B1",
      amount: 50,
      mode: "Cash",
      date: "2026-11-28",
      note: "",
      idempotencyKey: "00000000-0000-4000-8000-000000000000",
    });
    expect(res.idempotent).toBe(true);
  });

  it("reports a locked bill as LOCKED, not a raw RPC error", async () => {
    supabase.rpc.mockResolvedValue({
      data: null,
      error: Object.assign(new Error("This bill is locked."), { message: "locked" }),
    });
    await expect(
      callApi("recordPayment", {
        billId: "B1",
        amount: 50,
        mode: "Cash",
        date: "2026-11-28",
        note: "",
        idempotencyKey: "00000000-0000-4000-8000-000000000000",
      }),
    ).rejects.toMatchObject({ code: "LOCKED" });
  });

  it("maps the overpay guard to OVERPAY", async () => {
    supabase.rpc.mockResolvedValue({
      data: null,
      error: Object.assign(
        new Error("Payment exceeds pending amount (0)."),
        { message: "Payment exceeds pending amount (0)." },
      ),
    });
    await expect(
      callApi("recordPayment", {
        billId: "B1",
        amount: 50,
        mode: "Cash",
        date: "2026-11-28",
        note: "",
        idempotencyKey: "00000000-0000-4000-8000-000000000000",
      }),
    ).rejects.toMatchObject({ code: "OVERPAY" });
  });

  it("maps a raw chk_bills_paid_lte_amount violation to OVERPAY", async () => {
    supabase.rpc.mockResolvedValue({
      data: null,
      error: Object.assign(new Error("chk_bills_paid_lte_amount violated"), {
        code: "23514",
        message: "new row for relation \"bills\" violates check constraint \"chk_bills_paid_lte_amount\"",
      }),
    });
    await expect(
      callApi("recordPayment", {
        billId: "B1",
        amount: 50,
        mode: "Cash",
        date: "2026-11-28",
        note: "",
        idempotencyKey: "00000000-0000-4000-8000-000000000000",
      }),
    ).rejects.toMatchObject({ code: "OVERPAY" });
  });
});