# AGENTS.md — S_milk / c1milk

> Single source of truth for AI agents working in this repo. Read this first.
>
> **Accuracy rule:** verify claims against the current working tree. A passing
> build, an audit comment, or a commit message is not proof that behavior is
> correct. Generated database artifacts describe the deployed schema;
> historical SQL does not.

This document is a complete, standalone description of the project — what it
is, how every layer connects, and the rules for changing it. The human-facing
twin with the same depth lives in [`README.md`](./README.md); keep both in
sync (§19).

---

## What this app is

**Milk Delivery Admin** — an internal PWA for a small milk-delivery business
in India. One operator, from a phone, uses it to:

- Manage customers (identity only) and their **brand-aware** delivery subscriptions
- Record which customers got milk / were skipped each day, plus ad-hoc extras
- Track milk purchases from brands/suppliers ("imports") and manage per-brand rates
- Generate and collect monthly bills (lock/unlock, payments, WhatsApp share)
- Handle adjustments, credit notes, pause periods, and month rollover (manual)

It's **not** a customer-facing app: single-operator, installable PWA, offline-tolerant.

## Tech stack (verified against package.json)

| Layer      | Choice                                                               | Notes                                                       |
| :--------- | :------------------------------------------------------------------- | :---------------------------------------------------------- |
| UI         | React 19.2 + Vite 8.3                                                | JSX, no TypeScript; build target es2020, no prod sourcemaps |
| Icons      | lucide-react 1.24                                                    |                                                             |
| Backend    | **Supabase directly** (no Node server)                               | `@supabase/supabase-js` 2.111; PostgREST 14.5               |
| Service Wk | Vanilla `public/sw.js`                                               | Cache-first shell; network-only for `/api` + `/functions`   |
| State      | React hooks (no Redux/Zustand)                                       | Composable custom hooks                                     |
| Routing    | Tab-based (no react-router)                                          | State field `tab` in `useAppUi`                             |
| Tests      | Vitest 4 + jsdom 29 + Testing Library; Playwright 1.62 (browser e2e) | Coverage thresholds enforced separately                     |
| Lint       | ESLint 10 flat config + react-hooks + react-refresh                  | `no-console` warn (warn/error allowed)                      |
| Other      | cspell, fallow, madge, prettier, depcheck                            | Only `fallow` gates `check-all` (`.fallowrc.jsonc`)         |

## Repository layout

