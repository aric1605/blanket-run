# PHASE 8 REPORT — Collection-Point Inventory Management

**Owner:** Aric (Person A)  
**Branch:** `aric`  
**Date:** 2026-12-19  
**Status:** Complete — awaiting review gate approval before starting Phase 9  
**AWS Deployment / Commit / Push / Merge:** None performed in Phase 8

---

## 1. Repository Synchronisation

- **Starting branch:** `aric`
- **Latest commit hash:** `93b147e` (`feat: implement shelter need editing and closure`; preceded by `52be293 feat: implement atomic claim cancellation and volunteer UI` and `f13846b Fix CORS preflight handling`).
- **Remote fetched:** Yes (`git fetch origin`). Neither `origin/aditya` nor `origin/mvp-integration` had any ahead commits.
- **Conflicts encountered:** None.
- **Preserved untracked deployment artifacts:** `backend-deploy/` and `backend-deployment.zip` were left untouched and uncommitted.

---

## 2. Objective

Implement **Phase 8 — Collection-Point Inventory Management** (A21–A28):

- Harden the existing `PATCH /stock/{id}` endpoint to protect allocated/delivered quantities and enforce concurrency safety against claim creation and cancellation without changing the API contract or database schema.
- Build a dedicated `EditStockDialog` component with quick adjustment controls (`-10`, `-5`, `-1`, `+1`, `+5`, `+10`), direct total quantity input, and live delta/projected-available preview.
- Update `Collection.jsx` to use `EditStockDialog`, accurately label `quantity - availableQuantity` as **"Allocated / Delivered"** (never mislabeling historically delivered stock as active reservations), and separate mutation errors from post-mutation refresh failures.
- Do not modify `backend/index.mjs`, `Volunteer.jsx`, `Shelter.jsx`, `App.jsx`, `App.css`, or `api.js`.

---

## 3. Existing Implementation Analysis

- **`backend/index.mjs:59–62`:** Already registers `GET /stock`, `POST /stock`, and `PATCH /stock/:id`. Left completely untouched (preserving the live CORS `OPTIONS` fix).
- **`backend/routes/stock.mjs`:** Already implemented `PATCH /stock/{id}` with strict `["quantity"]` allowlist, relative `delta` adjustment of `availableQuantity`, `#quantity = :expectedQuantity` conditional update, `#availableQuantity >= :decrease` guard on reductions, and `ConditionalCheckFailedException` reclassification. Gaps addressed in Phase 8:
  - Missing pre-flight bounds check (`availableQuantity < 0 || availableQuantity > quantity`).
  - Missing `#availableQuantity >= :zero` condition on stock increases (`delta > 0`).
  - Re-read on `ConditionalCheckFailedException` lacked `ConsistentRead: true`.
  - Error messages used `"reserved quantity"` instead of `"allocated/delivered quantity"`.
- **`frontend/src/pages/Collection.jsx`:** Previously used an inline edit form, lacked quick adjustment controls, lacked a summary stat card for `Allocated / Delivered`, mislabeled `quantity - availableQuantity` as `"Reserved Stock"`, and did not separate refresh errors from mutation success.

---

## 4. Atomic Task Status

| Task | Description | Status | Notes |
|---|---|---|---|
| A21 | Implement stock modification endpoint | COMPLETE | Existing `PATCH /stock/{id}` hardened (API contract unchanged) |
| A22 | Allow increasing stock | COMPLETE | Increases both `quantity` and `availableQuantity` by `delta` with `#availableQuantity >= :zero` |
| A23 | Allow reducing unreserved stock | COMPLETE | Reduces unallocated stock down to `availableQuantity = 0` (`newQuantity >= allocatedOrDelivered`) |
| A24 | Protect already reserved/allocated quantities | COMPLETE | Pre-flight + `#availableQuantity >= :decrease` guard; accurately termed `allocated/delivered` |
| A25 | Implement concurrency-safe inventory updates | COMPLETE | `#quantity = :expectedQuantity`, `#availableQuantity >= :decrease` / `:zero`, and `ConsistentRead: true` re-read on conflict |
| A26 | Add edit-stock dialog | COMPLETE | Created `EditStockDialog.jsx` and `EditStockDialog.css` |
| A27 | Add inventory adjustment controls | COMPLETE | Quick buttons (`-10`, `-5`, `-1`, `+1`, `+5`, `+10`) clamped to `[minQuantity, MAX_QUANTITY]` + direct numeric input + live delta preview |
| A28 | Display inventory quantities correctly | COMPLETE | Displays `Total Stock`, `Available Stock`, and `Allocated / Delivered` (stat card + stock cards + dialog note clarifying claimed/picked-up/delivered units) |

