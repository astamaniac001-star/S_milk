import { useMemo, useCallback } from "react";
import { mapImportToApi, mapImportFromApi, callApi } from "../../lib/api.js";
import {
  validateImportForm,
  findDuplicateInvoice,
} from "../../lib/validation.js";
import { getToday } from "../../lib/utils.js";
import { useHelpers } from "./shared.js";

export function useImportHandlers(state) {
  const {
    setImports,
    brands = [],
    imports = [],
    modal = {},
    form = {},
  } = state;
  const { handleFormAction, saveWithValidation, showToast } = useHelpers(state);

  const importHandlers = useMemo(
    () => ({
      addMilkImport: async (formArg) =>
        handleFormAction(
          "addMilkImport",
          formArg,
          "Import added",
          mapImportToApi,
          "getMilkImports",
          setImports,
          mapImportFromApi,
          "imports",
        ),
      updateMilkImport: async (formArg) =>
        handleFormAction(
          "updateMilkImport",
          formArg,
          "Import updated",
          mapImportToApi,
          "getMilkImports",
          setImports,
          mapImportFromApi,
          "imports",
        ),
    }),
    [setImports, handleFormAction],
  );

  // Resolve the brand NAME the modal select stores into the brand id that
  // milk_imports.brand_id expects (audit 2026-11-28 — the column existed but
  // was never written, so brand×type stock and pricing could not use it).
  // Known name → id; unknown/blank name → the row's existing id when editing,
  // else NULL (legacy free-text row, which the pricing fallback still covers).
  const resolveBrandId = useCallback(
    (brandName, currentId) => {
      const name = String(brandName || "").trim();
      if (!name) return currentId ?? null;
      const match = brands.find((b) => b.name === name);
      return match ? match.id : (currentId ?? null);
    },
    [brands],
  );

  const saveImport = useCallback(
    (formArg) => {
      const f = formArg || form;
      const withBrand = {
        ...f,
        // `modal` is null whenever no dialog is open (useAppUi seeds it as
        // null), so the edit-target read must stay optional-chained — and must
        // not appear in the dep array without it (a render-time crash).
        brandId: f.brandId ?? resolveBrandId(f.brand, modal?.data?.brandId),
      };

      // Supplier invoices are unique per supplier in the DB
      // (uniq_milk_imports_supplier_invoice). Catch it before the write so the
      // operator gets a useful message instead of a raw 23505 toast.
      const editId = f.id ?? modal?.data?.id;
      const duplicate = findDuplicateInvoice(imports, withBrand, editId);
      if (duplicate) {
        const invoice = String(withBrand.invoiceNumber || "").trim();
        const supplier = String(withBrand.supplier || "").trim();
        showToast(
          `Invoice ${invoice} is already recorded${supplier ? ` for ${supplier}` : ""}`,
          "error",
        );
        return;
      }

      if (!f.date) {
        return saveWithValidation(
          { ...withBrand, date: getToday() },
          validateImportForm,
          importHandlers,
          "MilkImport",
        );
      }
      return saveWithValidation(
        withBrand,
        validateImportForm,
        importHandlers,
        "MilkImport",
      );
    },
    [
      saveWithValidation,
      importHandlers,
      form,
      resolveBrandId,
      modal?.data,
      imports,
      showToast,
    ],
  );

  // src/hooks/handlers/useImportHandlers.js

  const handleImportAction = useCallback(
    async (action, importId, successMsg, fallbackErrMsg) => {
      // Mutation first (single-toast rule §3 — the old code toasted success
      // before the refetch, so a failed read produced a green-then-red pair).
      let imp = state.imports?.find((i) => i.id === importId);

      // If the import isn't in the in-memory list (race: list refresh
      // hasn't landed yet), try one refetch before bailing. Without the
      // version, confirm/delete RPCs throw "version is required for OCC"
      // and the row silently stays in its prior state.
      if (!imp) {
        try {
          const res = await callApi("getMilkImports", {});
          const fresh = (res.imports || []).map(mapImportFromApi);
          setImports(fresh);
          imp = fresh.find((i) => i.id === importId);
        } catch (err) {
          showToast(err.message || fallbackErrMsg, "error");
          return;
        }
      }

      const payload = { importId };

      // Attach version if it exists (crucial for OCC)
      if (imp && imp.version !== undefined) {
        payload.version = imp.version;
      }

      // ✅ Call the API ONLY ONCE with the versioned payload
      try {
        await callApi(action, payload);
      } catch (err) {
        showToast(err.message || fallbackErrMsg, "error");
        return;
      }
      try {
        const res = await callApi("getMilkImports", {});
        setImports((res.imports || []).map(mapImportFromApi));
      } catch {
        showToast(
          "Import updated — but the list refresh failed. Use Retry.",
          "warning",
        );
        return;
      }
      showToast(successMsg, "success");
    },
    [state.imports, showToast, setImports],
  );

  const confirmMilkImport = useCallback(
    async (importId) =>
      handleImportAction(
        "confirmMilkImport",
        importId,
        "Import confirmed",
        "Failed to confirm import",
      ),
    [handleImportAction],
  );

  const deleteMilkImport = useCallback(
    async (id, version) => {
      try {
        await callApi("deleteMilkImport", { importId: id, version });
      } catch (err) {
        showToast(err.message || "Failed to delete import", "error");
        return;
      }
      try {
        const res = await callApi("getMilkImports", {});
        setImports((res.imports || []).map(mapImportFromApi));
      } catch {
        showToast(
          "Import deleted — but the list refresh failed. Use Retry.",
          "warning",
        );
        return;
      }
      showToast("Import deleted", "success");
    },
    [showToast, setImports],
  );

  return { ...importHandlers, saveImport, confirmMilkImport, deleteMilkImport };
}