```
src/
├── main.jsx                 # Mounts <App/> into #app-root (React.StrictMode)
├── App.jsx                  # Auth gate → ErrorBoundary → Shell + Page + Modals + Toast
├── index.css                # "Ledger" design system: light/dark tokens +
                             # all form/shell classes (.field, .input, .btn-*, .card, .modal-overlay, .toast, .bottom-nav)
├── lib/
│   ├── supabaseClient.js    # Single lazy `supabase` instance + configError (no module-eval throw)
│   ├── api.js               # 🔑 callApi(action, payload) — barrel + DISPATCH table (39 actions)
│   ├── api/                 # Per-domain implementations
│   │   ├── mappers.js       # mapXFromApi / mapXToApi (DB snake_case ↔ UI camelCase)
│   │   ├── shared.js        # toArray, updateWithVersion, must, isAuthError, AuthzError, dayOfWeekKolkata
│   │   ├── customers.js     # getCustomers, addCustomer, updateCustomer, deactivateCustomer
│   │   ├── subscriptions.js # rolloverMonth, getSubscriptions, saveSubscription, deleteSubscription, getSubscriptionHistory
│   │   ├── delivery.js      # getDailyLogs, updateLogEntry, bulkUpsertLogs, generateDailyLogsForDate, addAdHocLog
│   │   ├── billing.js       # getBills, lockBill, unlockBill, recordPayment, generateMonthBill, getBillText
│   │   ├── adjustments.js   # get/add/applyAdjustment, get/add/applyCreditNote
│   │   ├── imports.js       # milk_imports CRUD + confirm/delete RPCs + getBrands + saveBrand + getDailyInventory
│   │   └── admin.js         # getPauses, addPausePeriod, endPausePeriod, runDiagnostics, healthCheck, rotatePIN
│   ├── constants.js         # DAYS, MILK_TYPES (7), PAY_MODES (7), NEW_SUB_DEFAULTS, OPERATOR_EMAIL (status palette lives in ui.jsx)
│   ├── breakdowns.js        # Pure aggregations shared by Delivery + Imports:
│   │                    # sortBrandTypeRows, buildQuantityBreakdown, buildStockBreakdown
│   ├── filters.js           # Pure filters (customers/imports/bills) + month
│   │                    # options + import day/range modes + defaultImportRange +
│   │                    # bill search + newest/due/name sort (filterBills)
│   ├── utils.js             # toNum, fmt, getToday [Asia/Kolkata], getDaysAgoIST, shiftDate, cleanPhone, dayLabels, matchBrandByMilkType, brandLabel, generateKey
│   ├── validation.js        # Barrel re-exporting validation/*
│   ├── validation/          # customer.js, import.js, subscription.js, brand.js (validateBrandName/Rates, resolveBrandName, findDuplicateBrand, normalizeBrandRates)
│   └── database.types.ts    # Generated current Supabase types; never edit manually
├── hooks/
│   ├── useAuth.js           # Supabase Auth session + 6-digit operator PIN login
│   ├── useAppState.js       # Composition root: useDayTick → useAppUi → useFilterState → useEntityStore → useAppDerived
│   ├── useAppDerived.js     # Memoized: activeC, subsByCustomer, activeSubs, totalRevenue, pendingDues, filtered*, todayLogs, selectedDateLogs, confirmedStock
│   ├── useAppHandlers.js    # Spreads 6 domain handler hooks
│   ├── useBusy.js           # Re-entrancy guard; filters React SyntheticEvents from args
│   ├── useEntityStore.js    # 10 entity arrays + safeFetch + refresh + useFilterState
│   │                    # + hydration flags (coreLoading/dateLoading/loading)
│   │                    # + billSearch/billSort filter state
│   └── handlers/
│       ├── shared.js        # useHelpers(): showToast, executeApiAction, handleFormAction, saveWithValidation
│       ├── useCustomerHandlers.js
│       ├── useBillingHandlers.js   # useBillPayments + useBillOperations
│       ├── useBillPayments.js      # recordPayment (idempotency-key lifecycle), adjustments, credit notes
│       ├── useBillOperations.js    # generateMonthlyBills, lockBill, unlockBill, whatsapp
│       ├── useImportHandlers.js
│       ├── useDeliveryHandlers.js
│       ├── useAdminHandlers.js     # Pauses (+ end an open one) + brands + diagnostics + health + PIN rotate
│       └── useSubscriptionHandlers.js
├── pages/                   # Dashboard, Customers, Subscriptions, Delivery, Imports, Billing, More (+ tests)
│   └── imports/              # Imports page-local components: ImportFilters, DayStockCard, ImportStats,
                             # ImportList, BrandList, BrandImportRow, breakdowns (modals)
├── components/
│   ├── AppShell.jsx         # TABS (7), header, bottom nav, load-error banner, dark mode, online badge
│   ├── AppPage.jsx          # PAGE_RENDERERS: tab → page
│   ├── AppModals.jsx        # MODAL_RENDERERS: 15 modal types → components
│   ├── ErrorBoundary.jsx    # Class component — Reload / Sign-out & reload
│   ├── login.jsx            # 6-digit operator PIN form
│   ├── ui.jsx               # Badge, Toast, Modal (focus trap + footer slot), Btn, Field, Card,
│   │                    # CardHeader (icon/subtitle), Empty, Section, StatGrid (accent),
│   │                    # ActiveBrandOptions (valueKey="id"), ActiveCustomerOptions,
│   │                    # + redesign primitives: Toolbar, SearchInput, ChipRow,
│   │                    #   Skeleton, ProgressRing
│   ├── forms.jsx            # Barrel re-exporting 11 modals from modals/
│   └── modals/              # 12 modal components (incl. shared.jsx); ChangePinModal imported directly
├── assets/                  # Static images (vite.svg, react.svg, hero.png)
└── test/setup.js            # Vitest + Testing Library setup (referenced from vite.config.js)

public/                      # sw.js (cache-first shell), register-sw.js, app.css,
                             # apply-dark-mode.js (early theme apply; stored preference wins,
                             # else prefers-color-scheme), manifest.json, icons, robots.txt
supabase/
├── schema.sql               # Generated present-state schema; never edit manually
└── migrations/              # Historical ledger. The baseline files were squashed into
                             # schema.sql, so the local dir can be empty while the remote
                             # history is not — see "Migration history drift" below.
scripts/db-baseline.js       # db:baseline -> <ts>_initial_schema.sql (schema-only; data backup opt-in, git-ignored)
scripts/patch-sw.mjs         # Post-build: stamps the SW CACHE name + dist/version.json (part of `npm run build`)
e2e/                         # Playwright + live-DB Vitest suites (see e2e/README.md)
```

Root config: `vite.config.js` (test+coverage+chunks), `eslint.config.js`,
`cspell.json`, `playwright.config.js`. `dist/`, `coverage/`,
`e2e-test-results/` are git-ignored artifacts.

## How the app works (the one-page map)

**Data path** — everything funnels through one door:

```
UI (pages + modals) → handlers (hooks/handlers/*) → callApi() [src/lib/api.js]
  → DISPATCH table → lib/api/<domain>.js → mappers.js → supabase-js
    → RLS / SECURITY DEFINER RPCs → PostgreSQL (13 tables, 9 RPCs)
```

**State path** — one composition root, never recompose in pages:

```
useAppState(auth)
  ├─ useDayTick()      — 60s tick + visibility/focus → `today` (midnight rollover)
  ├─ useAppUi()        — tab, toast (timer per id), modal, form, logDate, billMonth, setF
  ├─ useFilterState()  — custSearch/custFilter, subSearch/subFilter, impFilter, billFilter, diag*
  ├─ useEntityStore()  — 10 entity arrays; two fetch groups:
  │     date-independent (7 parallel reads: customers, imports, adjustments,
  │     pauses, brands, subscriptions, creditNotes — on login + refresh)
  │     date-dependent (getBills{month} + getDailyLogs{date} — on date/month change)
  │     Fetch effects gate on the STABLE user id (`auth.userId`), not the access
  │     token — the token rotates on Supabase's hourly auto-refresh, which used
  │     to refetch every entity for no reason (2026-11-28).
  └─ useAppDerived()   — single useMemo for all derived stats/filtered lists

useAppHandlers(state) → 6 domain hooks spread flat
```

**Error path** — 4 layers in trigger order (see §10), plus the
`auth:expired` event that `callApi` fires on RLS/JWT failures (codes
`42501`, `PGRST301/302`, /jwt expired/i) and `useAuth` handles by signing out.

