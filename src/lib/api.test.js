// src/lib/api.test.js — the dispatcher's own contract (rule §1) + the
// money-path error mapping that lives in api.js (not a domain module).
//
// `getDispatchActionNames` exists for the suites here and in
// hooks/useAppHandlers.test.js: the registered-action set is asserted rather
// than hand-maintained in copies that drift (audit 2026-11-28).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { callApi, getDispatchActionNames } from "./api.js";
import { supabase } from "./supabaseClient.js";

// Mock Supabase. NOTE: the factory is inlined directly into vi.fn() to avoid
// Vitest hoisting issues (ReferenceError: Cannot access 'x' before init).
vi.mock("./supabaseClient.js", () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      insert: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({
        data: { id: "1", amount: 100, amount_paid: 50, locked: false, version: 1 },
        error: null,
      }),
    })),
    rpc: vi.fn(),
  },
}));

describe("callApi dispatch table", () => {
  it("registers every action as a string with no duplicates", () => {
    const actions = getDispatchActionNames();
    expect(Array.isArray(actions)).toBe(true);
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((a) => typeof a === "string" && a.length > 0)).toBe(
      true,
    );
    expect(new Set(actions).size).toBe(actions.length);
  });

  it("covers the actions every page and handler relies on", () => {
    const actions = getDispatchActionNames();
    for (const required of [
      "getCustomers",
      "getSubscriptions",
      "getDailyLogs",
      "getBills",
      "recordPayment",
      "generateMonthBill",
      "bulkUpsertLogs",
      "addAdHocLog",
      "saveBrand",
      "getDailyInventory",
      "getPauses",
      // Closed the open-pause hole (2026-11-28) — an open pause used to hide a
      // customer from daily-log generation with no way to end it.
      "endPausePeriod",
    ]) {
      expect(actions).toContain(required);
    }
  });

  it("throws on an unregistered action instead of succeeding silently", async () => {
    await expect(callApi("eraseAllData")).rejects.toThrow(
      "Unknown action: eraseAllData",
    );
  });
});

describe("api.js - Money Paths", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("recordPayment", () => {
    it("should throw OVERPAY error if payment exceeds pending amount", async () => {
      // Mock the RPC to return the exact error message the DB throws
      vi.mocked(supabase.rpc).mockResolvedValue({
        data: null,
        error: {
          message:
            "Payment exceeds pending amount (50.00). Use a credit note for advance payment.",
        },
      });

      await expect(
        callApi("recordPayment", {
          billId: "1",
          amount: 60,
          idempotencyKey: "test-key",
        }),
      ).rejects.toThrow("exceeds pending");
    });

    it("should throw CONFLICT error if version mismatches (double-tab protection)", async () => {
      // Mock the RPC to return a locked/conflict error
      vi.mocked(supabase.rpc).mockResolvedValue({
        data: null,
        error: {
          message:
            "CONFLICT: This bill was modified by another tab. Please refresh.",
        },
      });

      await expect(
        callApi("recordPayment", {
          billId: "1",
          amount: 50,
          idempotencyKey: "test-key-2",
        }),
      ).rejects.toThrow("CONFLICT");
    });
  });
});