---

## 5. Files Created

- `frontend/src/components/stock/EditStockDialog.jsx` — Accessible modal dialog (`role="dialog"`, `aria-modal="true"`, Escape/backdrop close) with quick adjustment buttons, direct total quantity input, live change/projected-available preview, and validation.
- `frontend/src/components/stock/EditStockDialog.css` — Scoped `stock-edit-*` and `stock-adjust-*` styles.
- `docs/reports/PHASE_8_REPORT.md` — This report.

---

## 6. Files Modified

- `backend/routes/stock.mjs`:
  - Added pre-flight bounds check (`existing.availableQuantity < 0 || existing.availableQuantity > existing.quantity`) returning `409 INVALID_QUANTITY_INVARIANT`.
  - Added `#availableQuantity >= :zero` (`:zero = 0`) to `ConditionExpression` when `delta > 0`.
  - Added `ConsistentRead: true` to the `GetCommand` re-read inside the `ConditionalCheckFailedException` catch block.
  - Updated error message terminology from `"reserved quantity"` to `"allocated/delivered quantity"`.
- `backend/tests/stock.test.mjs`:
  - Asserted `#availableQuantity >= :zero` / `:zero = 0` on stock increases.
  - Asserted `ConsistentRead: true` on conflict re-read.
  - Added test rejecting out-of-bounds `availableQuantity` (`-1`, `31`) with `409 INVALID_QUANTITY_INVARIANT`.
  - Added concurrency test simulating a claim cancellation restoring 10 units right before a stock decrease (`quantity: 30 -> 15`), verifying restored stock is preserved (`availableQuantity: 15`) and never exceeds `quantity`.
- `frontend/src/pages/Collection.jsx`:
  - Replaced inline edit form with `EditStockDialog` (keyed by `editingStock.id`).
  - Added **Allocated / Delivered** summary stat card alongside **Total Stock** and **Available Stock**.
  - Updated card labels to `"Allocated / Delivered: X"` (removing the misleading `"Reserved Stock"` label).
  - Separated mutation `try/catch` from `loadStock({ silent: true, suppressError: true })` refresh errors (same pattern as Phases 6 & 7).
  - Trigger button labeled **Adjust Inventory** (disabled while saving that item).

*(Not modified: `backend/index.mjs`, `backend/db.mjs`, `backend/routes/needs.mjs`, `backend/routes/claims.mjs`, `frontend/src/services/api.js`, `frontend/src/pages/Volunteer.jsx`, `frontend/src/pages/Shelter.jsx`, `frontend/src/App.jsx`, `frontend/src/App.css`, `backend-deploy/`, `backend-deployment.zip`.)*

---

## 7. API Contract

Unchanged from Phase 3:

- **Endpoint:** `PATCH /stock/{id}`
- **Request Body:** `{ "quantity": 40 }` (strict allowlist `["quantity"]`; `availableQuantity` is never accepted from clients)
- **Success (`200 OK`):** Updated stock object directly (`id`, `collectionPoint`, `item`, `quantity`, `availableQuantity`, `createdAt`, `updatedAt`)
- **Errors (`{ error: { code, message } }`):**
  - `400` (`INVALID_ID`, `EMPTY_BODY`, `INVALID_JSON`, `NO_UPDATES`, `INVALID_FIELD`, `INVALID_QUANTITY`)
  - `404` (`STOCK_NOT_FOUND`)
  - `409` (`INVALID_QUANTITY_INVARIANT`, `INVALID_QUANTITY_REDUCTION`, `CONFLICT`)
  - `500` (`INTERNAL_ERROR`)

