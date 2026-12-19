# PHASE 5 REPORT — Frontend and Backend API Integration

**Branch:** `mvp-integration` (HEAD commit before Phase 5 edits: `97d9255 Merge remote-tracking branch 'origin/aditya' into mvp-integration`)  
**Date:** 2026-12-19  
**Status:** Complete — awaiting review gate approval before starting Phase 6  
**AWS Deployment / Push / Merge:** None performed in Phase 5

---

## 1. Objective

Integrate the merged React frontend (`Shelter`, `Collection`, `Volunteer` dashboards and centralized API service) with the existing AWS Lambda backend API contract:

- Fix the pre-existing ESLint purity error in `frontend/src/pages/Volunteer.jsx` (`id: \`claim-${Date.now()}\``) by removing mock claim creation and replacing it with `POST /claims` — without suppressing ESLint rules.
- Harden the centralized API client in `frontend/src/services/api.js` using `VITE_API_BASE_URL`.
- Add `frontend/.env.example` and ensure `.env` files are gitignored.
- Connect all three dashboards to live API calls with loading, empty, success, error, and HTTP `409` handling, plus ~5-second polling paused when the tab is hidden.
- Keep existing UI layout/styling, avoid modifying backend code, avoid adding dependencies, and do not deploy to AWS.

---

## 2. Repository Structure Inspected

- Active branch: `mvp-integration`
- Recent commits:
  - `97d9255 Merge remote-tracking branch 'origin/aditya' into mvp-integration`
  - `de7724a Complete volunteer dashboard workflow`
  - `05ddb25 Build frontend dashboards and shared API service`
  - `447e977 Complete phase 4: claims module, transactions, and tests`
  - `5c2828a Complete phases 1-3: backend foundation, needs and stock APIs`
  - `9d0a40d Initialize backend and first Lambda handler`
- Frontend files inspected:
  - `frontend/package.json` (`react: ^19.3.1`, `vite: ^8.4.3`, `eslint: ^10.17.0`, `"type": "module"`)
  - `frontend/.gitignore` (did **not** ignore `.env` prior to Phase 5)
  - `frontend/eslint.config.js` (`**/*.{js,jsx}`, `reactHooks.configs.flat.recommended`)
  - `frontend/src/App.jsx`
  - `frontend/src/App.css`
  - `frontend/src/services/api.js` (pre-existing starter from `aditya`)
  - `frontend/src/pages/Shelter.jsx` (previously mock local state + `alert()`)
  - `frontend/src/pages/Collection.jsx` (previously mock local state + `alert()`)
  - `frontend/src/pages/Volunteer.jsx` (previously mock `initialNeeds`/`initialStock` with non-enum item labels + `Date.now()` claim creation)
- Backend files verified as source of truth:
  - `backend/index.mjs`, `backend/db.mjs`, `backend/routes/needs.mjs`, `backend/routes/stock.mjs`, `backend/routes/claims.mjs`, `backend/utils/response.mjs`, `backend/utils/validation.mjs`, and `backend/tests/*.test.mjs`.

---

## 3. Files Created

- `frontend/.env.example` — sets `VITE_API_BASE_URL=https://pj4phbsn33.execute-api.ap-south-1.amazonaws.com`.
- `frontend/tests/api.test.mjs` — zero-dependency Node test suite (`node:test`) covering `createApiClient`.
- `docs/reports/PHASE_5_REPORT.md` (this report).

---

## 4. Files Modified