**Offline path** — `sw.js` cache-first shell + `/assets`, network-only
`/api` + `/functions`; the `CACHE` name is **generated per build** by
`scripts/patch-sw.mjs` (git commit + branch, written into `dist/sw.js` and
`dist/version.json`), so no release step depends on a human remembering a
counter. Docs never quote the resulting value. CSP in `index.html` allowlists
self scripts, Google Fonts, and `*.supabase.co` (HTTP+WSS) only.

**Modal opener map** (who opens what):

| Page          | Opens                                                                             |
| :------------ | :-------------------------------------------------------------------------------- |
| Dashboard     | `addCustomer`, `addImport`, `addAdj`, `addPause`, `addBrand`, Generate Bills      |
| Customers     | `editCustomer` (full entity), `addSubscription` (prefilled customer id)           |
| Subscriptions | `addSubscription` (`NEW_SUB_DEFAULTS`), `editSubscription`, `subscriptionHistory` |
| Delivery      | `addAdHoc`                                                                        |
| Imports       | `addImport` (add _and_ edit via same modal), `addBrand`, `editBrand`              |
| Billing       | `payment`, `billDetail`, `addCreditNote`                                          |
| More          | `addAdj`, `addPause`, `changePin`                                                 |

`MODAL_RENDERERS` keys: `addCustomer`, `editCustomer`, `addImport`, `payment`,
`changePin`, `billDetail`, `addAdj`, `addPause`, `addBrand`, `editBrand`,
`addAdHoc`, `addCreditNote`, `subscriptionHistory`, `addSubscription`,
`editSubscription`. 12 modal components; `CustomerModal` serves add+edit,
`BrandModal` serves `addBrand`+`editBrand`, `SubscriptionModal` serves
`addSubscription`+`editSubscription`, `ImportModal` serves add+edit of imports.

**UI design system** ("Ledger", 2026-11 rebuild):

- `index.css` owns everything: light + dark token blocks on `:root`/`.dark`,
  then primitives, shell, modal, login, and per-page helpers. Tokens are CSS
  variables (`--brand-500`, `--bg-surface`, `--text-primary`, …); pages never
  hardcode hex except inside `var(x, fallback)` pairs.
- Theme: a stored `darkMode` preference always wins; with no stored value the
  OS `prefers-color-scheme` decides. `public/apply-dark-mode.js` applies the
  class before first paint; `AppShell` is the toggle source of truth and keeps
  the `<meta name="theme-color">` in sync.
- Visual language: warm-paper light theme / ink dark theme, one pine-green
  accent, 1px hairline borders, 4–8px radii. IBM Plex Sans for UI, IBM Plex
  Mono for labels/numbers/money/dates. No gradients, glass, glow, ambient
  decoration, or emoji in product chrome — icons are lucide only.
- Layout: `.bottom-nav` is the single nav element — CSS switches it between a
  mobile bottom bar (2px active underline) and a desktop left rail (2px pine
  rule on the active item); `.page-stack`/`.control-bar`/`.stat-grid`/`.list`/
  `.row` are the page building blocks. Lists read as continuous divided
  panels and stat tiles form one ruled KPI strip.
- Pages render **state**, not derivation: search/sort/filter inputs live in
  `useFilterState`, flow through the pure filters in `lib/filters.js`, and are
  computed once in `useAppDerived` (bills: `billSearch` + `billSort` +
  `filterBills(bills, status, search, customerNames, sort)`). Pages must not
  re-filter, re-sort, or aggregate shared data locally — shared aggregations
  live in `lib/breakdowns.js` (brand × type stock/qty math used by Delivery
  and Imports).
- Hydration: `useEntityStore` exposes `coreLoading` / `dateLoading` /
  `loading` so pages show skeletons during the first fetch instead of a false
  "no data" empty state. Manual refreshes and date changes do NOT re-raise
  the flags (no skeleton flash over live rows).
- Modals render their actions in `Modal`'s `footer` slot; forms keep the
  single curried-event contract (`onChange(key)(event)`) and every e2e
  selector (placeholders, aria-labels, field order in `ImportModal`).
- Accessibility bar: Lighthouse must stay at 1.0/1.0/1.0 on the login screen
  (contrast tokens `--text-muted` etc. are calibrated for 4.5:1; login renders
  a `<main>` landmark; `public/robots.txt` opts out of indexing).

## Architecture rules — please follow

### 1. All data ops go through `callApi(action, payload)` in `src/lib/api.js`

There is **no** REST backend. `callApi` looks the action up in the `DISPATCH`
table (a plain object) and delegates to a per-domain function under
`lib/api/`. New endpoint = a new exported function in the right domain file
**and** a new entry in the DISPATCH table. **Never** call
`supabase.from(...)`/`supabase.rpc(...)` from a component, page, or handler.
Supabase Auth calls in `useAuth.js` are the narrow exception (and
`api/admin.js#rotatePIN` re-authenticates before `updateUser`).

Action names are CamelCase strings (`getCustomers`, `recordPayment`,
`generateDailyLogsForDate`, …). Unknown actions throw
`Unknown action: <name>` (after a console.warn) — silent success is
impossible. Current table: **40 registered actions** across 7 domains, of
which `rolloverMonth` is **registered but intentionally not wired to any UI**
(future feature) — do not assume a registered action has a caller.
(`getDailyInventory` was wired to the Imports page "By day" stock card on
2026-11-10, with Confirmed-only import counting.)

### 2. State composition pattern (don't break it)

See the map above. If you add new state, add it to the right hook in the
chain, not at the top. Never reference a local hook result before its
declaration — bundling may succeed while the app crashes at runtime from the
temporal dead zone. Derived state is computed **once** in `useAppDerived`
(stable `EMPTY_ARRAY` defaults keep the memo valid); pages must not recompute
or re-filter.

