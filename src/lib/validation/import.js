export function validateImportForm(form) {
  if (!form.date || !form.brand || !form.type) return "Fill required fields";
  const qty = parseFloat(form.qty) || 0;
  if (qty <= 0 || qty > 5000) return "Invalid quantity";
  if ((parseFloat(form.rate) || 0) <= 0) return "Invalid rate";
  return null;
}

// A supplier invoice number is unique per supplier in the DB
// (uniq_milk_imports_supplier_invoice). Checking here keeps the operator in
// the editor with an actionable message instead of a raw 23505 from Postgres.
// Comparison is trimmed + case-insensitive so " INV-1 " and "inv-1" collide
// the same way the operator reads them. A blank invoice number is exempt (the
// DB partial index only covers non-blank values). `editId` lets an edit keep
// its own row.
export function findDuplicateInvoice(imports, form = {}, editId) {
  const invoice = String(form.invoiceNumber ?? "")
    .trim()
    .toLowerCase();
  if (!invoice) return undefined;
  const supplier = String(form.supplier ?? "")
    .trim()
    .toLowerCase();
  return (imports || []).find(
    (i) =>
      i.id !== editId &&
      String(i.invoiceNumber ?? "")
        .trim()
        .toLowerCase() === invoice &&
      String(i.supplier ?? "")
        .trim()
        .toLowerCase() === supplier,
  );
}

export function parseImportValues(form) {
  const qty = parseFloat(form.qty) || 0;
  const rate = parseFloat(form.rate) || 0;
  const total = Math.round(qty * rate * 100) / 100;
  return { qty, rate, total };
}

export function parseOptionalRate(value) {
  if (value === undefined || value === "") return null;
  return parseFloat(value);
}
