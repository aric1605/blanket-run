# PHASE 9 REPORT — Low-Stock Intelligence

**Owner:** Aric (Person A)  
**Branch:** `aric`  
**Date:** 2026-12-19  
**Status:** Complete — awaiting review gate approval before starting Phase 10  
**AWS Deployment / Commit / Push / Merge:** None performed in Phase 9

---

## 1. Repository Synchronisation

- **Starting branch:** `aric` (HEAD at `93b147e feat: implement shelter need editing and closure`).
- **Remote fetched:** Yes (`git fetch origin`). Neither `origin/aditya` nor `origin/mvp-integration` had any ahead commits.
- **Note on local Git state:** The previously approved Phase 8 changes (`stock.mjs`, `stock.test.mjs`, `PHASE_8_REPORT.md`, `EditStockDialog.*`, `Collection.jsx`) were found **staged** in the local index (not yet committed to `93b147e`). They were left completely untouched and unstaged/uncommitted rules were preserved.
- **Preserved untracked deployment artifacts:** `backend-deploy/` and `backend-deployment.zip` were left untouched and uncommitted.
- **Conflicts encountered:** None.

---

## 2. Objective

Implement **Phase 9 — Low-Stock Intelligence** (A29–A32) with reusable domain utilities prepared for Phase 13 (Intelligent Need-Stock Matching), Phase 14 (Delivery Recommendations), and Phase 17 (Impact Analytics):

- Configurable low-stock threshold (default `10` available units via `DEFAULT_LOW_STOCK_THRESHOLD`, env `LOW_STOCK_THRESHOLD`, or query param `?threshold=<int>`).
- Distinct `OUT_OF_STOCK` (`0`) vs. `LOW_STOCK` (`1..threshold`) vs. `SUFFICIENT` (`> threshold`) statuses.
- Aggregate available stock and remaining claimable demand by item type (`BLANKETS`, `JACKETS`, `FOOD`, `MEDICINE`).
- Exclude closed (`isClosed === true`) and fulfilled (`deliveredQuantity === quantity`) needs; never double-count allocated quantities as additional demand.
- Calculate `shortage`, `surplus`, and `demandCoveragePercent` (handling zero demand, zero supply, and missing categories cleanly).
- Expose read-only `GET /insights/shortages` with full DynamoDB scan pagination.
- Document exact response contract for Aditya's low-stock UI indicators without building Aditya's UI or modifying `Volunteer.jsx`, `Shelter.jsx`, `Collection.jsx`, or global CSS.

---

## 3. Existing Implementation Analysis

- `backend/utils/validation.mjs` exports `ALLOWED_ITEMS = ["BLANKETS", "JACKETS", "FOOD", "MEDICINE"]` and `MAX_QUANTITY = 10000`.
- `backend/index.mjs` uses exact route compilation; adding `compileRoute("GET", "/insights/shortages", getShortageInsights)` requires only 3 inserted lines and leaves the existing `OPTIONS` CORS preflight fix untouched.
- `BlanketRun-Needs` and `BlanketRun-Stock` are scanned separately; no new DynamoDB table is needed.

---

## 4. Atomic Task Status

| Task | Description | Status | Notes |
|---|---|---|---|
| A29 | Define low-stock threshold | COMPLETE | `DEFAULT_LOW_STOCK_THRESHOLD = 10`; overridable via `LOW_STOCK_THRESHOLD` env var or `?threshold=` query param (`0..10000`) |
| A30 | Identify insufficient available supply | COMPLETE | Distinct `OUT_OF_STOCK` (`0`) vs. `LOW_STOCK` (`1..threshold`) vs. `SUFFICIENT` (`> threshold`) at both category and collection-point level |
| A31 | Calculate supply-demand gaps by item | COMPLETE | Computes `shortage`, `surplus`, `demandCoveragePercent`, `remainingDemandQuantity`, and `totals` across all 4 `ALLOWED_ITEMS` |
| A32 | Expose shortage information | COMPLETE | Read-only `GET /insights/shortages` + `getShortageInsights` helper in `frontend/src/services/api.js` |

---

## 5. Files Created

- `backend/utils/inventoryIntelligence.mjs` — Pure, deterministic domain module exporting:
  - `DEFAULT_LOW_STOCK_THRESHOLD` (`10`)
  - `resolveLowStockThreshold(rawValue, envValue)`
  - `getRemainingDemand(need)`
  - `isNeedClaimable(need)` (reusable in Phases 13 & 14)
  - `getStockLevelStatus(availableQuantity, threshold)`
  - `calculateShortages({ needs, stock, threshold })` (reusable in Phase 17)
- `backend/routes/insights.mjs` — Paginated scans of `BlanketRun-Needs` and `BlanketRun-Stock` in parallel, returning `GET /insights/shortages`.
- `backend/tests/insights.test.mjs` — Targeted tests for utilities, edge cases, pagination, alerts, and query validation.
- `docs/reports/PHASE_9_REPORT.md` — This report.

---

## 6. Files Modified