---

## 8. DynamoDB Concurrency & Invariants

`PATCH /stock/{id}` protects all stock accounting invariants without adding new fields:

- **Invariant:** `0 <= availableQuantity <= quantity`; `allocatedOrDelivered = quantity - availableQuantity` (includes `CLAIMED`, `PICKED_UP`, and `DELIVERED` units).
- **Increase (`delta > 0`):**
  - `SET #updatedAt = :updatedAt, #quantity = :newQuantity, #availableQuantity = #availableQuantity + :delta`
  - `ConditionExpression: attribute_exists(#id) AND #quantity = :expectedQuantity AND #availableQuantity >= :zero`
- **Decrease (`delta < 0`, `decrease = -delta`):**
  - `SET #updatedAt = :updatedAt, #quantity = :newQuantity, #availableQuantity = #availableQuantity - :decrease`
  - `ConditionExpression: attribute_exists(#id) AND #quantity = :expectedQuantity AND #availableQuantity >= :decrease`
- **No-op (`delta === 0`):**
  - `SET #updatedAt = :updatedAt`
  - `ConditionExpression: attribute_exists(#id) AND #quantity = :expectedQuantity`
- **Concurrency matrix:**
  - *Concurrent `POST /claims` during increase:* Claim decrements `availableQuantity`; `PATCH` still succeeds and adds `+delta`, preserving the claim's decrement.
  - *Concurrent `POST /claims` during decrease:* `#availableQuantity >= :decrease` rejects `PATCH` if remaining unallocated stock is insufficient; re-reads with `ConsistentRead: true` and returns `409 INVALID_QUANTITY_REDUCTION`.
  - *Concurrent `PATCH /claims/{id}` `{ status: "CANCELLED" }` during increase or decrease:* Restored stock is preserved in `availableQuantity`, and because `latestAvailable <= expectedQuantity`, `newAvailable = latestAvailable - decrease <= expectedQuantity - decrease = newQuantity`.
  - *Concurrent `PATCH /stock/{id}`:* `#quantity = :expectedQuantity` ensures only one edit wins; the other re-reads with `ConsistentRead: true` and returns `409 CONFLICT` (or `409 INVALID_QUANTITY_REDUCTION` if applicable).

---

## 9. Frontend Implementation

- **`EditStockDialog.jsx`:**
  - Shows **Total**, **Available**, and **Allocated / Delivered** stats plus note: *"Allocated / Delivered includes claimed, picked-up, and already delivered units and is always preserved by the backend."*
  - Quick buttons (`-10`, `-5`, `-1`, `+1`, `+5`, `+10`) adjust the input cleanly while clamping to `[minQuantity, 10000]` and disabling buttons that would clamp to the same value.
  - Live preview shows `Change` and `Projected available` (clearly a preview; backend remains authoritative).
  - Submits only `{ quantity: parsedQuantity }`.
  - Disables all controls while `isSaving`.
- **`Collection.jsx`:**
  - Displays three summary stats: `Total Stock`, `Available Stock`, `Allocated / Delivered`.
  - Every card displays `Total Stock`, `Available Stock`, `Allocated / Delivered`, and an **Adjust Inventory** button.
  - Separates mutation `try/catch` from post-mutation `loadStock({ silent: true, suppressError: true })` so a failed refresh never falsely reports a failed update.

---

## 10. Merge-Conflict Assessment