### 3. Handlers reuse `useHelpers()`

All handler hooks share `useHelpers(state)` from `handlers/shared.js`:

- `showToast(msg, type)`
- `executeApiAction(action, payload, successMsg, getList, setList, mapFromApi, resKey)`
  — mutation and list refetch are separate failure domains: a failed READ
  after a successful WRITE warns ("Saved — but the list refresh failed")
  instead of erroring, and still returns `true` (2026-11-21 audit — the old
  green-then-red double toast).
- `handleFormAction(action, formArg, successMsg, mapToApi, getList, setList, mapFromApi, resKey)`
- `saveWithValidation(formArg, validateFn, handlers, entityName)` — routes to
  `handlers.add<Entity>` / `handlers.update<Entity>` based on `form.id`

(`handleIdAction` was REMOVED in the 2026-11-21 audit — it was dead in
production and its unscoped `callApi(getList, {})` refetch would have
corrupted month-scoped `bills` state if ever reused.)

Arguments are **positional**: `getList` is an action string such as
`"getCustomers"`, `resKey` is the response key such as `"customers"`. Check
every UI callback contract: if a page passes an ID, the handler accepts an
ID; if it needs the full entity/version, pass the full entity explicitly.

Each user action calls its mutation **exactly once** and shows **at most one
success toast**. Copy/paste leftovers that invoke the same action twice are
release blockers.

### 4. API ↔ UI shape mapping

DB `snake_case` ↔ UI `camelCase`, converted exactly once in
`lib/api/mappers.js`. Mappers are defensive (`toNum`, `!!`, `toArray`) and
preserve legitimate `version = 0` (`?? 1`, not `|| 1`). Do not sprinkle
snake_case reads in pages or camelCase writes in the switch.

Map every row **exactly once**. Before mapping a response in a store or
handler, inspect the corresponding `callApi` case to see whether it already
returns UI shape (e.g. `getBills` pre-maps; `getDailyLogs` does not).
Double-mapping silently turns fields like `custId`/`paid` into
`undefined`/`0`. Add a regression test for the returned shape when changing a
mapper. Known deprecations: `customers.product`/`daily_qty`/`delivery_days`
are legacy — only `mapCustomerToApi` identity fields are written; `bills` has
**no** `due_date` (dropped deliberately — do not silently reconnect).

### 5. Optimistic concurrency control (OCC)

`customers`, `milk_imports`, `bills`, `subscriptions`, `adjustments`, and
`credit_notes` carry `version INT` (confirm in `database.types.ts`; do not
invent version fields elsewhere). `updateWithVersion(table, id,
expectedVersion, patch)` performs compare-and-set (`.eq("version", ev)` +
`.eq("id", id)`), sets `version: ev + 1`, and throws a typed `CONFLICT`
("changed elsewhere") on `PGRST116`. Always pass the version through update,
lock, unlock, confirm, deactivate, and delete paths.

A versioned mutation must verify **exactly one row** was affected — a
Supabase response can be error-free while matching zero rows. Delete paths
use `{ count: "exact" }` (see `deleteSubscription`) with a verification-select
fallback.

### 6. JSONB array columns

`customers.delivery_days` (legacy) and `subscriptions.delivery_days` are JSONB
integers `[0..6]`, `0 = Sun` (matches `DAYS` in constants.js). `toArray()`
in `lib/api/shared.js` normalizes array / JSON string / comma string. Always
`JSON.stringify()` on write.

### 7. Status strings (PascalCase — match DB)

Statuses are compared literally (the color palette lives in
`components/ui.jsx`; there is no `SC` export in `constants.js`):
`Active`, `Paused`, `Inactive`, `Draft`,
`Confirmed`, `Paid`, `Unpaid`, `Partial`, `Pending`, `Failed`, `Dead`,
`Reconciled`, `Applied`, `Delivered`, `Skipped`. **Don't** use `"paid"` /
`"PAID"` — comparisons are literal and filtering silently fails. `bills.status`
is constrained to `Draft`/`Unpaid`/`Partial`/`Paid` (`chk_bills_status_valid`);
`pendingDues` excludes `Paid` and `Draft`.

These are the DATA values. Delivery's row toggle is not one of them: its
button labels the ACTION ("Mark delivered" / "Undo") and the row badge labels
the STATE ("Delivered" / "Pending") — the old single "Done"/"Skip" pair was
read as both, and nothing told the operator what a tap would do (2026-11-28).
`Delivery.jsx` keeps the two label helpers separate for exactly this reason.

### 8. Currency and dates

- `fmt(n)` → `₹1,234.56` (en-IN, 2 decimals, null-safe); `toNum` for coercion
- `getToday()` / `getDaysAgoIST()` are **Asia/Kolkata** — never
  `new Date().toISOString().slice(0,10)`; `dayOfWeekKolkata(date)` for DOW
- `cleanPhone(p)` strips non-digits; WhatsApp prepends `91` for 10 digits
- Months are `YYYY-MM`; validate the 1..12 range (see `rolloverMonth`)

### 9. Auth model

- Authentication is **Supabase Auth** — not the `settings` table, not a
  custom PIN-hash/token RPC.
- The 6-digit operator PIN is the Auth **password** of the confirmed operator
  account. Email is centralized as `OPERATOR_EMAIL` in `constants.js`
  (env-overridable via `VITE_OPERATOR_EMAIL`; default
  `astamaniac001@gmail.com`). Its `auth.uid()` must be seeded into
  `operators` for `is_operator()` RLS and SECURITY DEFINER authorization.
  Never hardcode the email a second time.
