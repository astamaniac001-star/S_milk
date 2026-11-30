// lib/api/imports.js — milk_imports CRUD + brands + daily inventory.
// `confirmMilkImport` and `deleteMilkImport` go through new SECURITY DEFINER
// RPCs (rule §5 — OCC must verify exactly one row affected).

import {
  supabase,
  toNum,
  getToday,
  must,
  updateWithVersion,
  AuthzError,
} from "./shared.js";

const mapRpcErr = (rpcError) => {
  if (!rpcError) return null;
  if (rpcError.message.includes("CONFLICT")) {
    const e = new Error(
      "This import was modified elsewhere. Please refresh and try again.",
    );
    e.code = "CONFLICT";
    return e;
  }
  if (rpcError.message.includes("NOT_FOUND")) {
    const e = new Error("Import not found. It may already be deleted.");
    e.code = "NOT_FOUND";
    return e;
  }
  if (rpcError.message.includes("Unauthorized")) {
    return new AuthzError(rpcError.message);
  }
  return null;
};

// Bound the list read (audit 2026-11-28 — AI-S 2.3): the previous query
// downloaded the ENTIRE import history on every login. PostgREST caps rows
// server-side anyway (default 1000), but silently: the caller could never
// tell truncation from "that's all the data". Request a count in the same
// round-trip and flag truncation so the store can surface it in the
// loadErrors banner instead of the month picker quietly losing months.
const IMPORTS_LIMIT = 2000;

export async function getMilkImports(/* payload */) {
  const { data, count, error } = await supabase
    .from("milk_imports")
    .select("*", { count: "exact" })
    .order("date", { ascending: false })
    .limit(IMPORTS_LIMIT);
  must(error);
  return {
    imports: data || [],
    truncated: Number(count) > (data || []).length,
  };
}

export async function addMilkImport(payload) {
  const qty = toNum(payload.quantity);
  const rate = toNum(payload.ratePerLiter);
  const calculatedTotal = qty * rate;

  const { data, error } = await supabase
    .from("milk_imports")
    .insert([
      {
        brand_name: payload.brandName,
        // Brand-aware imports (audit 2026-11-28): the FK column existed but
        // was never written — brand was free text only, so brand×type stock
        // and pricing resolution couldn't use it.
        brand_id: payload.brandId || null,
        milk_type: payload.milkType,
        quantity: qty,
        rate_per_liter: rate,
        total_cost: calculatedTotal,
        supplier_name: payload.supplierName,
        invoice_number: payload.invoiceNumber || null,
        date: payload.date,
      },
    ])
    .select()
    .single();
  must(error);
  return { importId: data.id };
}

export async function updateMilkImport(payload) {
  const qty = toNum(payload.quantity);
  const rate = toNum(payload.ratePerLiter);
  const calculatedTotal = qty * rate;
  const data = await updateWithVersion(
    "milk_imports",
    payload.id,
    payload.expectedVersion ?? payload.version,
    {
      brand_name: payload.brandName,
      brand_id: payload.brandId || null,
      milk_type: payload.milkType,
      quantity: qty,
      rate_per_liter: rate,
      total_cost: calculatedTotal,
      supplier_name: payload.supplierName,
      invoice_number: payload.invoiceNumber || null,
      date: payload.date,
    },
  );
  return { importId: data.id, newVersion: data.version };
}

export async function confirmMilkImport(payload) {
  const { importId, version } = payload;
  if (!importId) throw new Error("importId is required");
  if (version === undefined)
    throw new Error("import version is required for OCC");

  const { data: rpcResult, error: rpcError } = await supabase.rpc(
    "confirm_milk_import_rpc",
    { p_import_id: importId, p_expected_version: toNum(version) },
  );
  const mapped = mapRpcErr(rpcError);
  if (mapped) throw mapped;

  return {
    importId,
    status: rpcResult?.status || "Confirmed",
    newVersion: rpcResult?.newVersion,
    idempotent: rpcResult?.idempotent || false,
  };
}

export async function deleteMilkImport(payload) {
  const { importId, version } = payload;
  if (!importId) throw new Error("importId is required");
  if (version === undefined)
    throw new Error("import version is required for OCC");

  const { error: rpcError } = await supabase.rpc("delete_milk_import_rpc", {
    p_import_id: importId,
    p_expected_version: toNum(version),
  });
  const mapped = mapRpcErr(rpcError);
  if (mapped) throw mapped;

  return { importId, deleted: true };
}

export async function getBrands(/* payload */) {
  // FK-embed brand_rates so each brand carries its per-milk-type selling
  // rates (mapBrandFromApi maps the embed into brand.rates).
  const { data, error } = await supabase
    .from("milk_brands")
    .select("*, brand_rates(milk_type, rate_per_liter)")
    .order("brand_name");
  must(error);
  return { brands: data || [] };
}

// Atomic brand + rates save (insert or edit) — rule §14: brand and its rate
// rows must land together or not at all, otherwise billing hits a half-
// configured brand. Delegated to save_brand_rpc (SECURITY DEFINER,
// operator-guarded). Returns { brandId, rates }.
export async function saveBrand(payload) {
  const { data: rpcResult, error: rpcError } = await supabase.rpc(
    "save_brand_rpc",
    { p_brand: payload.brand, p_rates: payload.rates },
  );
  if (rpcError) {
    if (rpcError.message.includes("Unauthorized")) {
      throw new AuthzError(rpcError.message);
    }
    if (rpcError.message.includes("BAD_REQUEST")) {
      throw new Error(rpcError.message.replace(/^BAD_REQUEST:\s*/, ""));
    }
    if (rpcError.message.includes("duplicate key")) {
      throw new Error("This brand already has a rate for this milk type");
    }
    if (rpcError.message.includes("duplicate milk type")) {
      throw new Error("This brand already has a rate for this milk type");
    }
    throw rpcError;
  }
  return {
    brandId: rpcResult?.brandId,
    // save_brand_rpc returns the number of rate rows written (not an array)
    // — named ratesCount so the shape can't be mistaken for the rates list.
    ratesCount: toNum(rpcResult?.rates) || 0,
  };
}

export async function getDailyInventory(payload) {
  const date = payload.date || getToday();
  const [impRes, logRes] = await Promise.all([
    // Confirmed-only imports (operator decision 2026-11-10): a Draft import
    // is not verified stock yet and must not inflate the Remaining number.
    supabase
      .from("milk_imports")
      .select("quantity")
      .eq("date", date)
      .eq("status", "Confirmed"),
    supabase.from("daily_logs").select("qty, delivered").eq("date", date),
  ]);
  must(impRes.error);
  must(logRes.error);
  const totalImported = (impRes.data || []).reduce(
    (s, i) => s + toNum(i.quantity),
    0,
  );
  const totalDelivered = (logRes.data || [])
    .filter((l) => l.delivered)
    .reduce((s, l) => s + toNum(l.qty), 0);
  const rawRemaining = totalImported - totalDelivered;
  return {
    date,
    totalImported,
    totalDelivered,
    remaining: Math.max(0, rawRemaining),
    shortage: rawRemaining < 0 ? Math.abs(rawRemaining) : 0,
  };
}
