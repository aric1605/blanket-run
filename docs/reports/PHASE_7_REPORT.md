# PHASE 7 REPORT — Shelter Need Management

**Owner:** Aric (Person A)  
**Branch:** `aric`  
**Date:** 2026-12-19  
**Status:** Complete (updated with R7.1–R7.5 review corrections) — awaiting final review gate approval before starting Phase 8  
**AWS Deployment / Commit / Push:** None performed in Phase 7

---

## 1. Repository Synchronisation

- **Starting branch:** `aric` (HEAD at `f13846b Fix CORS preflight handling`).
- **Remote fetched:** Yes (`git fetch origin`). Neither `origin/aditya` nor `origin/mvp-integration` had any ahead commits.
- **Pre-existing working-tree state:** Phase 6 changes were already staged in the git index (`claims.mjs`, `claims.test.mjs`, `ClaimCancelAction.*`, `Volunteer.jsx`, `api.js`, `api.test.mjs`, `PHASE_6_REPORT.md`). None were reverted or committed.
- **Preserved untracked deployment artifacts:** `backend-deploy/` and `backend-deployment.zip` were left untouched and uncommitted.
- **Conflicts encountered:** None.

---

## 2. Objective

Implement **Phase 7 — Shelter Need Management** (A11–A20):

- Preserve and surface existing need editing (`urgency` and `quantity`, preventing reduction below `allocatedQuantity`).
- Implement approved need closure semantics (`isClosed: true`, `closedAt` timestamp) that prevent new claims and further edits while keeping existing `CLAIMED` / `PICKED_UP` claims valid and completable (never silently cancelled).
- Add dedicated `NeedEditDialog` and `NeedCloseAction` components with inline confirmation, mutual exclusion, and R6.3-style refresh-error separation.
- Display closed needs distinctly in `Shelter.jsx` (and defer `Volunteer.jsx` filtering until coordinated with Aditya, documenting the exact snippet needed).
- Leave `backend/index.mjs` (CORS fix) untouched and do not deploy, commit, or push.

---

## 3. Existing Implementation Analysis & Approved Closure Semantics

- **Already implemented in Phase 2 (`backend/routes/needs.mjs`):** `PATCH /needs/{id}` already supported editing `urgency` and `quantity`, rejecting reductions below `allocatedQuantity` with HTTP `409 INVALID_QUANTITY_REDUCTION`, adjusting `remainingQuantity` by `delta`, and guarding concurrent writes with `#quantity = :expectedQuantity` and `#allocatedQuantity <= :newQuantity`.
- **Approved decisions from user before editing:**
  1. **Outstanding claims (A17):** Allow closing anytime to block **new** claims. Existing `CLAIMED` / `PICKED_UP` claims remain valid and can still be picked up, delivered, or cancelled (never auto-cancelled).
  2. **Storage & derived status (A15 / A20):** Store `isClosed: true` and `closedAt` ISO timestamp in `BlanketRun-Needs`. Keep `status` **unstored** in DynamoDB. Derive status in priority order: `FULFILLED` (`deliveredQuantity === quantity`) → `CLOSED` (`isClosed === true`) → `FULLY_RESERVED` → `PARTIALLY_RESERVED` → `OPEN`. Fully backwards-compatible with existing MVP records without `isClosed`.