- `useAuth.js` validates the persisted session with `getUser()` (network
  round-trip) before trusting `getSession()`, listens to
  `onAuthStateChange`, and signs out on the `auth:expired` event. Auth
  failures must terminate loading — never a permanent spinner. EXCEPTION
  (2026-11-21 audit): a NETWORK-level `getUser()` failure (offline) falls
  back to a valid, UNEXPIRED persisted session in degraded mode instead of
  dead-ending on the login screen — login itself needs network, so the old
  behavior made the installed PWA unusable offline.
- The operator email for e2e/live suites resolves through
  `e2e/_operator.mjs` (env-overridable via `E2E_OPERATOR_EMAIL`) — that file
  and `constants.js` are the only two places the address appears.
- PIN rotation (`api/admin.js#rotatePIN`) re-authenticates with the current
  PIN, then `supabase.auth.updateUser({ password })`. Never store or compare
  PINs in public tables.
- The anon key is public by design; security lives in RLS + RPC
  authorization. Do not weaken rate limiting or add bypass paths. Never log
  PINs, passwords, sessions, or access tokens. Missing env → lazy client +
  `configError` surfaced on the login screen (no module-eval throw).

### 10. Error layers (in trigger order)

1. `safeFetch` (`useEntityStore`) — non-fatal initial-load failures append to
   `loadErrors[]` → top banner with Retry.
2. `useBusy` — swallows re-entrant calls (no toast) and strips React
   SyntheticEvents from args; custom async wrappers must follow this pattern
   or DOM events reach API mappers.
3. Handler `try/catch` — `showToast(e.message, "error")`.
4. `ErrorBoundary` (class) — wraps the app subtree **and** the login screen;
   Reload / Sign-out-&-reload card. "Sign out & reload" performs a REAL
   `supabase.auth.signOut()` (best-effort), flushes the legacy `token` from
   both storages AND any `sb-*` session keys — the 2026-11-21 audit found
   the old token-only flush left the live session in localStorage, so the
   operator stayed signed in after reload.

Cross-cutting typed error codes to preserve/extend: `CONFLICT`, `LOCKED`,
`OVERPAY`, `ALREADY_APPLIED`, `NOT_FOUND`, `AUTHZ`, `INVALID_CURRENT_PIN`,
`auth:expired`.

### 11. Modal and page routing

- `PAGE_RENDERERS` in `AppPage.jsx`:
  `{ dashboard, customers, subscriptions, delivery, imports, billing, more }`.
- `MODAL_RENDERERS` in `AppModals.jsx`: the 15 keys listed in the map above.
- To add a page: add to `TABS` in `AppShell.jsx` **and** add a
  `renderX(state, handlers, derived)` + entry in `PAGE_RENDERERS`.
- To add a modal: create the component (or extend an existing add/edit
  component), add a renderer + key in `MODAL_RENDERERS`. Edit paths must pass
  the full entity (id + version) as modal data; `SubscriptionModal`'s save
  spreads `modal.data` first so a sparse form can't erase the edit target.

### 12. Lint and conventions

- `no-console` is `warn` (warn/error allowed). Unused **args** prefixed `_`
  are ignored (`argsIgnorePattern`) — that's args, not all vars.
- New files under `lib/validation/` must be re-exported from
  `lib/validation.js`.
- Inline styles dominate (`AppShell`, `Dashboard`, `Delivery`) — match that
  style; don't introduce CSS modules.
- CSS classes live in `src/index.css` (`.field`, `.input`, `.btn-*`, `.card`,
  `.modal-overlay`, `.toast`, `.bottom-nav`, …) — keep names aligned.
- Defaults use canonical constants (`"Full Cream"` via `MILK_TYPES` /
  `NEW_SUB_DEFAULTS`), never ad-hoc spellings.
- e2e files have their own ESLint block (node globals; `no-console` off).

### 13. RLS is the security boundary

The browser holds the public anon key; authorization must be correct in
PostgreSQL. Treat every authenticated non-operator as hostile.

- Current posture (verified in `schema.sql`): every table has
  `strict_auth_only_select/insert/update/delete` policies gated on
  `is_operator()`; `operators` has `operators_service_role_only`
  (`USING (false) WITH CHECK (false)`). All RPCs are `REVOKE ALL FROM PUBLIC`
  — `authenticated` retains EXECUTE only via `ALTER DEFAULT PRIVILEGES`
  (functions are granted to `postgres`/`authenticated`/`service_role`, **not
  `anon`**).
- Grants to `authenticated` are PLAIN CRUD (`SELECT/INSERT/UPDATE/DELETE`)
  since the 20261121205118 migration — `GRANT ALL` includes `TRUNCATE`
  (which RLS cannot restrict) plus `REFERENCES`/`TRIGGER`, so `ALL` on a
  table is a privilege-escalation waiting for the first non-operator
  signup. Never re-introduce table-level `GRANT ALL` for `authenticated`;
  future tables start at CRUD via `ALTER DEFAULT PRIVILEGES`.
- Permissive policies combine with **OR**: adding an operator-only policy does
  not restrict an existing `USING (true)` policy. Restrictive work must
  drop/replace broad policies in the same migration.
- Review every policy for SELECT/INSERT/UPDATE/DELETE, both `USING` and
  `WITH CHECK`.
- Don't hardcode a production Auth UUID without documenting the coupling and
  a replacement procedure.