- **Shared files modified:** `Collection.jsx` only (Person B's original MVP page; Phase 8 dialog/controls are isolated inside `frontend/src/components/stock/*`).
- **Files NOT modified:** `backend/index.mjs`, `frontend/src/pages/Volunteer.jsx`, `frontend/src/pages/Shelter.jsx`, `frontend/src/App.jsx`, `frontend/src/App.css`, `frontend/src/services/api.js`.
- **Overlap with Aditya's work:** Minimal — no Volunteer, search/filter, or global CSS files were touched.

---

## 11. Verification

### Commands executed
```powershell
node --check backend/routes/stock.mjs
node --test backend/tests/stock.test.mjs
node --test frontend/tests/api.test.mjs
npm --prefix frontend run lint
npm --prefix frontend run build
Select-String -Path "frontend\src\pages\Collection.jsx","frontend\src\components\stock\EditStockDialog.jsx","backend\routes\stock.mjs" -Pattern "reserved" -CaseSensitive:$false
git status --short
git diff --stat
```

### Actual results
- `node --check backend/routes/stock.mjs`: exited `0`.
- `node --test backend/tests/stock.test.mjs` (`STOCK_TEST_EXIT=0`): **16/16 passed across 3 suites** (`360.2205ms`).
- `node --test frontend/tests/api.test.mjs` (`API_TEST_EXIT=0`): **6/6 passed** (`173.7328ms`).
- `npm --prefix frontend run lint` (`LINT_EXIT=0`): **0 errors, 0 warnings**.
- `npm --prefix frontend run build` (`BUILD_EXIT=0`): built cleanly in `256ms` (`dist/assets/index-DrT9JF4M.css 12.42 kB`, `dist/assets/index-CvdwD5zV.js 258.24 kB`).
- Terminology scan for `"reserved"` across `Collection.jsx`, `EditStockDialog.jsx`, and `stock.mjs`: only 1 substring match (`"preserved"` in `EditStockDialog.jsx:108`).

### Not performed
- Full regression suite (`needs.test.mjs`, `claims.test.mjs`, `router.test.mjs`) was not re-run (none of those files were modified).
- No live AWS deployment, no live DynamoDB execution, and no browser E2E click testing were performed.

---

## 12. AWS Impact

- **New AWS resources required:** None.
- **IAM changes required:** None.
- **Environment variables required:** None.
- **Deployment changes required later:** Redeploy `backend/` to Lambda `BlanketRun-API` and redeploy frontend via Amplify once authorised.

---

## 13. Known Limitations and Assumptions

1. **Historical vs. active breakdown not stored:** `BlanketRun-Stock` does not distinguish active reservations (`CLAIMED` / `PICKED_UP`) from `DELIVERED` units without scanning `BlanketRun-Claims`. Accurate terminology (`Allocated / Delivered`) is used instead of modifying the schema.
2. **Minimum quantity = 1:** `PATCH /stock/{id}` enforces `validateQuantity` (`>= 1`), so a collection point cannot set total stock to `0` (it can reduce unallocated stock so `availableQuantity` becomes `0` when at least 1 unit is allocated/delivered).
3. **Mocked DynamoDB only:** Live AWS verification is deferred until authorised deployment.
4. **No browser UI test automation:** `EditStockDialog` was verified via ESLint and Vite build only.

---

## 14. Final Git Status

- **Branch:** `aric` (HEAD `93b147e`)
- **Modified tracked files:**
  - `backend/routes/stock.mjs`
  - `backend/tests/stock.test.mjs`
  - `frontend/src/pages/Collection.jsx`
- **New untracked Phase 8 files:**
  - `frontend/src/components/stock/EditStockDialog.jsx`
  - `frontend/src/components/stock/EditStockDialog.css`
  - `docs/reports/PHASE_8_REPORT.md`
- **Preserved pre-existing untracked deployment artifacts (untouched):** `backend-deploy/`, `backend-deployment.zip`.
- **Diff summary (prior to writing this report):** `3 files changed, 170 insertions(+), 152 deletions(-)`.

Nothing was committed, pushed, merged, or deployed.

---

## 15. Next Phase

Next planned phase: **Phase 9 — Low-Stock Intelligence** (A29–A32: low-stock threshold, insufficient available supply identification, supply-demand gaps by item, shortage API/data contract for Aditya's indicators).

**STOP: Do not begin Phase 9, do not deploy to AWS, and do not commit/push until this report has been reviewed and explicitly approved.**
