import { describe, it, expect, vi } from "vitest";
import { useAppHandlers } from "./useAppHandlers";
import { renderHook, act } from "@testing-library/react";

// ✅ FIXED: Added the missing mapping functions to the mock!
// The allowed-action list is DERIVED from lib/api's real DISPATCH table via
// `getDispatchActionNames()` (audit 2026-11-28 — the hand-maintained copy
// here had drifted: it listed addMilkBrand / eraseAllData / verifyPIN, which
// do not exist, and missed saveBrand / endPausePeriod / getPauses /
// getSubscriptionHistory, so new handler paths were silently untested).
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual("../lib/api");
  const registeredActions = actual.getDispatchActionNames();
  const callApi = vi.fn(async (action, payload) => {
    if (!registeredActions.includes(action)) {
      console.warn(`Mock callApi called with unknown action: ${action}`);
      return {
        success: false,
        error: { code: "UNKNOWN_ACTION", message: `Unknown action: ${action}` },
      };
    }

    switch (action) {
      case "addCustomer":
        return {
          success: true,
          data: { customerId: payload.idempotencyKey ? "C-MOCK" : "C-TEST123" },
        };
      case "updateCustomer":
        return {
          success: true,
          data: {
            customerId: payload.customerId,
            newVersion: (payload.expectedVersion || 1) + 1,
          },
        };
      case "getCustomers":
        return { success: true, data: { customers: [], total: 0, hasMore: false } };
      case "addAdjustment":
        return { success: true, data: { adjustmentId: "ADJ-MOCK123" } };
      case "recordPayment":
        return {
          billId: "B1",
          amountPaid: 100,
          status: "Partial",
          bill: { id: "B1", amount: 200, paid: 100, status: "Partial", version: 2 },
          idempotent: false,
        };
      case "getBills":
        // getBills pre-maps to UI shape (AGENTS §4) — the handler reads the
        // top-level key, so the mock must return the same shape.
        return {
          bills: [{ id: "B1", amount: 200, paid: 100, status: "Partial" }],
        };
      case "getAdjustments":
        return { success: true, data: { adjustments: [] } };
      default:
        return { success: true, data: {} };
    }
  });

  return {
    callApi,
    // Kept so tests can assert parity with the real table if needed.
    getDispatchActionNames: actual.getDispatchActionNames,
    // ✅ ADDED: Mock the mapping functions so they don't throw "undefined is not a function"
    mapPaymentToApi: vi.fn((billId, amount, meta = {}) => ({
      billId,
      amount: Number(amount),
      mode: meta.mode,
      date: meta.date,
      note: meta.note,
    })),
    mapBillFromApi: vi.fn((bill) => bill),
    mapAdjustmentFromApi: vi.fn((adj) => adj),
  };
});

// Regression (2026-11-28): a handler hook read `modal.data` while
// destructuring / building a dependency array. `useAppUi` seeds modal as
// NULL (not undefined), so a `{ modal = {} }` default never applies and the
// app crashed on first render for every signed-in operator. The hooks must
// tolerate a null modal — the closed-dialog state is the common case.
describe("useAppHandlers - closed-dialog state", () => {
  it("builds every handler when modal and form are null/empty", () => {
    expect(() =>
      createMockHandlers({ modal: null, form: null }),
    ).not.toThrow();
    const handlers = createMockHandlers({ modal: null, form: null });
    expect(typeof handlers.recordPayment).toBe("function");
    expect(typeof handlers.saveImport).toBe("function");
    expect(typeof handlers.endPause).toBe("function");
    expect(typeof handlers.saveBrand).toBe("function");
  });
});

function createMockHandlers(overrides = {}) {
  const defaults = {
    bills: [],
    setBills: vi.fn(),
    form: {},
    modal: {},
    toast$: vi.fn(),
    closeModal: vi.fn(),
    customers: [],
    setCustomers: vi.fn(),
    setImports: vi.fn(),
    setLogs: vi.fn(),
    setAdjustments: vi.fn(),
    setPauses: vi.fn(),
    setBrands: vi.fn(),
    setSubscriptions: vi.fn(),
    setQueue: vi.fn(),
    today: "2025-01-15",
    billMonth: "2025-01",
    activeC: [],
    fetchLogs: vi.fn(),
    refresh: vi.fn(),
  };

  const { result } = renderHook(() =>
    useAppHandlers({ ...defaults, ...overrides }),
  );
  return result.current;
}