- `backend/index.mjs` — Added import and route `compileRoute("GET", "/insights/shortages", getShortageInsights)` (3 lines inserted; CORS `OPTIONS` fix untouched).
- `frontend/src/services/api.js` — Added and exported `getShortageInsights(threshold, options)`.
- `frontend/tests/api.test.mjs` — Added assertions for `getShortageInsights()` and `getShortageInsights(15)`.

*(Not modified in Phase 9: `Volunteer.jsx`, `Shelter.jsx`, `Collection.jsx`, `App.jsx`, `App.css`, `needs.mjs`, `stock.mjs`, `claims.mjs`, `db.mjs`, `validation.mjs`, `response.mjs`, `backend-deploy/`, `backend-deployment.zip`.)*

---

## 7. API Contract (For Aditya's Low-Stock Indicators)

- **Endpoint:** `GET /insights/shortages`
- **Optional Query Parameter:** `?threshold=<integer 0..10000>` (precedence: query param → `LOW_STOCK_THRESHOLD` env var → default `10`)
- **HTTP Method:** `GET` (read-only)
- **Success Response (`200 OK`):**
  ```json
  {
    "lowStockThreshold": 10,
    "items": [
      {
        "item": "BLANKETS",
        "totalStockQuantity": 32,
        "availableQuantity": 20,
        "allocatedOrDeliveredQuantity": 12,
        "remainingDemandQuantity": 30,
        "openNeedsCount": 1,
        "stockRecordsCount": 2,
        "outOfStockPoints": 0,
        "lowStockPoints": 1,
        "shortage": 10,
        "surplus": 0,
        "demandCoveragePercent": 67,
        "stockStatus": "SUFFICIENT",
        "shortageStatus": "SHORTAGE"
      }
    ],
    "stockAlerts": [
      {
        "stockId": "s4",
        "collectionPoint": "Hub D",
        "item": "MEDICINE",
        "quantity": 5,
        "availableQuantity": 0,
        "status": "OUT_OF_STOCK"
      },
      {
        "stockId": "s1",
        "collectionPoint": "Hub A",
        "item": "BLANKETS",
        "quantity": 20,
        "availableQuantity": 8,
        "status": "LOW_STOCK"
      }
    ],
    "totals": {
      "totalStockQuantity": 62,
      "availableQuantity": 45,
      "allocatedOrDeliveredQuantity": 17,
      "remainingDemandQuantity": 45,
      "shortage": 25,
      "surplus": 25,
      "outOfStockCategories": 2,
      "lowStockCategories": 0,
      "shortageCategories": 2,
      "outOfStockPoints": 1,
      "lowStockPoints": 1
    },
    "generatedAt": "2026-12-19T16:40:00.000Z",
    "consistencyNote": "Aggregated across separate scans of BlanketRun-Needs and BlanketRun-Stock; not an atomic cross-table snapshot under concurrent writes."
  }
  ```
- **Field semantics for UI:**
  - `items`: Always contains all 4 categories (`BLANKETS`, `JACKETS`, `FOOD`, `MEDICINE`) even when missing from DB (zero-filled).
  - `stockStatus`: `"OUT_OF_STOCK"` (`availableQuantity === 0`) | `"LOW_STOCK"` (`1 <= availableQuantity <= threshold`) | `"SUFFICIENT"` (`availableQuantity > threshold`).
  - `shortageStatus`: `"SHORTAGE"` (`shortage > 0`) | `"COVERED"` (`remainingDemandQuantity > 0 && shortage === 0`) | `"NO_DEMAND"` (`remainingDemandQuantity === 0`).
  - `demandCoveragePercent`: `null` when `remainingDemandQuantity === 0`; `0` when supply is `0` and demand `> 0`; otherwise `Math.min(100, Math.round((availableQuantity / remainingDemandQuantity) * 100))`.
  - `allocatedOrDeliveredQuantity`: `totalStockQuantity - availableQuantity` (includes claimed, picked-up, and delivered units).
  - `stockAlerts`: Individual collection-point records at or below `threshold`, sorted by `availableQuantity` ascending then `item`.
- **Error Response (`400 Bad Request`):**
  ```json
  {
    "error": {
      "code": "INVALID_THRESHOLD",
      "message": "threshold must be an integer between 0 and 10000."
    }
  }
  ```

---

## 8. DynamoDB Behaviour & Consistency

- Executes parallel paginated `ScanCommand` loops on `BlanketRun-Needs` and `BlanketRun-Stock` using `ExclusiveStartKey` / `LastEvaluatedKey`.
- **No new DynamoDB tables** required.
- **Explicit consistency disclaimer:** Because `BlanketRun-Needs` and `BlanketRun-Stock` are scanned independently without a cross-table snapshot transaction, aggregated results are **eventually consistent** and not an atomic cross-table snapshot under concurrent writes. This is communicated directly in the response's `consistencyNote` field.

---

## 9. Frontend Implementation

- Only `getShortageInsights(threshold, options)` was added to `frontend/src/services/api.js`.
- **No low-stock UI or dashboard statistics were implemented** (owned by Aditya).