- Never grant financial/mutating RPCs to `anon`. A `SECURITY DEFINER`
  function must set a safe `search_path`, authorize the caller (`is_operator()`
  or equivalent), validate inputs, and expose minimal grants. Never use it to
  bypass broken RLS. RLS and function grants are separate controls — test an
  authenticated non-operator **and** an anonymous caller.

### 14. Financial mutations must be atomic

A client-side select → calculate → update → insert is not atomic. Money
operations (payments, bill generation, adjustments, credit notes, ad-hoc
accrual, import confirm/delete, brand+rates, rollover) live in one
PostgreSQL function per operation, called through one `callApi` action:

- `FOR UPDATE` row locks; validate ownership, locked status, amount bounds,
  state transitions, and customer matching **inside** the transaction.
- Real UUID idempotency keys for retryable writes, uniqueness enforced in the
  DB (`payments.idempotency_key` UNIQUE). Same key → original success, no
  double money. Key lifecycle is the caller's job: mint per distinct user
  attempt, reuse on retry of that attempt — minting inside the mapper was a
  bug that double-charged (fixed in `useBillPayments` via a
  signature-scoped ref). The payment signature is
  **(billId, amount, mode, date, note)** — every part of the submit, not just
  bill+amount: the RPC binds the key to bill+amount, so a narrower scope makes
  a corrected mode/date/note replay a key that the RPC answers with
  `idempotent: true` while applying nothing.
- **A failed call does not prove the write did not land** (2026-11-28 CR-2).
  A dropped response after COMMIT looks identical to a transport failure. For
  payments the caller verifies before reporting failure: re-read the
  month-scoped bills and compare `amount_paid` against the pre-submit snapshot.
  Landed → success + consume the key; not landed → error and KEEP the key so
  the retry stays server-side deduplicated. A replay that the RPC answers with
  `idempotent: true` is reported as already-recorded, never as a fresh charge.
- Bill + ledger row move together; never update `amount_paid` without a
  payment/credit record. Adjustment sign semantics defined once (apply =
  reduce outstanding). Regenerating a bill must re-add already-applied
  adjustments rather than overwrite `amount` with the raw log total.
- Financial tests must cover success, duplicate retry, overpayment, locked
  bill, wrong customer, stale/concurrent update, rollback after forced
  failure.
- Financial rows are delete-protected at the FK level: `bills`, `payments`,
  `adjustments`, and `credit_notes` reference `customers` and `payments`
  references `bills` with `ON DELETE RESTRICT` (2026-11-28/29). Deleting a
  customer with ledger history must fail loudly; deactivate instead. Test
  cleanup deletes ledger rows before the parent. Operational tables
  (`daily_logs`, `subscriptions`, `pause_periods`) stay `CASCADE`.

### 15. RPC and schema contracts

- Compare every argument and column against `database.types.ts` +
  `schema.sql` before creating/calling an RPC. Payload keys must match
  parameter names exactly; dates are `YYYY-MM-DD`; UUIDs are real UUIDs.
- PostgreSQL functions overload by signature: `CREATE OR REPLACE` with new
  args creates a _new_ function. Drop obsolete overloads in a migration and
  confirm generated types show only the intended signature (the 5-arg
  `record_ad_hoc_log_rpc` was dropped once already).
- Don't leave legacy write RPCs callable as alternate paths around
  validation/idempotency/ledger/OCC rules.
- After `db:sync`, review generated artifacts for duplicate functions, stale
  grants, invalid triggers, and permissive policies.

### 16. UI callback and form contracts

- One field-change contract per form: curried `onChange(key)(event)` or
  direct `onChange(key, value)` — never mix.
- Form field names must match mapper inputs (`qty`, not `quantity`; import
  forms use `brand`/`type`/`rate` — the mapper translates).
- Editing passes the full entity (id + version) into modal state; opening a
  modal without data must not erase the edit target.
- Context properties must exist — don't pass `ctx.showToast`/`ctx.setForm`
  unless exposed (handlers/state spread defines the actual surface).
- Add interaction tests for destructive buttons, modal save paths, and
  callback argument shape — static diagnostics can't catch ID-vs-object
  mismatches.

### 17. Validation is evidence, not proof

- `npm run build` proves bundling only. It misses hook-order errors, broken
  callbacks, bad Supabase contracts, RLS mistakes.
- Mount `<App />` (or the affected state hook) in tests after changing
  composition, auth, or modal wiring.
- Mocked tests prove the mocked contract only; DB RPC/RLS changes need
  integration checks against a disposable/local Supabase environment when
  available.
- Never label a release production-ready because `check-all` passed. Report
  exactly which commands ran and what they include/omit.

### 18. Brand-aware subscriptions and pricing

A subscription is (customer, **brand**, milk type, qty, delivery days); each
brand prices each milk type independently.

- `brand_rates (brand_id, milk_type, rate_per_liter)` is the rate table —
  `UNIQUE (brand_id, milk_type)`, `CHECK rate_per_liter > 0`, operator-only
  RLS. The
  legacy `milk_brands.default_milk_type`/`rate_per_liter` columns exist and
  are kept in sync by `save_brand_rpc` (they drive the NULL-brand pricing
  fallback) — never use them as the rate source for a branded delivery.
- `subscriptions.brand_id` is required by the UI (`validateSubscriptionForm`);
  one active sub per (customer, brand, milk type) via partial unique
  `uniq_sub_customer_brand_type_active` with `COALESCE(brand_id, '0000…')` —
  NULL-brand rows stay distinct; same type from different brands is allowed.