describe("useAppHandlers - recordPayment", () => {
  it("validates payment amount and updates bill", async () => {
    const setBills = vi.fn();
    const toast$ = vi.fn();
    const closeModal = vi.fn();

    const handlers = createMockHandlers({
      bills: [{ id: "B1", paid: 0, amount: 200 }],
      setBills,
      form: { payAmt: "100", payMode: "Cash" },
      modal: { data: { id: "B1" } },
      toast$,
      closeModal,
    });

    await act(async () => {
      await handlers.recordPayment();
    });

    expect(setBills).toHaveBeenCalled();
    expect(toast$).toHaveBeenCalledWith("₹100 recorded", "success");
    expect(closeModal).toHaveBeenCalled();
  });

  it("rejects invalid payment amount", async () => {
    const toast$ = vi.fn();

    const handlers = createMockHandlers({
      form: { payAmt: "0" },
      toast$,
    });

    await act(async () => {
      await handlers.recordPayment();
    });

    expect(toast$).toHaveBeenCalledWith("Enter valid amount", "error");
  });

  // CR-2 (audit 2026-11-28): a thrown call does NOT prove the RPC didn't
  // commit. The first test proves the truth-telling replay path; the second
  // proves the reconcile path; the third proves the honest failure path.
  it("does not claim a fresh charge when the RPC reports a replay", async () => {
    const { callApi } = await import("../lib/api");
    callApi.mockImplementationOnce(async (action) =>
      action === "recordPayment"
        ? {
            billId: "B1",
            amountPaid: 100,
            status: "Partial",
            bill: { id: "B1", amount: 200, paid: 100, status: "Partial", version: 2 },
            idempotent: true,
          }
        : {},
    );

    const toast$ = vi.fn();
    const handlers = createMockHandlers({
      bills: [{ id: "B1", paid: 0, amount: 200 }],
      form: { payAmt: "100", payMode: "Cash" },
      modal: { data: { id: "B1" } },
      toast$,
    });

    await act(async () => {
      await handlers.recordPayment();
    });

    expect(toast$).toHaveBeenCalledWith(
      expect.stringContaining("already recorded"),
      "success",
    );
  });

  it("reconciles a failed submit against the live bill instead of failing", async () => {
    const { callApi } = await import("../lib/api");
    // The RPC call rejects (lost response after COMMIT is indistinguishable
    // from a transport failure at this layer).
    callApi.mockImplementationOnce(async () => {
      throw new Error("Network down");
    });

    const setBills = vi.fn();
    const toast$ = vi.fn();
    const handlers = createMockHandlers({
      bills: [{ id: "B1", paid: 0, amount: 200 }],
      setBills,
      form: { payAmt: "100", payMode: "Cash" },
      modal: { data: { id: "B1", paid: 0 } },
      toast$,
    });

    await act(async () => {
      await handlers.recordPayment();
    });

    // The reconcile read (mocked getBills) reports paid 100 > snapshot 0, so
    // the payment landed — success, and the store is patched from the bill.
    expect(toast$).toHaveBeenCalledWith(
      expect.stringContaining("reconciled"),
      "success",
    );
    expect(setBills).toHaveBeenCalled();
  });

  it("keeps an honest failure when the reconcile shows no payment landed", async () => {
    const { callApi } = await import("../lib/api");
    callApi
      .mockImplementationOnce(async (action) => {
        if (action === "recordPayment")
          throw new Error("Payment exceeds pending amount");
        return { success: true, data: {} };
      })
      // The reconcile read finds NO bill with a higher paid amount.
      .mockImplementationOnce(async () => ({ bills: [] }));

    const toast$ = vi.fn();
    const handlers = createMockHandlers({
      bills: [],
      form: { payAmt: "100", payMode: "Cash" },
      modal: { data: { id: "B1", paid: 0 } },
      toast$,
    });

    await act(async () => {
      await handlers.recordPayment();
    });

    expect(toast$).toHaveBeenCalledWith(
      expect.stringContaining("Retry is safe"),
      "error",
    );
  });
});

describe("useAppHandlers - saveAdjustment", () => {
  it("validates and creates adjustment with the resolved month bill", async () => {
    const setAdjustments = vi.fn();
    const toast$ = vi.fn();
    const closeModal = vi.fn();

    const handlers = createMockHandlers({
      setAdjustments,
      form: { custId: "C1", amount: "50", reason: "Quality issue" },
      customers: [{ id: "C1", name: "Ramesh" }],
      bills: [{ id: "BILL-1", custId: "C1", month: "2025-01" }],
      toast$,
      closeModal,
    });

    await act(async () => {
      await handlers.saveAdjustment();
    });

    // The adjustment payload must carry the resolved bill id — without it
    // adjustments.bill_id stays NULL and the Apply button never fires.
    const { callApi } = await import("../lib/api");
    const adjPayload = callApi.mock.calls.find(
      ([action]) => action === "addAdjustment",
    )?.[1];
    expect(adjPayload?.billId).toBe("BILL-1");
    expect(setAdjustments).toHaveBeenCalled();
    expect(toast$).toHaveBeenCalledWith("Added", "success");
    expect(closeModal).toHaveBeenCalled();
  });

  it("rejects an adjustment when no bill exists for the viewed month", async () => {
    const toast$ = vi.fn();

    const handlers = createMockHandlers({
      form: { custId: "C1", amount: "50", reason: "Quality issue" },
      bills: [],
      toast$,
    });

    await act(async () => {
      await handlers.saveAdjustment();
    });

    expect(toast$).toHaveBeenCalledWith(
      expect.stringContaining("No 2025-01 bill found"),
      "error",
    );
  });

  it("rejects incomplete adjustment data", async () => {
    const toast$ = vi.fn();

    const handlers = createMockHandlers({
      form: { custId: "", amount: "", reason: "" },
      toast$,
    });

    await act(async () => {
      await handlers.saveAdjustment();
    });
    expect(toast$).toHaveBeenCalledWith("Customer ID is missing", "error");
  });
});