- `frontend/.gitignore` — Added `.env`, `.env.*`, and `!.env.example` so real `.env` files are never committed.
- `frontend/src/services/api.js` — Hardened API client with trailing-slash stripping, safe `import.meta.env?.VITE_API_BASE_URL` lookup, `encodeURIComponent` for path IDs, `Content-Type: application/json` only when a body is provided, graceful network/invalid-JSON handling, fallback error messages for 400/404/409/500, `getHealth()`, and exported `createApiClient` for testing.
- `frontend/src/App.css` — Added minimal classes (`.status-banner`, `.identity-bar`, `.identity-toggle`, `.panel-header-row`, `.muted-note`, `.refresh-button`, disabled button states).
- `frontend/src/pages/Shelter.jsx` — Replaced hardcoded mock state and `alert()` popups with live `getNeeds`, `createNeed`, `updateNeed`, `localStorage`-persisted shelter name, optional "Show all shelters" toggle, 5-second visibility-aware polling, inline error/success/loading states, and conflict refreshes.
- `frontend/src/pages/Collection.jsx` — Replaced hardcoded mock state and `alert()` popups with live `getStock`, `createStock`, `updateStock`, `localStorage`-persisted collection point name, optional filter toggle, 5-second visibility-aware polling, inline error/success/loading states, and conflict refreshes.
- `frontend/src/pages/Volunteer.jsx` — Removed `initialNeeds`, `initialStock`, and `id: \`claim-${Date.now()}\`` (fixing the ESLint `react-hooks/purity` error). Wired live `getNeeds`, `getStock`, `getClaims(volunteerName)`, `createClaim`, and `updateClaim` with `localStorage`-persisted volunteer name, exact uppercase item matching, debounced claim lookup, duplicate-click prevention, 409 conflict handling + refresh, and 5-second visibility-aware polling.

No backend files were modified. `frontend/src/App.jsx` was left untouched. No npm dependencies were added.

---

## 5. API Service Implementation

`frontend/src/services/api.js` exports `createApiClient({ baseUrl, fetchImpl })` plus default pre-bound functions using `import.meta.env?.VITE_API_BASE_URL`:

- `getHealth(options)` → `GET /health`
- `getNeeds(options)` → `GET /needs` (returns `{ needs: [...] }`)
- `createNeed(need, options)` → `POST /needs` (returns created need object)
- `updateNeed(id, updates, options)` → `PATCH /needs/{encodedId}` (returns updated need object)
- `getStock(options)` → `GET /stock` (returns `{ stock: [...] }`)
- `createStock(stock, options)` → `POST /stock` (returns created stock object)
- `updateStock(id, updates, options)` → `PATCH /stock/{encodedId}` (returns updated stock object)
- `getClaims(volunteerName, options)` → `GET /claims` or `GET /claims?volunteerName={encoded}` (returns `{ claims: [...] }`)
- `createClaim(claim, options)` → `POST /claims` (returns created claim object)
- `updateClaim(id, updates, options)` → `PATCH /claims/{encodedId}` (returns updated claim object)

Key behaviors:
- Strips trailing slashes from `VITE_API_BASE_URL`.
- Throws `MISSING_API_URL` if `VITE_API_BASE_URL` is blank.
- Sends `Content-Type: application/json` only when `options.body !== undefined` (avoids unnecessary CORS preflights on `GET`).
- Parses response text safely; throws `INVALID_JSON_RESPONSE` on invalid JSON for 2xx responses.
- Preserves backend `error.status`, `error.code`, and `error.message` on non-2xx responses, with user-friendly fallbacks when the body is not JSON.
- Wraps fetch failures as `NETWORK_ERROR` (`isNetworkError: true`) while rethrowing `AbortError`.
- No hardcoded API URL exists anywhere in `frontend/src/`.

### Backend contract discrepancy documented
The Phase 5 task summary listed `POST /claims` as returning `{ "claim": {...} }`. Inspecting `backend/routes/claims.mjs` (line 246) confirmed the actual backend returns the created claim object directly (`return created(claim)`), matching `POST /needs` and `POST /stock`. The frontend follows the actual backend source (`createdClaim.id`, `createdClaim.quantity`, `createdClaim.item`, etc.).

---

## 6. Shelter Dashboard Integration