---

## 10. Merge-Conflict Assessment

- **Shared files modified:** `backend/index.mjs` (+3 lines), `frontend/src/services/api.js` (+8 lines), `frontend/tests/api.test.mjs` (+6 lines).
- **Files NOT modified:** `Volunteer.jsx`, `Shelter.jsx`, `Collection.jsx`, `App.jsx`, `App.css`.
- **Overlap with Aditya's work:** Zero.

---

## 11. Verification

### Commands executed
```powershell
node --check backend/utils/inventoryIntelligence.mjs; node --check backend/routes/insights.mjs; node --check backend/index.mjs
node --test backend/tests/insights.test.mjs backend/tests/router.test.mjs
node --test frontend/tests/api.test.mjs
npm --prefix frontend run lint
npm --prefix frontend run build
git status --short
git diff --stat
```

### Actual results
- `node --check` on all 3 backend files: exited `0`.
- `node --test backend/tests/insights.test.mjs backend/tests/router.test.mjs` (`BACKEND_TARGETED_EXIT=0`): **15/15 passed across 4 suites** (`456.2784ms`).
- `node --test frontend/tests/api.test.mjs` (`API_TEST_EXIT=0`): **6/6 passed** (`148.7511ms`).
- `npm --prefix frontend run lint` (`LINT_EXIT=0`): **0 errors, 0 warnings**.
- `npm --prefix frontend run build` (`BUILD_EXIT=0`): built cleanly in `215ms` (`dist/assets/index-DrT9JF4M.css 12.42 kB`, `dist/assets/index-CxsU_lzv.js 258.38 kB`).

### Not performed
- Full regression suite (`needs`, `stock`, `claims`) was not re-run (not modified in Phase 9).
- No live AWS deployment or live DynamoDB scan was executed.

---

## 12. AWS Impact

- **New AWS resources required:** None.
- **IAM changes required:** None (`dynamodb:Scan` on `BlanketRun-Needs` and `BlanketRun-Stock` is already required by `GET /needs` and `GET /stock`).
- **Optional environment variable:** `LOW_STOCK_THRESHOLD` (defaults to `10` if omitted).
- **Estimated cost impact:** Negligible at hackathon scale (adds 2 read scans per `GET /insights/shortages` call).
- **Deployment changes required later:** Redeploy `backend/` to Lambda `BlanketRun-API` once authorised.

---

## 13. Known Limitations and Assumptions

1. **Not an atomic cross-table snapshot:** Separate scans mean a claim committed between the two scans can briefly skew `availableQuantity` vs. `remainingDemandQuantity`.
2. **Full table scans:** Acceptable for hackathon MVP; revisit if tables grow large.
3. **Unknown item codes ignored:** Records whose `item` is not in `ALLOWED_ITEMS` are skipped by `calculateShortages`.
4. **Threshold semantics:** `availableQuantity <= threshold` (and `> 0`) is classified as `LOW_STOCK`. Setting `threshold = 0` effectively flags only `OUT_OF_STOCK` (`0`).
5. **Phase 8 staging observation:** Phase 8 files are currently staged in the local git index (not committed in `93b147e`); left untouched per instructions.

---

## 14. Final Git Status

- **Branch:** `aric` (HEAD `93b147e`)
- **Unstaged Phase 9 modified files:**
  - `backend/index.mjs` (+3 lines)
  - `frontend/src/services/api.js` (+8 lines)
  - `frontend/tests/api.test.mjs` (+6 lines)
- **Untracked Phase 9 new files:**
  - `backend/utils/inventoryIntelligence.mjs`
  - `backend/routes/insights.mjs`
  - `backend/tests/insights.test.mjs`
  - `docs/reports/PHASE_9_REPORT.md`
- **Pre-existing staged Phase 8 files (untouched):** `backend/routes/stock.mjs`, `backend/tests/stock.test.mjs`, `docs/reports/PHASE_8_REPORT.md`, `frontend/src/components/stock/*`, `frontend/src/pages/Collection.jsx`.
- **Pre-existing untracked deployment artifacts (untouched):** `backend-deploy/`, `backend-deployment.zip`.

Nothing was committed, pushed, merged, or deployed.

---

## 15. Next Phase & Updated Roadmap

Updated roadmap through Phase 22 recorded:
- **Next planned phase:** **Phase 10 — Activity History** (A33–A40: event schema, table decision, retrieval endpoint, recording events, AWS permissions — requires approval before creating any DynamoDB table).
- **Subsequent phases:** Phase 11 (Location Support), Phase 12 (Notifications), Phase 13 (Intelligent Need-Stock Matching), Phase 14 (Intelligent Delivery Recommendations), Phase 15 (Amazon Cognito Auth), Phase 16 (AWS SNS External Notifications), Phase 17 (Impact Analytics), Phases 18–22 (Integration, Testing, Security/Deploy, Docs/Architecture, Demo/Submission).

**STOP: Do not begin Phase 10, do not create AWS resources, and do not commit/push until this report has been reviewed and explicitly approved.**
