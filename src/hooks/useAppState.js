import { useState, useMemo, useEffect, useRef, useCallback } from "react";

import { getToday } from "../lib/utils.js";
import { useEntityStore, useFilterState } from "./useEntityStore.js";
import { useAppDerived } from "./useAppDerived.js";

function clampedToday() {
  return getToday();
}

function clampedMonth() {
  return getToday().substring(0, 7);
}

// FIX (audit 2026-07-15): bump a counter on visibility/focus + every 60s so
// the app notices midnight rollover. Without this, a phone left open past
// midnight shows "yesterday" as today and filters by yesterday's logs.
function useDayTick() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    document.addEventListener("visibilitychange", bump);
    window.addEventListener("focus", bump);
    const id = setInterval(bump, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", bump);
      window.removeEventListener("focus", bump);
      clearInterval(id);
    };
  }, []);
  return tick;
}

function useAppUi() {
  const [tab, setTab] = useState("dashboard");
  const [toast, setToast] = useState(null);
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState({});
  const [billMonth, setBillMonth] = useState(clampedMonth);
  const [logDate, setLogDate] = useState(clampedToday);

  const setF = useCallback(
    (k) => (e) => setForm((p) => ({ ...p, [k]: e.target.value })),
    [],
  );

  // ✅ Fix U2: Track timer ID to clear on unmount and prevent leaks
  const toastIdRef = useRef(0);
  const toastTimerRef = useRef(null);

  const toast$ = useCallback((msg, type = "info") => {
    const id = ++toastIdRef.current;

    // ✅ Stop the timer if a new toast replaces the old one
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }

    setToast({ id, msg, type });

    // Schedule the new timeout and store its ID
    toastTimerRef.current = setTimeout(() => {
      setToast((curr) => (curr && curr.id === id ? null : curr));
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  // ✅ Clear timer on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const openModal = useCallback((type, data = {}) => {
    setModal({ type, data });
    setForm(data);
  }, []);

  const closeModal = useCallback(() => {
    setModal(null);
    setForm({});
  }, []);

  return {
    tab,
    setTab,
    toast,
    setToast,
    modal,
    form,
    setForm,
    billMonth,
    setBillMonth,
    logDate,
    setLogDate,
    setF,
    toast$,
    openModal,
    closeModal,
  };
}

export function useAppState(auth) {
  const dayTick = useDayTick();
  const ui = useAppUi();
  const filters = useFilterState();
  // Imports page "By day" view: the day whose stock card is shown (null in
  // month/range modes). Derived here — the composition root owns the wiring
  // between the filter state and the entity store's date-dependent fetch
  // group (rule §2).
  const importDay =
    filters.impFilter.mode === "day" ? filters.impFilter.day || null : null;
  // today must be declared BEFORE the store call — the store needs it to
  // keep the Dashboard's dedicated todayLogs snapshot fresh (rule §2:
  // never reference a hook result before its declaration).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const today = useMemo(() => clampedToday(), [dayTick]);
  const entity = useEntityStore(
    auth?.userId,
    ui.logDate,
    ui.billMonth,
    importDay,
    today,
  );

  // FIX (audit 2026-07-25, UX): the previous effect reset `ui.logDate` /
  // `ui.billMonth` forward to today every minute when dayTick bumped the
  // `today` memo. This silently clobbered an operator's deliberately-selected
  // historical date (e.g. adding yesterday's skips) within 60s of picking it.
  // There is no business rule that requires this — the date pickers already
  // default to today on initial mount, and navigation backwards is an
  // intentional operator action. The clamp has been removed entirely.

  const derived = useAppDerived({
    ...entity,
    ...filters,
    logDate: ui.logDate,
    today,
  });

  return { today, ...entity, ...filters, ...ui, ...derived };
}