- Fetches from `GET /needs` on mount (via `setTimeout(..., 0)` so React 19 `react-hooks/set-state-in-effect` passes cleanly without cascading renders) and polls every 5 seconds while `!document.hidden`, preventing overlapping requests via `isFetchingRef`.
- Stores `shelterName` in `localStorage` (`blanketRun_shelterName`, default `'Hope Shelter'`). Displays needs matching the entered shelter name (trimmed, case-insensitive) with a `"Show all shelters (N total)"` checkbox toggle.
- Creates needs via `POST /needs` with `{ shelterName, item, quantity, urgency }` and refreshes from the backend.
- Updates needs via `PATCH /needs/{id}` sending only `{ quantity, urgency }` (strictly matching backend allowlist) and refreshes from the backend.
- Displays requested (`quantity`), reserved (`allocatedQuantity`), delivered (`deliveredQuantity`), remaining (`need.remainingQuantity ?? quantity - allocatedQuantity`), and derived status (prefers backend `need.status` with exact Part 3.1 fallback).
- Renders separate Reserved Progress and Delivered Progress bars clamped to `0–100%`.
- Refreshes automatically after `409` or `404` errors and shows inline error/success banners instead of `alert()`.

---

## 7. Collection Point Dashboard Integration

- Fetches from `GET /stock` on mount and polls every 5 seconds while `!document.hidden`, preventing overlapping requests.
- Stores `collectionPoint` in `localStorage` (`blanketRun_collectionPoint`), reusing it in the Add Stock form and offering an optional `"Only <name>"` filter toggle (off by default so all existing records are immediately visible).
- Adds stock via `POST /stock` with `{ collectionPoint, item, quantity }` and refreshes from the backend.
- Updates stock via `PATCH /stock/{id}` sending **only** `{ quantity }` — never sends `availableQuantity` — letting the backend preserve reserved stock and recompute `availableQuantity`.
- Displays total stock, available stock, and derived reserved stock (`quantity - availableQuantity`).
- Handles loading, empty, success, 400, 404, 409 (with automatic refresh), 500, and network error states via inline banners.

---

## 8. Volunteer Dashboard Integration

- **Fixed ESLint error:** Removed all mock data (`initialNeeds`, `initialStock`) and fake client-side claim ID generation (`id: \`claim-${Date.now()}\``).
- Persists `volunteerName` in `localStorage` (`blanketRun_volunteerName`, default `'Alex'`).
- Loads shared `needs` and `stock` via `Promise.all([getNeeds(), getStock()])` on mount and every 5 seconds while `!document.hidden` (no overlapping requests).
- Loads claims via `GET /claims?volunteerName=...` (debounced 300ms when typing, guarded against stale out-of-order responses with `claimsRequestIdRef`).
- Matching logic:
  - Filters to allowed uppercase item codes (`BLANKETS`, `JACKETS`, `FOOD`, `MEDICINE`).
  - Displays only active needs (`remainingQuantity > 0`), sorted `HIGH → MEDIUM → LOW` (then newest `createdAt` first).
  - Displays only matching stock with `availableQuantity > 0`, sorted by `availableQuantity` descending.
  - Suggests `Math.min(need.remainingQuantity, stock.availableQuantity)` and lets the volunteer edit the quantity before claiming.
- Claim submission calls `POST /claims` with `{ needId, stockId, volunteerName, quantity }`, displays the backend-assigned claim ID on success, resets selections, and refreshes needs, stock, and claims.
- Pickup (`CLAIMED → PICKED_UP`) and delivery (`PICKED_UP → DELIVERED`) call `PATCH /claims/{id}`, disable action buttons via `updatingClaimId` to prevent duplicate clicks, disallow direct delivery from `CLAIMED`, and refresh claims, needs, and stock after every attempt.

---

## 9. Error Handling and Conflict Handling

- All dashboards handle initial loading, empty lists, `400`, `404`, `409`, `500`, invalid JSON, missing `VITE_API_BASE_URL`, and network errors with inline `role="alert"` banners.
- On HTTP `409` (e.g., `INSUFFICIENT_STOCK`, `INSUFFICIENT_REMAINING_NEED`, `INVALID_QUANTITY_REDUCTION`, `CONFLICT`), dashboards display the backend message clearly, do not fake success, refresh live state from the backend, and allow retry.
- On HTTP `404`, dashboards notify the user and refresh (clearing stale edit/selection state).
- Initial effect fetch uses `window.setTimeout(..., 0)` with cleanup so React 19 StrictMode does not fire redundant requests and ESLint `react-hooks/set-state-in-effect` passes without suppressions.