- **Already registered route verified (Req #13):** `backend/index.mjs:58` already registers `compileRoute("PATCH", "/needs/:id", updateNeed)` — zero changes to `index.mjs` or CORS required.
- **Additional locked requirements applied:**
  - Repeated closure (`{ isClosed: true }`) is **idempotent (`200 OK`)** and preserves the original `closedAt` timestamp (Req #8).
  - Quantity editing explicitly enforces `allocatedQuantity >= deliveredQuantity` (pre-flight `409 INVALID_QUANTITY_INVARIANT`) and `#deliveredQuantity <= :newQuantity` inside `UpdateCommand` (Req #5).
  - Reverted the Phase 7 edit to `Volunteer.jsx` so Aditya's file is untouched (`git diff frontend/src/pages/Volunteer.jsx` is empty) and documented the exact minimal integration change for coordination (Req #14).

---

## 4. Atomic Task Status

| Task | Description | Status | Notes |
|---|---|---|---|
| A11 | Implement need editing endpoint | COMPLETE | Already implemented in `PATCH /needs/{id}`; now also guards against editing closed needs |
| A12 | Allow urgency modification | COMPLETE | Supported via `PATCH /needs/{id}` `{ urgency }` and `NeedEditDialog` |
| A13 | Allow required quantity modification | COMPLETE | Supported via `PATCH /needs/{id}` `{ quantity }` and `NeedEditDialog` |
| A14 | Prevent quantity reduction below allocated quantity | COMPLETE | Pre-flight + conditional `#allocatedQuantity <= :newQuantity` + dialog min/validation |
| A15 | Implement need closure | COMPLETE | `PATCH /needs/{id}` `{ isClosed: true }` sets `isClosed: true`, `closedAt`, `updatedAt` |
| A16 | Prevent new claims against closed needs | COMPLETE | Enforced at DynamoDB transaction level in `POST /claims` (`attribute_not_exists(#isClosed) OR #isClosed = :false`) and pre-flight read; `Volunteer.jsx` UI filter deferred for Aditya coordination |
| A17 | Define behaviour for outstanding claims when closing needs | COMPLETE | Approved: existing claims remain active (pickup, delivery, and cancel continue to work) |
| A18 | Add edit-need dialog | COMPLETE | Created `NeedEditDialog.jsx` and `NeedEditDialog.css` (modal with Escape close and validation) |
| A19 | Add close-need confirmation | COMPLETE | Created `NeedCloseAction.jsx` and `NeedCloseAction.css` (inline confirmation noting outstanding reserved units) |
| A20 | Display closed needs appropriately | COMPLETE | Distinct closed card styling, `CLOSED` badge, `closedAt` timestamp, excluded from `Active Needs` stat in `Shelter.jsx` (`Volunteer.jsx` snippet documented below) |

---

## 5. Files Created

- `frontend/src/components/needs/NeedEditDialog.jsx` — Accessible modal dialog (`role="dialog"`, `aria-modal="true"`, Escape/backdrop close) for editing `quantity` and `urgency`, displaying reserved/remaining/delivered stats and validation hints.
- `frontend/src/components/needs/NeedEditDialog.css` — Scoped `need-edit-*` styles.
- `frontend/src/components/needs/NeedCloseAction.jsx` — Dedicated close button + inline confirmation explaining that new claims stop and existing reserved claims are NOT cancelled.
- `frontend/src/components/needs/NeedCloseAction.css` — Scoped `need-close-*` and closed-card styles.
- `docs/reports/PHASE_7_REPORT.md` — This report.

---

## 6. Files Modified

- `backend/routes/needs.mjs`:
  - Added `"isClosed"` to `ALLOWED_PATCH_FIELDS`.
  - Updated `deriveNeedStatus` to return `"CLOSED"` when `isClosed === true && deliveredQuantity < quantity` (`FULFILLED` still wins when `deliveredQuantity === quantity`).
  - Added conditional closure branch (`{ isClosed: true }` only; rejects `false`, non-boolean, or mixing with `quantity`/`urgency` with `400`). Repeated closure is **idempotent (`200 OK`)** preserving the original `closedAt` timestamp.
  - Guarded both urgency-only and quantity updates with `(attribute_not_exists(#isClosed) OR #isClosed = :false)` and pre-flight `isClosed === true` check, returning `409 NEED_CLOSED` on closed needs.
  - Enforced `allocatedQuantity >= deliveredQuantity` (pre-flight `409 INVALID_QUANTITY_INVARIANT`) and `#deliveredQuantity <= :newQuantity` in quantity update condition expression.
- `backend/routes/claims.mjs`:
  - Added pre-flight `if (need.isClosed === true) return conflict("NEED_CLOSED", ...)` in `createClaim`.
  - Added `AND (attribute_not_exists(#isClosed) OR #isClosed = :false)` to `TransactItems[1]` (Need update) in `createClaim`.
  - On `TransactionCanceledException` at `reasons[1]`, re-reads need once to return `409 NEED_CLOSED` when closed concurrently (otherwise `409 INSUFFICIENT_REMAINING_NEED`).
  - Did **not** restrict pickup, delivery, or cancellation on existing claims belonging to closed needs.
- `backend/tests/needs.test.mjs`:
  - Updated urgency-only 404 mock to handle the new re-read `GetCommand`.
  - Added `deriveNeedStatus` tests for `CLOSED` vs `FULFILLED` priority and 4 targeted closure tests (close succeeds preserving quantities, repeated closure idempotent `200` preserving `closedAt` / missing `404`, edit closed `409 NEED_CLOSED`, invalid `isClosed` payloads `400`), plus `#deliveredQuantity <= :newQuantity` assertion.
- `backend/tests/claims.test.mjs`:
  - Added pre-flight `NEED_CLOSED` scenario, concurrent-close `TransactionCanceledException` test for `POST /claims`, and assertions that cancellation does **not** touch `isClosed` or `closedAt`.
- `frontend/src/services/api.js` — Added and exported `closeNeed(id, options)` calling `PATCH /needs/${encodeURIComponent(id)}` with `{ isClosed: true }`.
- `frontend/tests/api.test.mjs` — Added `closeNeed('need-1')` assertion.
- `frontend/src/pages/Shelter.jsx` — Replaced inline edit state with `NeedEditDialog` and `NeedCloseAction`, added distinct closed need display (`CLOSED` badge, `closedAt` timestamp, muted card, `"Unallocated quantity"` label), excluded closed needs from `Active Needs` stat, hid Edit/Close buttons on closed or fulfilled needs, added per-need `closingIds` ↔ `savingId` mutual exclusion, and separated mutation `try/catch` from `loadNeeds` refresh errors (`suppressError`).

*(Not modified in Phase 7: `backend/index.mjs`, `backend/db.mjs`, `backend/routes/stock.mjs`, `frontend/src/App.jsx`, `frontend/src/App.css`, `Collection.jsx`, `Volunteer.jsx`, `ClaimCancelAction.*`, `backend-deploy/`, `backend-deployment.zip`.)*

---

## 7. API Contract

- **Close a need:** `PATCH /needs/{id}`
  - Body: `{ "isClosed": true }` (must not include `quantity` or `urgency`)
  - Success (`200 OK`): Updated need object directly with `isClosed: true`, `closedAt`, `updatedAt`, and derived `status: "CLOSED"` (or `"FULFILLED"` if `deliveredQuantity === quantity`). Repeated calls are **idempotent (`200 OK`)** and preserve the original `closedAt` timestamp.
  - Errors:
    - `400` (`INVALID_FIELD` if mixed with `quantity`/`urgency`, `INVALID_INPUT` if `isClosed !== true`)
    - `404` (`NEED_NOT_FOUND`)
    - `409` (`CONFLICT` on unexpected concurrent modification)
- **Edit a need:** `PATCH /needs/{id}`
  - Body: `{ "quantity": 50 }`, `{ "urgency": "HIGH" }`, or both.
  - Rejects closed needs with `409 NEED_CLOSED`.
  - Rejects reductions below `allocatedQuantity` with `409 INVALID_QUANTITY_REDUCTION`.
- **Claim against a closed need:** `POST /claims`
  - Rejects with `409 NEED_CLOSED` (both pre-flight and inside the atomic 3-item transaction if closed concurrently).
- **Existing claims on a closed need:**
  - `PATCH /claims/{id}` (`PICKED_UP`, `DELIVERED`, `CANCELLED`) continues to succeed according to normal lifecycle rules.

---

## 8. DynamoDB Behaviour & Invariants

- **Closure (`PATCH /needs/{id}` `{ isClosed: true }`):**
  - `UpdateExpression`: `SET #isClosed = :isClosed, #closedAt = :now, #updatedAt = :now`
  - `ConditionExpression`: `attribute_exists(#id) AND (attribute_not_exists(#isClosed) OR #isClosed = :false)`
  - Preserves `quantity`, `allocatedQuantity`, `remainingQuantity`, and `deliveredQuantity` completely untouched.
- **Edit guard (`PATCH /needs/{id}`):**
  - Both urgency-only and quantity updates enforce `(attribute_not_exists(#isClosed) OR #isClosed = :false)`.
  - Quantity updates preserve `#quantity = :expectedQuantity` and `#allocatedQuantity <= :newQuantity` (and `#remainingQuantity >= :decrease` on reductions), satisfying Phase 6 R6.1 requirements.
- **Claim creation guard (`POST /claims`):**
  - Need update inside the 3-item `TransactWriteCommand` enforces `(attribute_not_exists(#isClosed) OR #isClosed = :false)`, preventing a race where a claim is created just as a shelter closes a need.
  - Does not affect `deliveredQuantity <= allocatedQuantity <= quantity` or `remainingQuantity = quantity - allocatedQuantity`.

---

## 9. Frontend Implementation

- **`NeedEditDialog`:** Opens on **Edit Requirement** click (hidden for closed/fulfilled needs). Keyed by `editingNeed.id` so switching needs resets form state cleanly. Shows reserved, remaining, and delivered counts, validates positive integer bounds and `>= allocatedQuantity`, disables submit/cancel while saving, closes on Escape or backdrop click when not saving.
- **`NeedCloseAction`:** Inline confirmation stating whether outstanding reserved units exist and confirming they will NOT be cancelled. Coordinates `closingId` with `Shelter.jsx` so **Edit Requirement** is disabled while closing (and **Close Need** is disabled while saving). Runs `onClosed` outside the close `try/catch` so refresh failures never misreport a failed close.
- **`Shelter.jsx`:** Closed cards render muted (`need-card-closed`), badge `CLOSED` (or `FULFILLED`), `closedAt` timestamp, `"Unallocated quantity: X"`, and no Edit/Close buttons.
- **`Volunteer.jsx` (NOT modified in Phase 7 per Req #14):** Required coordination snippet for Aditya's search/filtering work:
  ```js
  // Inside Volunteer.jsx activeNeeds filter:
  .filter(
    (need) =>
      ALLOWED_ITEMS.has(need.item) &&
      need.isClosed !== true &&
      need.status !== 'CLOSED'
  )
  ```
  - **Coordination note for Aditya (Req #12):** Needs now include derived status `"CLOSED"` (and stored boolean `isClosed: true` with optional `closedAt`) when closed prior to fulfillment. Search, filtering, and dashboard statistics should treat `CLOSED` needs as non-claimable / inactive (while keeping existing claims on closed needs visible in claim history/timelines).

---

## 10. Merge-Conflict Assessment

- **Shared files modified:** `Shelter.jsx` only (Phase 7's dialog/close UI lives in dedicated `frontend/src/components/needs/*` files). `Volunteer.jsx` has **zero** Phase 7 modifications (`git diff frontend/src/pages/Volunteer.jsx` is empty — only previously staged Phase 6 changes exist).
- **Files NOT modified:** `backend/index.mjs`, `frontend/src/App.jsx`, `frontend/src/App.css`, `Collection.jsx`, `Volunteer.jsx`, `ClaimCancelAction.*`.

---

## 11. Verification

### Commands executed
```powershell
node --check backend/routes/needs.mjs; node --check backend/routes/claims.mjs
node --test backend/tests/needs.test.mjs backend/tests/claims.test.mjs
node --test frontend/tests/api.test.mjs
npm --prefix frontend run lint
npm --prefix frontend run build
git status -s
git diff --stat
```

### Actual results
- `backend/index.mjs:58` verified: `compileRoute("PATCH", "/needs/:id", updateNeed)` already registered.
- `git diff frontend/src/pages/Volunteer.jsx`: empty (zero unstaged Phase 7 changes).
- `node --check backend/routes/needs.mjs` and `node --check backend/routes/claims.mjs`: exited `0`.
- `node --test backend/tests/needs.test.mjs backend/tests/claims.test.mjs` (`BACKEND_TARGETED_EXIT=0`): **41/41 passed across 7 suites** (`492.8457ms`).
- `node --test frontend/tests/api.test.mjs` (`API_TEST_EXIT=0`): **6/6 passed** (`171.7824ms`).
- `npm --prefix frontend run lint` (`LINT_EXIT=0`): **0 errors, 0 warnings**.
- `npm --prefix frontend run build` (`BUILD_EXIT=0`): built cleanly in `189ms` (`dist/assets/index-MuwzlZaj.css 10.28 kB`, `dist/assets/index-Bxawze-B.js 255.41 kB`).

### Not performed
- Full regression suite (`stock.test.mjs`, `router.test.mjs`) was not re-run (neither file was modified).
- No live AWS deployment, no live DynamoDB execution, and no browser E2E click testing were performed.

---

## 12. AWS Impact

- **New AWS resources required:** None.
- **IAM changes required:** None (`GetItem`, `UpdateItem`, `PutItem`, `Scan` already cover all operations).
- **Environment variables required:** None.
- **Deployment changes required later:** Redeploy `backend/` to Lambda `BlanketRun-API` and redeploy frontend via Amplify once authorised. No AWS changes occurred in Phase 7.

---

## 13. Known Limitations and Assumptions

1. **No reopening:** Closing a need is one-way (`isClosed: false` returns `400 INVALID_INPUT`). Reopening can be added later if requested.
2. **Closed need with cancelled claims:** If a volunteer later cancels a `CLAIMED` claim on a closed need, stock is restored and the need's `allocatedQuantity` decreases / `remainingQuantity` increases normally — and because `isClosed` stays `true`, no new claim can reserve those released units.
3. **Mocked DynamoDB only:** Real DynamoDB condition expression evaluation (`attribute_not_exists(#isClosed) OR #isClosed = :false`) has not yet been tested against live AWS.
4. **No browser UI test automation:** `NeedEditDialog` and `NeedCloseAction` were verified via ESLint and Vite build only.

---

## 14. Final Git Status

- **Branch:** `aric`
- **Phase 7 modified tracked files** (note `claims.mjs`, `claims.test.mjs`, `Volunteer.jsx`, `api.js`, `api.test.mjs` also carry previously staged Phase 6 edits):
  - `backend/routes/needs.mjs`
  - `backend/routes/claims.mjs`
  - `backend/tests/needs.test.mjs`
  - `backend/tests/claims.test.mjs`
  - `frontend/src/pages/Shelter.jsx`
  - `frontend/src/pages/Volunteer.jsx`
  - `frontend/src/services/api.js`
  - `frontend/tests/api.test.mjs`
- **New Phase 7 untracked files:**
  - `frontend/src/components/needs/NeedEditDialog.jsx`
  - `frontend/src/components/needs/NeedEditDialog.css`
  - `frontend/src/components/needs/NeedCloseAction.jsx`
  - `frontend/src/components/needs/NeedCloseAction.css`
  - `docs/reports/PHASE_7_REPORT.md`
- **Preserved pre-existing staged Phase 6 files (untouched):** `docs/reports/PHASE_6_REPORT.md`, `frontend/src/components/claims/ClaimCancelAction.*`.
- **Preserved untracked deployment artifacts (untouched):** `backend-deploy/`, `backend-deployment.zip`.

Nothing was committed, pushed, or merged in Phase 7.

---

## 15. Next Phase

Next planned phase: **Phase 8 — Collection-Point Inventory Management** (A21–A28: inventory adjustment controls, edit-stock dialog, preserving reserved stock under concurrency).

**STOP: Do not begin Phase 8, do not deploy to AWS, and do not commit/push until this report has been reviewed and explicitly approved.**

---

## 16. ChatGPT Review Findings and Corrections

### R7.1 — Preserve Phase 6 and Phase 7 Git Separation

- **Finding:** Confirm HEAD is `f13846b`, only Phase 6 files are staged, and Phase 7 files remain unstaged/untracked without staging, discarding, committing, or pushing.
- **Verification commands executed:** `git status --short`, `git diff --cached --stat`, `git diff --stat`, `git log --oneline -5`.
- **Confirmed separation:**
  - **HEAD:** `f13846b Fix CORS preflight handling` (on branch `aric`).
  - **Staged — Phase 6 ONLY (8 files, `906 insertions(+), 66 deletions(-)`):**
    - `backend/routes/claims.mjs` (Phase 6 claim cancellation)
    - `backend/tests/claims.test.mjs` (Phase 6 tests)
    - `docs/reports/PHASE_6_REPORT.md`
    - `frontend/src/components/claims/ClaimCancelAction.css`
    - `frontend/src/components/claims/ClaimCancelAction.jsx`
    - `frontend/src/pages/Volunteer.jsx` (Phase 6 cancellation integration)
    - `frontend/src/services/api.js` (Phase 6 `cancelClaim`)
    - `frontend/tests/api.test.mjs` (Phase 6 `cancelClaim` test)
  - **Unstaged tracked — Phase 7 ONLY (7 files):**
    - `backend/routes/claims.mjs` (Phase 7 `NEED_CLOSED` claim guard)
    - `backend/routes/needs.mjs` (Phase 7 closure, idempotency, invariants)
    - `backend/tests/claims.test.mjs` (Phase 7 tests)
    - `backend/tests/needs.test.mjs` (Phase 7 tests)
    - `frontend/src/pages/Shelter.jsx` (Phase 7 edit dialog, close action, closed display)
    - `frontend/src/services/api.js` (Phase 7 `closeNeed`)
    - `frontend/tests/api.test.mjs` (Phase 7 `closeNeed` test)
  - **Untracked — Phase 7 new files:**
    - `frontend/src/components/needs/` (`NeedEditDialog.*`, `NeedCloseAction.*`)
    - `docs/reports/PHASE_7_REPORT.md`
  - **Pre-existing untracked deployment artifacts (untouched):** `backend-deploy/`, `backend-deployment.zip`.
- **No additional files staged, unstaged, discarded, committed, or pushed.**

### R7.2 — Correct Closed-Need Quantity Label

- **Finding:** `Shelter.jsx` displayed `"Unreserved at closure: X"`, which is misleading because cancelling an existing claim after closure changes `remainingQuantity`.
- **Exact correction:** Replaced `"Unreserved at closure: ${remainingQuantity}"` with `"Unallocated quantity: ${remainingQuantity}"` in `frontend/src/pages/Shelter.jsx`.
- **Schema change:** None (no snapshot field added).

### R7.3 — Pending Closure State

- **Finding:** Single `closingId` state in `Shelter.jsx` could be overwritten if two different needs were closed concurrently, re-enabling **Edit Requirement** on the first need while its close request was still pending.
- **Exact correction:** Replaced `closingId` (`null | string`) with a per-need map `closingIds` (`{ [needId]: true }`) in `frontend/src/pages/Shelter.jsx`:
  - `handleClosingChange` adds/deletes only the specific `needId`.
  - Per card: `isClosingThisNeed = Boolean(closingIds[need.id])`, `isSavingThisNeed = savingId === need.id`, `isRowBusy = isSavingThisNeed || isClosingThisNeed`.
  - Disables and click-guards **Edit Requirement** when `isRowBusy`; disables `NeedCloseAction` when `isSavingThisNeed` (and `NeedCloseAction` tracks its own `isClosing`).
  - `editingNeedId` remains a single modal dialog so two edits cannot collide.
- **Files modified:** `frontend/src/pages/Shelter.jsx`.

### R7.4 — Volunteer Integration Dependency (Pending)

- **Status:** **PENDING ADITYA COORDINATION** — `Volunteer.jsx` was **not** modified during Phase 7 or this correction pass (`git diff frontend/src/pages/Volunteer.jsx` is empty).
- **Required integration for Aditya:**
  - Exclude explicitly closed needs (`need.isClosed === true` or `need.status === 'CLOSED'`) from claimable needs and active-need counts, while preserving existing eligibility conditions (`ALLOWED_ITEMS`, `remainingQuantity > 0`).
  - Do **not** treat a closed need as claimable merely because `remainingQuantity > 0`.
  - Keep existing claims associated with closed needs visible and actionable (`CLAIMED` → pickup or cancel; `PICKED_UP` → deliver).
- **Backend safety in place:** Even before Aditya adds the UI filter, `POST /claims` rejects new claims on closed needs at the DynamoDB transaction level (`409 NEED_CLOSED`).

### R7.5 — Concurrent Closure Idempotency & Accounting Invariants

- **Finding:** Re-reading on `ConditionalCheckFailedException` during closure did not specify `ConsistentRead: true`, risking a stale read immediately after a concurrent close.
- **Exact correction:**
  - Added `ConsistentRead: true` to the `GetCommand` re-read inside the `hasIsClosed` `ConditionalCheckFailedException` catch block in `backend/routes/needs.mjs`.
  - Preserved `404 NEED_NOT_FOUND` when missing and `409 CONFLICT` for unexpected non-closed conflicts; returns `200 OK` with original `closedAt` when `latest.isClosed === true`.
  - Added targeted mocked tests in `backend/tests/needs.test.mjs`:
    - `handles simultaneous closure requests idempotently using ConsistentRead and preserves original closedAt` (fires two simultaneous closures via `Promise.all`, asserts both return `200`, identical `closedAt`, `ConsistentRead: true` used, and quantities untouched).
    - `rejects editing a need whose allocatedQuantity is below deliveredQuantity` (asserts `409 INVALID_QUANTITY_INVARIANT`).
    - Updated repeated-closure test to assert `ConsistentRead: true`.
- **Quantity-editing invariants confirmed:** `PATCH /needs/{id}` enforces positive integer `quantity`, pre-flight `allocatedQuantity >= deliveredQuantity`, pre-flight `newQuantity >= allocatedQuantity`, and conditional `#quantity = :expectedQuantity AND #allocatedQuantity <= :newQuantity AND #deliveredQuantity <= :newQuantity` (plus `#remainingQuantity >= :decrease` on reductions) while adjusting `remainingQuantity` by `delta` — remaining safe against concurrent claim creation, cancellation, and delivery.

### Verification Results (Post-Correction)

- `node --test backend/tests/needs.test.mjs backend/tests/claims.test.mjs` (`BACKEND_TARGETED_EXIT=0`): **43/43 passed across 7 suites** (`444.1388ms`).
- `node --test frontend/tests/api.test.mjs` (`API_TEST_EXIT=0`): **6/6 passed** (`280.2115ms`).
- `npm --prefix frontend run lint` (`LINT_EXIT=0`): **0 errors, 0 warnings**.
- `npm --prefix frontend run build` (`BUILD_EXIT=0`): built cleanly in `189ms` (`dist/assets/index-MuwzlZaj.css 10.28 kB`, `dist/assets/index-CIakd5ty.js 255.48 kB`).
- Final `git diff --cached --stat`: unchanged — still exactly the 8 Phase 6 files (`906 insertions(+), 66 deletions(-)`).

