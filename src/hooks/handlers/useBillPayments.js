import { useCallback, useRef } from "react";
import {
  mapAdjustmentFromApi,
  mapCreditNoteFromApi,
  mapPaymentToApi,
  callApi,
} from "../../lib/api.js";
import { getToday, generateKey } from "../../lib/utils.js";
import { useHelpers } from "./shared.js";

export function useBillPayments(state) {
  const {
    setBills,
    setAdjustments,
    setCreditNotes,
    bills,
    billMonth,
    form = {},
    modal = {},
    closeModal,
    refresh,
  } = state;
  const { showToast } = useHelpers(state);

  // Per-attempt idempotency key (AGENTS §14). Scoped to the FULL submit
  // signature — (billId, amount, mode, date, note): reused on a retry of the
  // SAME submit (network-blip recovery, so the `payments_idempotency_key`
  // UNIQUE guard deduplicates a successful-but-unacknowledged RPC instead of
  // double-charging), and re-minted as soon as any part of the attempt
  // changes. The old (billId, amount)-only scope replayed a key after the
  // operator corrected a typo'd mode/date/note: the RPC binds the key to
  // bill+amount, so it answered `idempotent: true` WITHOUT applying the
  // corrected payment while the UI reported success (audit 2026-11-28 CR-2).
  const paymentIdemRef = useRef(null); // { key, signature }
  const paymentSignature = useCallback(
    (billId, amount, mode, date, note) =>
      JSON.stringify([billId, Number(amount), mode, date, note || ""]),
    [],
  );
  const resolvePaymentKey = useCallback((signature) => {
    const cur = paymentIdemRef.current;
    if (cur && cur.signature === signature) return cur.key; // same attempt
    paymentIdemRef.current = { key: generateKey(), signature };
    return paymentIdemRef.current.key;
  }, []);

  const recordPayment = useCallback(
    async (billIdArg, amountArg) => {
      const billId = billIdArg || modal.data?.id || modal.data?.billId;
      const billData = modal.data || {};

      // FIX H8: Resolve defaults exactly as the UI displays them
      const pending = (billData.amount || 0) - (billData.paid || 0);
      const amount =
        amountArg !== undefined ? amountArg : (form.payAmt ?? pending);
      const mode = form.payMode ?? "Cash";
      const date = form.payDate ?? getToday();
      const note = form.payNote ?? "";

      if (!amount || Number(amount) <= 0) {
        showToast("Enter valid amount", "error");
        return;
      }

      // Snapshot what the operator saw before the write, so a failed submit
      // can be reconciled against the live bill instead of guessed.
      const beforePaid = Number(billData.paid) || 0;
      const idempotencyKey = resolvePaymentKey(
        paymentSignature(billId, amount, mode, date, note),
      );

      try {
        const payload = mapPaymentToApi(billId, amount, {
          mode,
          date,
          note,
          idempotencyKey,
        });

        const res = await callApi("recordPayment", payload);
        paymentIdemRef.current = null; // consume key — next submit mints a new one

        // Locally patch the bill (P1.3). Previously this issued a redundant
        // full-month `getBills` refetch that, on failure, produced both a
        // success and an error toast for one user action. The RPC returns the
        // updated bill — apply it in-place.
        const updated = res && res.bill;
        if (updated) {
          setBills((prev) =>
            prev.map((b) => (b.id === updated.id ? updated : b)),
          );
        }

        // FIX (2026-11-21 audit P2-6): the API layer no longer throws when
        // the post-RPC read fails — the payment HAS landed. One truthful
        // toast instead of a false "failed".
        if (res?.idempotent) {
          // This key was already applied. Saying "₹X recorded" again would
          // imply a second charge; state what actually happened.
          showToast(
            `₹${amount} was already recorded — no double charge.`,
            "success",
          );
        } else if (res?.refreshFailed) {
          showToast(
            `₹${amount} recorded — but reconciliation failed. Use Retry.`,
            "warning",
          );
        } else {
          showToast(`₹${amount} recorded`, "success");
        }
        if (closeModal) closeModal();
      } catch (e) {
        // CR-2 (audit 2026-11-28): a thrown call does NOT prove the RPC
        // didn't commit — a lost response after COMMIT used to surface
        // "failed" while the money was taken, and the next retry minted a
        // fresh key and double-charged. Re-read the month-scoped bills: if
        // amount_paid moved past the pre-submit snapshot the payment landed;
        // consume the key and report success. Otherwise KEEP the key so a
        // retry of this same attempt stays deduplicated server-side.
        let reconciled = null;
        try {
          const res = await callApi("getBills", { month: billMonth });
          reconciled = res.bills || [];
        } catch (reconcileErr) {
          // Offline/failed read: reconciliation is inconclusive, so the key is
          // kept and a retry stays server-side deduplicated.
          console.warn(
            "Payment submit failed and the reconcile read failed too:",
            reconcileErr?.message,
          );
        }
        if (reconciled) {
          const live = reconciled.find((b) => b.id === billId);
          if (live && Number(live.paid) > beforePaid) {
            paymentIdemRef.current = null;
            setBills(reconciled);
            showToast(
              `₹${amount} recorded — reconciled after a network error.`,
              "success",
            );
            if (closeModal) closeModal();
            return;
          }
        }
        showToast(
          `${e.message || "Payment failed"} — not recorded. Retry is safe.`,
          "error",
        );
      }
    },
    [
      setBills,
      form,
      modal,
      closeModal,
      showToast,
      billMonth,
      paymentSignature,
      resolvePaymentKey,
    ],
  );

  const saveAdjustment = useCallback(
    async (billIdArg, amountArg, reasonArg) => {
      // FIX H8: Apply fallbacks for adjustment form as well
      const amount = amountArg !== undefined ? amountArg : form.amount;
      const reason = reasonArg !== undefined ? reasonArg : form.reason;
      const customerId = form.custId || modal.data?.custId;
      const date = form.date || getToday();

      if (!customerId) {
        showToast("Customer ID is missing", "error");
        return;
      }
      if (!amount || Number(amount) === 0) {
        showToast("Enter valid amount", "error");
        return;
      }

      // Resolve the customer's bill for the viewed month so the adjustment
      // row carries a bill_id. Without this, `adjustments.bill_id` stays
      // NULL and the Apply button in More.jsx is permanently inert
      // (`if (!a.billId) return;`). The AdjustmentModal has no bill picker,
      // so the viewed month's bill is the canonical target.
      const bill = bills.find(
        (b) => b.custId === customerId && b.month === billMonth,
      );
      if (!bill) {
        showToast(
          `No ${billMonth} bill found for this customer — generate bills first, then add the adjustment.`,
          "error",
        );
        return;
      }

      try {
        const payload = {
          customerId,
          billId: bill.id,
          amount: Number(amount),
          reason,
          date,
        };
        await callApi("addAdjustment", payload);
        showToast("Added", "success");
        if (closeModal) closeModal();
        const res = await callApi("getAdjustments", {});
        setAdjustments((res.adjustments || []).map(mapAdjustmentFromApi));
      } catch (e) {
        showToast(e.message, "error");
      }
    },
    [bills, billMonth, setAdjustments, form, modal, closeModal, showToast],
  );

  const applyAdjustment = useCallback(
    async (adjustmentId, billId, version) => {
      // Mutation first — its failure is THE failure (single-toast rule §3).
      try {
        await callApi("applyAdjustment", { adjustmentId, billId, version });
      } catch (err) {
        showToast(err.message || "Failed to apply adjustment", "error");
        return;
      }
      // Refetch second — a failed READ after a successful APPLY gets one
      // truthful warning, not a green-then-red pair.
      try {
        const [adjRes, billRes] = await Promise.all([
          callApi("getAdjustments", {}),
          callApi("getBills", { month: billMonth }),
        ]);
        setAdjustments((adjRes.adjustments || []).map(mapAdjustmentFromApi));
        setBills(billRes.bills || []);
      } catch {
        showToast(
          "Adjustment applied — but the list refresh failed. Use Retry.",
          "warning",
        );
        return;
      }
      showToast("Adjustment applied", "success");
    },
    [showToast, setAdjustments, setBills, billMonth],
  );

  const applyCreditNote = useCallback(
    async (creditNoteId, billId, version) => {
      try {
        await callApi("applyCreditNote", { creditNoteId, billId, version });
      } catch (err) {
        showToast(err.message || "Failed to apply credit note", "error");
        return;
      }
      try {
        const [cnRes, billRes] = await Promise.all([
          callApi("getCreditNotes", {}),
          callApi("getBills", { month: billMonth }),
        ]);
        // Refresh BOTH sides: the note (applied flag/version) and the bill
        // (amount_paid/status). Previously the fetched credit notes were
        // discarded, so the list kept showing a stale unapplied note.
        setCreditNotes((cnRes.creditNotes || []).map(mapCreditNoteFromApi));
        setBills(billRes.bills || []);
      } catch {
        showToast(
          "Credit note applied — but the list refresh failed. Use Retry.",
          "warning",
        );
        return;
      }
      showToast("Credit note applied", "success");
    },
    [showToast, setCreditNotes, setBills, billMonth],
  );

  const addCreditNote = useCallback(
    async (data) => {
      if (!data.custId && !data.customerId) {
        showToast("Please select a customer for the credit note", "error");
        return;
      }
      if (!data.amount || Number(data.amount) <= 0) {
        showToast("Please enter a valid amount", "error");
        return;
      }
      if (!data.reason || !data.reason.trim()) {
        showToast("Please enter a reason", "error");
        return;
      }

      // FIX (2026-11-21 audit — AI-L H1/M6): default the date (the modal has
      // no date field, so `data.date` was undefined → a NULL column) and
      // resolve the VIEWED month's bill so the note is appliable from the
      // More page. Issuing without a bill is still allowed — the note is
      // standalone credit for the next cycle until it is applied.
      const customerId = data.custId || data.customerId;
      const date = data.date || getToday();
      const targetBill = bills.find(
        (b) => b.custId === customerId && b.month === billMonth,
      );
      const payload = {
        ...data,
        date,
        billId: data.billId || targetBill?.id || null,
      };

      try {
        await callApi("addCreditNote", payload);
        showToast("Credit note issued", "success");
        if (closeModal) closeModal();
        if (refresh) refresh();
      } catch (err) {
        showToast(err.message || "Failed to issue credit note", "error");
      }
    },
    [showToast, closeModal, refresh, bills, billMonth],
  );

  return {
    recordPayment,
    saveAdjustment,
    applyAdjustment,
    addCreditNote,
    applyCreditNote,
  };
}