---

## 10. Environment Configuration

- Created `frontend/.env.example`:
  ```env
  VITE_API_BASE_URL=https://pj4phbsn33.execute-api.ap-south-1.amazonaws.com
  ```
- Updated `frontend/.gitignore` to ignore `.env` and `.env.*` while tracking `.env.example`.
- No `.env` file was created or committed with secrets/credentials.
- Local run instructions (once API is deployed & CORS configured):
  ```powershell
  cd frontend
  Copy-Item .env.example .env
  npm install
  npm run dev
  ```

---

## 11. Exact Test Commands Executed

1. Baseline lint check (before edits):
   ```powershell
   if (Test-Path .gitignore) { Get-Content .gitignore } else { Write-Output "No root .gitignore" }; npm --prefix frontend run lint
   ```
2. Final full verification suite (after React 19 effect lint fix):
   ```powershell
   npm --prefix frontend run lint; Write-Output "LINT_EXIT=$LASTEXITCODE"; npm --prefix frontend run build; Write-Output "BUILD_EXIT=$LASTEXITCODE"; node --test frontend/tests/api.test.mjs; Write-Output "API_TEST_EXIT=$LASTEXITCODE"; npm --prefix backend test; Write-Output "BACKEND_TEST_EXIT=$LASTEXITCODE"; git status -s
   ```
3. Self-check for leftover mock data / `Date.now` / hardcoded API URLs:
   ```powershell
   Select-String -Path "frontend\src\**\*.js","frontend\src\**\*.jsx" -Pattern "Date\.now|execute-api|initialNeeds|initialStock" -ErrorAction SilentlyContinue; git diff --stat
   ```

---

## 12. Actual Test Results

### Verification Summary
| Category | Status |
|---|---|
| **Locally verified** | ESLint (`0 errors, 0 warnings`), Vite production build (`219ms`), static scan for leftover mocks/`Date.now`/hardcoded URLs |
| **Mock-tested** | Backend suite (`55/55` passed, mocked DynamoDB); Frontend `createApiClient` suite (`6/6` passed, mocked `fetch`) |
| **Live AWS verified** | **None** (no live API calls or AWS changes performed in Phase 5) |
| **Not yet tested** | Browser runtime rendering/interaction across the 3 dashboards against a live deployed API, real CORS preflights, real IAM permissions, real concurrent DynamoDB claims |

### Key Command Outputs
- **Baseline lint (before edits):** Failed with 1 error (`frontend/src/pages/Volunteer.jsx:294:20` `react-hooks/purity` — `Date.now`).
- **Intermediate lint (before `setTimeout` effect fix):** `Date.now` error resolved; 3 `react-hooks/set-state-in-effect` errors caught in `Collection.jsx:76`, `Shelter.jsx:99`, `Volunteer.jsx:215`.
- **Final `npm --prefix frontend run lint` (`LINT_EXIT=0`):** Passed with **0 errors, 0 warnings**.
- **Final `npm --prefix frontend run build` (`BUILD_EXIT=0`):**
  ```text
  vite v8.4.4 building client environment for production...
  ✓ 21 modules transformed.
  dist/index.html                   0.45 kB │ gzip:  0.29 kB
  dist/assets/index-leMoReqw.css    6.50 kB │ gzip:  1.94 kB
  dist/assets/index-C_y7r4xz.js   248.86 kB │ gzip: 75.56 kB
  ✓ built in 219ms
  ```
- **Final `node --test frontend/tests/api.test.mjs` (`API_TEST_EXIT=0`):** **6/6 passed** (`194.1434ms`):
  - strips trailing slashes and builds GET/POST/PATCH requests properly
  - throws `MISSING_API_URL` when base URL is not configured
  - preserves backend error status, code, and message on non-2xx responses
  - uses sensible fallback messages for non-JSON error responses
  - throws `INVALID_JSON_RESPONSE` when a 2xx response contains invalid JSON
  - wraps fetch rejections as `NETWORK_ERROR` while rethrowing `AbortError`