- `daily_logs` identity is `(customer_id, date, brand_id, product)`;
  `rate_snapshot` is the rate a log row was **first billed** at, written by
  `generate_month_bill_rpc` and priced with `COALESCE(rate_snapshot, live
  rate)`. A later brand-rate change therefore never re-prices delivered
  history (2026-11-28) — the row, not an effective-dated rate table, is the
  record. `daily_logs` carries no `version` column: a delivery toggle is a
  last-write-wins state flip deliberately, not an OCC-protected edit. A plain
  UNIQUE backs PostgREST `onConflict` inference, plus expression index
  `uniq_daily_logs_cust_date_brand_product_nullsafe` for NULL coverage.
  Brandless rows update in place, never duplicate. In `bulkUpsertLogs`,
  brandless rows bypass the upsert (NULL never matches a unique index) and
  are found-then-updated-or-inserted instead.
- **Billing**: `generate_month_bill_rpc` groups delivered logs by (product,
  brand) and prices each pair at that brand's rate. Branded delivery with no
  matching rate **fails loudly** naming brand + type — never priced with
  another brand's rate. Only NULL-brand deliveries use the legacy heuristic
  (most recent Active brand whose `default_milk_type` matches).
- **Ad-hoc**: `record_ad_hoc_log_rpc` — 7 args (the 6-arg pre-2026-11-21
  overload was DROPPED in 20261122050800: PostgREST cannot disambiguate a
  prefix-overload pair, so keeping it broke every 6-arg call — the single
  7-arg function's `p_client_key DEFAULT NULL` covers old call shapes):
  `(p_customer_id, p_date, p_qty, p_product, p_brand_id, p_reason, p_client_key)`.
  `p_client_key` is the retry-idempotency token for an ACCUMULATING write
  (audit 2026-11-21: a network retry after a lost response double-counted
  liters): the caller mints a UUID per submit attempt, reuses it on retry of
  that attempt, and consumes it after a definitive response — the same
  lifecycle as the payment key. The token is stored in
  `daily_logs.client_key` (partial unique index, NULLs exempt). Accumulates
  onto the same-brand row
  (`brand_id IS NOT DISTINCT FROM p_brand_id` — NULL matches NULL). In
  plpgsql, test `FOUND` after `SELECT … INTO` — a record's `IS NOT NULL` is
  FALSE when _any_ field is NULL (this silently broke brandless accumulation
  once).
- **Brand save**: `save_brand_rpc(p_brand jsonb, p_rates jsonb)` — atomic
  brand upsert + replace-all rates; `BrandModal` is the only writer; the
  frontend never writes `brand_rates` directly; a brand with zero rates is
  rejected client-side (₹0 pricing trap), and since the 2026-11-21
  migration the RPC and the `brand_rates` CHECK enforce `rate > 0` too —
  free milk must be an explicit pricing decision, never a forgotten rate.
- Frontend: brand selects store the **brand id** — `ActiveBrandOptions` with
  `valueKey="id"`; `mapSubscriptionFromApi`/`mapLogFromApi` expose `brandId`;
  `brandLabel(record, brands)` resolves display names (falls back to milk
  type for legacy rows); `matchBrandByMilkType` powers legacy pricing display.

### 19. Docs are part of the change

`README.md` and this file describe the working tree, not intent. When a
change alters behavior, update **both** in the same commit. Verify claims
against code; never quote mutable values (e.g. the service-worker cache name)
— describe the rule instead; never cite `schema.sql` line numbers (they
drift) — reference objects by name.

## Common workflows

### Add a new entity

1. `npm run db:new <descriptive_name>`; write table + constraints + indexes +
   RLS + grants + RPCs in the new migration. Start with
   `REVOKE ALL ON FUTURE TABLES IN SCHEMA public FROM anon` (§13 trap).
2. `supabase db push`, then `npm run db:sync`; review generated artifacts.
3. `mapXFromApi` (+ `mapXToApi` if writable) in `lib/api/mappers.js`; re-export
   from `lib/api.js` if a caller needs it.
4. State + setter in `useEntityStore` (initial `[]`, add to the
   date-independent `Promise.all` unless date-dependent).
5. DISPATCH entry in `lib/api.js` (at minimum `getX`).
6. Handler hook `hooks/handlers/useXHandlers.js` + spread in
   `useAppHandlers.js`.
7. Page/modal registration (§11) + tests for the full UI → handler → API
   contract.

### Debug a failing action

- `console.warn` breadcrumb trail — `useHelpers` logs every step in DEV.
- `loadErrors` banner at the top of `AppShell`.
- Login broken → check Supabase Auth for the confirmed `OPERATOR_EMAIL`
  account; never inspect/store a PIN in `settings`.
- Stale UI after a deploy → service-worker cache: bump the `CACHE` constant
  in `public/sw.js` (the shell is cache-first).

### Run all checks

```bash
npm run check-all      # OFFLINE gate: lint → test → build → fallow:gate (never touches Supabase)
npm run check-all:live # + test:db - MUTATES the linked project; run deliberately
npm run test:coverage  # enforced thresholds; run and report separately
npm run advisor-all    # spellcheck → check-deps → fallow → test:coverage
npm run test:e2e       # browser e2e (Edge channel)
```

`fallow:gate` = `fallow` (dead code must stay at zero; complexity is `warn`
until the refactor plan lands) + `fallow dupes --fail-on-issues`. Config and
the rationale for every ignore live in `.fallowrc.jsonc`; `src/lib/database.types.ts`
is excluded from clone detection because it is generated. Do not add a new
suppression without a reason — `fallow` reports `stale-suppressions`.

Other advisory scripts: `audit`, `circular`, `cprettier`, `check-deps`,
`fallow`, `spellcheck`. Inspect `package.json` before describing what an
aggregate runs — a check that is not in the script did not run. Do not weaken
thresholds or remove checks to make a gate green.

## Environment

`.env` is git-ignored — each operator keeps a local copy; it is the source of
truth for dev and the local Playwright/Vitest suites; production reads the
same vars from the hosting provider.

Required:

- `VITE_SUPABASE_URL` — e.g. `https://qipvmrgieuvpygjytcpt.supabase.co`
- `VITE_SUPABASE_ANON_KEY` — public anon JWT; public by design (§9)

Optional:

- `VITE_OPERATOR_EMAIL` — overrides the default operator email
- `E2E_OPERATOR_PIN` / `E2E_OPERATOR_EMAIL` — e2e + live-DB tests
  (self-skip when unset; see `e2e/README.md`)

Both `VITE_*` vars are read once in `src/lib/supabaseClient.js`. Missing env
= lazy client = `configError` on the login screen (no crash). Don't add env
vars without a guard there.

## Things to be careful about

- **Coverage is thin** (global 10%; floors: `api.js` 40/30, `validation/**`
  50/50, `handlers/**` 30/20). Add tests when changing `lib/`, handlers,
  auth, state composition, or modal wiring — don't assume the suite
  exercises a changed path.
- **`useBusy` filters SyntheticEvents** — custom async wrappers must do the
  same or re-entry passes DOM events into mappers.
- **`version` is the frontend OCC guard** — skipping it on an update path
  lets concurrent tabs silently overwrite each other. Financial RPCs
  additionally require transactional row locks.
- **Toast timer is tracked by id** (`useAppUi.toast$`) — don't replace it
  with a naive `setTimeout` (leaks + stale toasts).
- **`generateDailyLogsForDate` runs four parallel queries** then batched
  upserts; don't refactor to a sequential loop (kills the Generate button).
- **`bills` refetches are month-scoped** (`getBills { month: billMonth }`) —
  an unscoped refetch overwrites `state.bills` with every month and corrupts
  the Billing KPIs.
- **Payments patch state locally** from the RPC result (`setBills(prev => …)`)
  — no redundant full-month refetch (it produced double toasts on failure).
- **Service worker: never cache `/api` or `/functions`** — security fix baked
  into the SW (it routes every `supabase.co` host to pass-through). The cache
  name is generated per build by `scripts/patch-sw.mjs`; a missing git HEAD
  makes it **throw** rather than reuse a shared name, so the failure mode is a
  red build instead of operators pinned to a stale shell.
- **CSP in `index.html`** — new external origins (fonts, APIs) must be
  allowlisted there; scripts stay classic or self-hosted modules.
- **DEFAULT PRIVILEGES no longer grant TABLES + SEQUENCES to `anon`** — the
  20261108185027 migration revoked them (and revoked `update_updated_at_column()`
  from PUBLIC). Since 20261121205118 they grant CRUD (not ALL) to
  `authenticated` for TABLES and `USAGE/SELECT` for SEQUENCES. New tables
  start closed: a migration that creates a table must grant explicitly to
  `authenticated`/`service_role` in the same migration, and RLS must be
  enabled + forced before any grant lands (§13).

## 🗄️ Database migrations & schema context

### AI agent context rules (strict)

**DO NOT** read historical migrations to infer the current database — they
contain superseded columns, policies, grants, and function definitions.

Use only the present-state artifacts for discovery:

1. `supabase/schema.sql` — compiled tables, constraints, policies, grants,
   functions, triggers.
2. `src/lib/database.types.ts` — generated columns, relationships, RPC
   signatures; the primary contract for frontend code.

`supabase/migrations/` is a historical ledger; the generated artifacts remain
the discovery source. The only migration **you create during the current task**
may be edited; never inspect older ones for context. Review the generated
artifacts after applying.

**Migration history drift (2026-11-28)**: the baseline files were squashed into
`schema.sql`, so the remote project can record versions whose files no longer
exist locally. `db push` then fails with "Remote migration versions not found
in local migrations directory". The CLI's own remedy — `supabase migration
repair --status reverted <versions>` (marking already-applied baseline versions
reverted in the remote history table) — was used to unblock the push and is the
documented path here: it does not change schema, only the history bookkeeping.
`db pull` does NOT fix this; it only adds a new schema migration.

`npm run db:sync` = `db:dump` + `db:types`. **`db:dump` needs Docker** (it runs
a local postgres to normalize the dump). With Docker unavailable, run
`npm run db:types` alone (that is a pure `--linked` connection), and expect
`schema.sql` to be left behind by the failed dump — restore it from git rather
than hand-editing it.

### Migration workflow rules (humans & AI)

1. **Never use the Supabase Table Editor UI.** Every schema change is SQL.
2. `npm run db:new <descriptive_name>`; never modify a committed or deployed
   migration.
3. Verify columns, RPC signatures, policy names, grants against the generated
   artifacts **before** writing the migration.
4. Apply with `supabase db push` (or `npm run db:push`). No dashboard pasting
   unless the user explicitly requests an emergency hotfix.
5. Wrong after applying → a new corrective migration; never rewrite history.
6. `npm run db:sync` after pushing; never hand-edit `schema.sql` or
   `database.types.ts`.
7. Review the regenerated artifacts for stale overloads, permissive policies,
   grants to `anon`, invalid triggers, missing constraints, type drift.
8. Commit the migration + both regenerated artifacts together.
