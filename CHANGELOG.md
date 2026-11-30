# Changelog

All notable changes to Milk Delivery Admin are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
the project uses semantic-ish versioning: `0.x` while the app is pre-release.

Only commit-derived changes are listed. Never quote the service-worker cache
name here (AGENTS §19 — it changes on every deploy).

## [0.1.0] — 2026-11-29

### Added

- **Subscription audit trail.** A new `subscription_events` table (operator-only
  RLS) is written by a BEFORE/AFTER trigger on every subscription
  create/update/activate/deactivate. The subscription history modal now shows
  the real trail instead of two synthesized rows; legacy rows keep a
  synthesized fallback marked *approximate*.
- **End a pause period.** `endPausePeriod` (API action + More-page "End"
  button) closes an open-ended pause with today's date. Previously an open
  pause hid the customer from daily-log generation forever.
- **Bulk delivery route.** The "Mark all delivered" / "Mark all pending"
  actions on the Delivery page write the whole listed (search-filtered) route
  in one upsert, instead of flipping rows one tap at a time. This wires the
  previously orphaned `bulkUpsertLogs` handler into the UI.
- **Service-worker version automation.** `scripts/patch-sw.mjs` stamps the
  cache name from the build's git commit + branch after every `vite build`
  (and writes `dist/version.json`). A hand-maintained counter is no longer how
  a fresh shell reaches returning operators.
- **SW contract test** (`public/sw.test.js`) plus ESLint coverage of
  `public/sw.js` (previously ignored entirely).
- **`getDispatchActionNames()`** in `src/lib/api.js`: the authoritative list of
  registered actions, so test mocks derive their contract from the real table.
- **Import invoice number** field in `ImportModal` (the `milk_imports`
  column existed but was never written), and `brand_id` is now written, so
  brand × type stock and pricing resolution can use it.
- `.editorconfig` and `.gitattributes` (UTF-8 is the source of truth; the repo
  had files that drifted through cp1252 tooling).
- CI: `fallow:gate` and `npm audit --omit=dev --audit-level=high` in the
  offline gate, a scheduled run, a live-gate preflight that fails loudly when
  its secrets are missing instead of skipping green, and `dependabot.yml`.

### Changed

- **Payments are reconciled, not guessed** (agent-facing change). The
  per-attempt idempotency key now covers the full submit signature (bill,
  amount, mode, date, note) instead of (bill, amount) — a corrected mode/date/
  note would previously replay a key that the RPC answered with "idempotent
  success" while applying nothing. On a failed submit the handler re-reads the
  month-scoped bills and, if `amount_paid` moved past the pre-submit snapshot,
  reports the payment as landed and consumes the key instead of double-charging
  on the next retry. A replay that returns `idempotent: true` now says so.
- **Bill generation preserves what the operator did.** Regenerating a month no
  longer erases applied adjustments (they are added back), and each delivered
  log row freezes the rate it was first billed at (`daily_logs.rate_snapshot`),
  so a later brand-rate change cannot re-price already-delivered history.
- **`record_payment_rpc` returns the updated bill row** inside its transaction
  (both the success and the idempotent/replay path), removing the follow-up
  SELECT and its refreshFailed window.
- Dashboard KPI revenue excludes applied credit notes (a credit note raises
  `amount_paid` without cash arriving); the fetch effects now depend on the
  stable user id rather than the hourly rotating access token.
- Delivery toggles use action labels ("Mark delivered" / "Undo") and state
  badges ("Delivered" / "Pending") instead of the ambiguous "Done"/"Skip" pair.
- The import list is explicitly bounded (`getMilkImports` returns a truncation
  flag that surfaces in the load banner) instead of silently relying on
  PostgREST's max-rows default; load-banner errors are labelled in plain words.
- `getBills` tolerates a null payload (`|| []`) like its sibling reads.

### Fixed

- Money: regenerating a bill could push `amount` below `amount_paid` and abort
  with a raw constraint error — guarded before, and the adjustment total is now
  part of the amount that is guarded.
- `payments.bill_id` cascade-on-delete → RESTRICT: deleting a bill no longer
  deletes the payment rows that prove cash was collected. The same guard now
  covers customer deletion for `bills`, `payments`, `adjustments`, and
  `credit_notes` (2026-11-29) — deactivate a customer, never erase the ledger.
- Signing in no longer crashes when no dialog is open: a handler hook read
  `modal.data` while `useAppUi` seeds `modal` as null, so the first render of
  every authenticated session threw. Covered by a closed-dialog regression
  test.
- `milk_imports`: a partial unique index on (supplier, invoice number)
  prevents double-entry of the same supplier invoice; `milk_brands.brand_name`
  is unique at the DB level.
- `apply_adjustment_rpc` stamps the target bill on a standalone adjustment when
  applied (previously invisible to regeneration and reporting).
- Doc drift: README/AGENTS updated for the rate `> 0` rule, the 7-arg
  `record_ad_hoc_log_rpc` contract, the 40-action dispatch table, and the
  SW cache rule. Several repo files were mojibake from cp1252 tooling and have
  been re-encoded as UTF-8.