- **Final `npm --prefix backend test` (`BACKEND_TEST_EXIT=0`):** **55/55 passed across 12 suites** (`689.8023ms`).
- **Leftover mock/URL scan:** Zero matches for `Date.now`, `execute-api`, `initialNeeds`, or `initialStock` in `frontend/src/`.
- **`git status -s` (before writing this report):**
  ```text
   M frontend/.gitignore
   M frontend/src/App.css
   M frontend/src/pages/Collection.jsx
   M frontend/src/pages/Shelter.jsx
   M frontend/src/pages/Volunteer.jsx
   M frontend/src/services/api.js
  ?? frontend/.env.example
  ?? frontend/tests/
  ```

---

## 13. Whether Live AWS API Calls Were Tested

**No.** No live calls were sent to `https://pj4phbsn33.execute-api.ap-south-1.amazonaws.com` during Phase 5. The new backend routes have not yet been deployed (scheduled for Phase 6).

---

## 14. CORS, IAM, or AWS Configuration Problems Discovered

None discovered in Phase 5 (no AWS calls or modifications made). Reminder for Phase 6:
- Lambda `index.mjs` intentionally omits `Access-Control-*` headers, so API Gateway CORS must be configured (`http://localhost:5173`, methods `GET`, `POST`, `PATCH`, `OPTIONS`, header `Content-Type`).
- Verify least-privilege DynamoDB IAM permissions against live AWS during Phase 6 (`GetItem`, `PutItem`, `UpdateItem`, `Scan` across `BlanketRun-Needs`, `BlanketRun-Stock`, `BlanketRun-Claims`).

---

## 15. Remaining Bugs and Limitations

1. **Case-sensitive volunteer filter on backend:** `GET /claims?volunteerName=` uses DynamoDB exact equality (`#volunteerName = :volunteerName`), so `"alex"` and `"Alex"` are treated as different names unless matched consistently. Not changed in Phase 5 to avoid backend edits.
2. **No automated React component / browser E2E tests yet:** Only `api.js` has automated unit tests in the frontend (no React Testing Library/Playwright installed). Live UI behavior will be verified in Phase 7.
3. **Minor UI note in `App.jsx`:** Header still displays `"Demo Environment"` because `App.jsx` was intentionally left untouched.
4. **Polling keeps loading banner off during silent refresh, and errors on background poll surface in the banner** (which is clear to users when the backend is unreachable, though can stay visible until dismissed or a subsequent action clears it).
5. **No `frontend/.env` created locally yet** (only `.env.example`), since Phase 6 deploys the live API.

---

## 16. Deviations from the Project Specification

- **Contract discrepancy resolved toward source of truth:** Task summary stated `POST /claims` returns `{ "claim": {...} }`; actual `backend/routes/claims.mjs` returns the created claim object directly. Frontend follows the actual backend implementation.
- **No ESLint rule suppressions used.**
- **No new npm packages installed.**
- **No backend changes, no AWS deployment, no git commit/push/merge performed.**

---

## 17. Recommended Next Phase

After review and approval of Phase 5, proceed to **Phase 6 — AWS Deployment and Configuration**:

- Package and deploy the backend (`backend/`) to existing Lambda function `BlanketRun-API` (`ap-south-1`, Node.js 22.x).
- Configure API Gateway `BlanketRun-HTTP-API` (`pj4phbsn33`) routes (explicit `GET /health` + `ANY /{proxy+}` or `$default`) and CORS (`http://localhost:5173`, `GET/POST/PATCH/OPTIONS`, `Content-Type`).
- Verify least-privilege DynamoDB IAM permissions on the Lambda execution role against all three existing tables.
- Test `/health`, `/needs`, `/stock`, `/claims`, unknown path JSON 404, `OPTIONS` preflight for `PATCH`, and live `PATCH` requests.
- Inspect CloudWatch logs.

**STOP: Do not begin Phase 6, do not deploy to AWS, and do not push or merge branches until this report is reviewed and explicitly approved.**
