# PHASE 10 REPORT — Activity History

**Owner:** Aric (Person A)  
**Branch:** `aric`  
**Date:** 2026-12-19  
**Status:** Complete (updated with R10.1–R10.3 review corrections) — awaiting final review gate approval before starting Phase 11  
**AWS Deployment / Table Creation / IAM / Commit / Push:** None performed in Phase 10

---

## 1. Repository Synchronisation

- **Starting branch:** `aric` (HEAD at `1c7e1f6 feat: implement low-stock intelligence and shortage insights API`, which includes both Phases 8 and 9).
- **Confirmed pushed:** `origin/aric` matches `1c7e1f6`.
- **Clean baseline:** Only pre-existing untracked deployment artifacts (`backend-deploy/`, `backend-deployment.zip`) present; left untouched and uncommitted.
- **Conflicts encountered:** None.

---

## 2. Objective

Implement **Phase 10 — Activity History** (A33–A40) using the user-approved architecture:

- Dedicated `BlanketRun-Activity` DynamoDB table config (`scope` partition key, `sortKey` sort key, on-demand billing, no GSIs, `GLOBAL` scope for MVP).
- High-entropy UUID event IDs (`act-${crypto.randomUUID()}`).
- **Atomic transactional event recording** alongside all 9 business mutations (`NEED_CREATED`, `NEED_UPDATED`, `NEED_CLOSED`, `STOCK_ADDED`, `STOCK_UPDATED`, `CLAIM_CREATED`, `CLAIM_CANCELLED`, `CLAIM_PICKED_UP`, `CLAIM_DELIVERED`).
- Zero duplicate events on repeated idempotent need closure; zero update events on genuine no-op edits; zero events on failed mutations.
- Preserve existing API response contracts despite `TransactWriteCommand` not returning `ALL_NEW` attributes.
- Read-only `GET /activity` using `QueryCommand` (`ScanIndexForward: false`) with validated filters, strict cursor validation (preventing arbitrary partition injection), and filtered pagination loop handling empty intermediate pages.
- Reusable event utilities for Phase 12 (notifications), Phase 16 (SNS), and Phase 17 (analytics).
- Do not implement Aditya's activity history UI, create AWS resources, modify IAM, commit, push, or deploy.

---

## 3. Atomic Task Status

| Task | Description | Status | Notes |
|---|---|---|---|
| A33 | Define event schema | COMPLETE | `scope`, `sortKey` (`${createdAt}#${id}`), `id` (`act-<uuid>`), `eventType`, `entityType`, `entityId`, `createdAt`, `visibility`, sanitized `metadata` |
| A34 | Decide table architecture | COMPLETE | Approved: dedicated `BlanketRun-Activity` table (on-demand, no GSIs) |
| A35 | Implement activity retrieval endpoint | COMPLETE | `GET /activity` using `QueryCommand` (`ScanIndexForward: false`), validated filters & cursor pagination |
| A36 | Record need creation and modification | COMPLETE | Atomic `NEED_CREATED`, `NEED_UPDATED` (skips no-ops), `NEED_CLOSED` (idempotent, no duplicates) |
| A37 | Record inventory adjustments | COMPLETE | Atomic `STOCK_ADDED`, `STOCK_UPDATED` (skips no-ops) |
| A38 | Record claim creation and cancellation | COMPLETE | Appended atomic `CLAIM_CREATED` and `CLAIM_CANCELLED` to existing transactions |
| A39 | Record pickup and delivery | COMPLETE | Atomic `CLAIM_PICKED_UP` (2-item tx) and `CLAIM_DELIVERED` (3-item tx) |
| A40 | Identify required AWS permissions | COMPLETE | Documented in Section 12 (`dynamodb:PutItem` + `dynamodb:Query` on `BlanketRun-Activity`) |

---

## 4. Files Created

- `backend/utils/activity.mjs` — Reusable module exporting:
  - `ACTIVITY_SCOPE_GLOBAL`, `ACTIVITY_EVENT_TYPES` (all 9), `ACTIVITY_ENTITY_TYPES` (`NEED`, `STOCK`, `CLAIM`), `DEFAULT_ACTIVITY_LIMIT` (`25`), `MAX_ACTIVITY_LIMIT` (`100`).
  - `buildActivityEvent(...)` with `crypto.randomUUID()` IDs and metadata key allowlist (drops unknown/sensitive keys).
  - `buildActivityPutTransactItem(event)` with `attribute_not_exists(#scope) AND attribute_not_exists(#sortKey)`.
  - `formatPublicActivityEvent(record)` stripping internal `scope` and `sortKey`.
  - `encodeActivityCursor(lastKey)` / `decodeActivityCursor(rawCursor)` (base64url `{ sortKey }` only; rejects extra keys/forged `scope` and always forces `scope: "GLOBAL"`).
  - `parseActivityLimit`, `validateEventType`, `validateEntityType`, `validateEntityId`.
- `backend/routes/activity.mjs` — Implements `GET /activity` (`QueryCommand` newest-first, filter handling, empty-page-safe pagination loop, over-fetch cursor resume).
- `backend/tests/activity.test.mjs` — Targeted tests for utilities, cursor tampering rejection, empty filtered page pagination, over-fetch cursor boundary, and query validation.
- `docs/reports/PHASE_10_REPORT.md` — This report.

---

## 5. Files Modified

- `backend/db.mjs` — Added `ACTIVITY: process.env.ACTIVITY_TABLE || "BlanketRun-Activity"` to frozen `TABLES`.
- `backend/index.mjs` — Imported `listActivity` and registered `compileRoute("GET", "/activity", listActivity)` (+3 lines; `OPTIONS` CORS fix untouched).
- `backend/routes/needs.mjs` — Converted `POST /needs`, `PATCH /needs/{id}` (close, urgency-only, quantity) to atomic `TransactWriteCommand` with activity `Put`; skips writes/events on idempotent repeated closure and genuine no-ops; uses `ConsistentRead: true` post-commit read (with safe fallback) to preserve exact API response contracts.
- `backend/routes/stock.mjs` — Converted `POST /stock` and `PATCH /stock/{id}` to atomic `TransactWriteCommand` with activity `Put`; skips writes/events on genuine no-ops (`delta === 0`); uses `ConsistentRead: true` post-commit read (with safe fallback).
- `backend/routes/claims.mjs` — Appended activity `Put` to `POST /claims` (4 items), `PATCH /claims/{id}` `DELIVERED` (3 items), and `CANCELLED` (4 items); converted `PICKED_UP` to a 2-item `TransactWriteCommand` with pre-flight consistent read. All existing transaction conditions and error mappings preserved unchanged.
- `backend/tests/needs.test.mjs`, `backend/tests/stock.test.mjs`, `backend/tests/claims.test.mjs`, `backend/tests/router.test.mjs` — Updated mocks for `TransactWriteCommand` and added assertions verifying activity `Put` items, UUID IDs, and zero writes on no-ops/idempotent closures.
- `frontend/src/services/api.js` & `frontend/tests/api.test.mjs` — Added and tested `getActivity(params, options)`.

*(Not modified: `Volunteer.jsx`, `Shelter.jsx`, `Collection.jsx`, `App.jsx`, `App.css`, `insights.mjs`, `inventoryIntelligence.mjs`, `backend-deploy/`, `backend-deployment.zip`.)*

---

## 6. DynamoDB Schema & Event-Writing Strategy

### `BlanketRun-Activity` (to be created before deployment)
- **Partition key:** `scope` (String) — `"GLOBAL"` for MVP.
- **Sort key:** `sortKey` (String) — `${createdAt}#${id}` (e.g., `2026-12-19T16:45:00.123Z#act-550e8400-e29b-41d4-a716-446655440000`).
- **Billing mode:** On-demand (`PAY_PER_REQUEST`).
- **GSIs:** None.
- **Stored item:**
  ```json
  {
    "scope": "GLOBAL",
    "sortKey": "2026-12-19T16:45:00.123Z#act-550e8400-e29b-41d4-a716-446655440000",
    "id": "act-550e8400-e29b-41d4-a716-446655440000",
    "eventType": "CLAIM_CREATED",
    "entityType": "CLAIM",
    "entityId": "claim-71e0ab12",
    "createdAt": "2026-12-19T16:45:00.123Z",
    "visibility": "PUBLIC_MVP",
    "metadata": {
      "shelterName": "Hope Shelter",
      "collectionPoint": "Community Centre",
      "item": "BLANKETS",
      "quantity": 10,
      "reportedActorName": "Alex",
      "needId": "need-9f3a1c22",
      "stockId": "stock-2b7d44aa"
    }
  }
  ```

### Transactional guarantees
- All 9 mutations write their business change and activity event inside a single `TransactWriteCommand`.
- No existing condition expressions were weakened; error mappings (`reasons[0..2]`) remain identical.
- Repeated idempotent `PATCH /needs/{id}` `{ isClosed: true }` returns `200 OK` from pre-flight/conflict `ConsistentRead: true` without running a new transaction → **zero duplicate `NEED_CLOSED` events**.
- Genuine no-op edits (`urgency` unchanged, `delta === 0` without urgency change) return `200 OK` without running a transaction → **zero spurious update events**.
- Post-commit `ConsistentRead: true` reads in `needs.mjs` / `stock.mjs` are wrapped with a computed fallback so a transient read error after a committed transaction never falsely reports the mutation as failed.
- No historical events are fabricated for records created before Phase 10.

---

## 7. API Contract (For Aditya's Activity History UI)

- **Endpoint:** `GET /activity`
- **Query parameters (all optional):**
  - `limit`: integer `1..100` (default `25`)
  - `cursor`: opaque base64url token from previous response's `nextCursor`
  - `eventType`: one of `NEED_CREATED`, `NEED_UPDATED`, `NEED_CLOSED`, `STOCK_ADDED`, `STOCK_UPDATED`, `CLAIM_CREATED`, `CLAIM_CANCELLED`, `CLAIM_PICKED_UP`, `CLAIM_DELIVERED`
  - `entityType`: `NEED` | `STOCK` | `CLAIM`
  - `entityId`: non-empty ID without whitespace
- **Success Response (`200 OK`):**
  ```json
  {
    "events": [
      {
        "id": "act-550e8400-e29b-41d4-a716-446655440000",
        "eventType": "CLAIM_CREATED",
        "entityType": "CLAIM",
        "entityId": "claim-71e0ab12",
        "createdAt": "2026-12-19T16:45:00.123Z",
        "visibility": "PUBLIC_MVP",
        "metadata": {
          "shelterName": "Hope Shelter",
          "collectionPoint": "Community Centre",
          "item": "BLANKETS",
          "quantity": 10,
          "reportedActorName": "Alex",
          "needId": "need-9f3a1c22",
          "stockId": "stock-2b7d44aa"
        }
      }
    ],
    "nextCursor": "eyJzb3J0S2V5IjoiMjAyNi0xMi0xOVQxNjo0NTowMC4xMjNaI2FjdC0uLi4ifQ"
  }
  ```
  - Ordered newest first (`ScanIndexForward: false`).
  - Internal DynamoDB keys (`scope`, `sortKey`) are stripped.
  - `nextCursor` is `null` only when no more records exist.
- **Error Responses (`400 Bad Request`):** `INVALID_LIMIT`, `INVALID_CURSOR`, `INVALID_EVENT_TYPE`, `INVALID_ENTITY_TYPE`, `INVALID_ID`, `INVALID_INPUT`.

---

## 8. Security & Phase 15 Cognito Considerations

- Metadata passes through an explicit allowlist (`ALLOWED_METADATA_KEYS`) so sensitive fields can never leak into activity events.
- User-supplied volunteer names are stored under **`reportedActorName`** as unverified labels, never as authenticated identities.
- Decoded cursors reject forged `scope` fields or extra keys and always force `scope: "GLOBAL"`.
- **MVP note:** The `GLOBAL` activity feed is demo-level public data until Phase 15 (Cognito authentication and role-based authorization) restricts event visibility by authenticated user identity and role (e.g., filtering or partitioning by `ownerSub` / role while respecting `visibility`).

---

## 9. Frontend Implementation

- Only `getActivity(params, options)` was added to `frontend/src/services/api.js`.
- **No activity history UI was implemented** (owned by Aditya).

---

## 10. Merge-Conflict Assessment

- **Shared files modified:** `backend/db.mjs` (+1 line), `backend/index.mjs` (+3 lines), `frontend/src/services/api.js` (+13 lines).
- **Files NOT modified:** `Volunteer.jsx`, `Shelter.jsx`, `Collection.jsx`, `App.jsx`, `App.css`.
- **Overlap with Aditya's work:** Zero.

---

## 11. Verification

### Commands executed
```powershell
node --check backend/db.mjs; node --check backend/utils/activity.mjs; node --check backend/routes/activity.mjs; node --check backend/routes/needs.mjs; node --check backend/routes/stock.mjs; node --check backend/routes/claims.mjs; node --check backend/index.mjs
npm --prefix backend test
node --test frontend/tests/api.test.mjs
npm --prefix frontend run lint
npm --prefix frontend run build
git status --short
git diff --stat
```

### Actual results
- `node --check` on all 7 backend files: exited `0`.
- `npm --prefix backend test` (`BACKEND_EXIT=0`): **78/78 passed across 16 suites** (`752.4647ms`).
- `node --test frontend/tests/api.test.mjs` (`API_TEST_EXIT=0`): **6/6 passed** (`209.7618ms`).
- `npm --prefix frontend run lint` (`LINT_EXIT=0`): **0 errors, 0 warnings**.
- `npm --prefix frontend run build` (`BUILD_EXIT=0`): built cleanly in `248ms` (`dist/assets/index-DrT9JF4M.css 12.42 kB`, `dist/assets/index-PWq1H7_Q.js 258.58 kB`).

### Not performed
- No live AWS table creation, IAM modification, Lambda deployment, or live DynamoDB transaction tests.

---

## 12. AWS Setup Required Before Final Deployment (NOT Executed Yet)

> [!CAUTION]
> **Do NOT deploy this backend to Lambda `BlanketRun-API` until `BlanketRun-Activity` and its IAM permissions exist.** Because activity writes are atomic inside every mutation's `TransactWriteCommand`, deploying without the table/permissions will cause all create/update/close/claim mutations to fail.

1. **Create DynamoDB table (when approved):**
   ```powershell
   aws dynamodb create-table `
     --region ap-south-1 `
     --table-name BlanketRun-Activity `
     --attribute-definitions AttributeName=scope,AttributeType=S AttributeName=sortKey,AttributeType=S `
     --key-schema AttributeName=scope,KeyType=HASH AttributeName=sortKey,KeyType=RANGE `
     --billing-mode PAY_PER_REQUEST
   ```
2. **IAM policy addition for Lambda `BlanketRun-API` execution role:**
   ```json
   {
     "Effect": "Allow",
     "Action": ["dynamodb:PutItem", "dynamodb:Query"],
     "Resource": "arn:aws:dynamodb:ap-south-1:<ACCOUNT_ID>:table/BlanketRun-Activity"
   }
   ```
3. **Optional environment variable on Lambda:** `ACTIVITY_TABLE` (defaults to `BlanketRun-Activity`).
4. **Estimated AWS cost impact:** Negligible at hackathon scale (on-demand billing, no GSIs).

---

## 13. Known Limitations and Assumptions

1. **Deployment ordering dependency:** Table + IAM must be provisioned before deploying this backend code.
2. **Filtered `QueryCommand` pagination:** Uses `Limit: Math.max(remainingNeeded, 25)` while looping across empty filtered pages; works accurately but may issue multiple round-trips if a rare `eventType` is queried against a large history.
3. **Mocked DynamoDB only:** Real DynamoDB transaction atomicity with `BlanketRun-Activity` will be verified after approved provisioning.
4. **Demo-level public feed:** `GLOBAL` visibility applies until Phase 15 Cognito authorization.

---

## 14. Final Git Status

- **Branch:** `aric` (HEAD `1c7e1f6`)
- **Modified tracked files:** `backend/db.mjs`, `backend/index.mjs`, `backend/routes/claims.mjs`, `backend/routes/needs.mjs`, `backend/routes/stock.mjs`, `backend/tests/claims.test.mjs`, `backend/tests/needs.test.mjs`, `backend/tests/router.test.mjs`, `backend/tests/stock.test.mjs`, `frontend/src/services/api.js`, `frontend/tests/api.test.mjs` (`11 files changed, 966 insertions(+), 414 deletions(-)`).
- **New untracked Phase 10 files:** `backend/utils/activity.mjs`, `backend/routes/activity.mjs`, `backend/tests/activity.test.mjs`, `docs/reports/PHASE_10_REPORT.md`.
- **Preserved untracked deployment artifacts (untouched):** `backend-deploy/`, `backend-deployment.zip`.

Nothing was committed, pushed, merged, or deployed.

---

## 15. Next Phase

Next planned phase: **Phase 11 — Location Support** (A41–A46: shelter & collection-point location fields, validation, backwards compatibility with existing records, creation/editing forms, API exposure).

**STOP: Do not begin Phase 11, do not create AWS resources, and do not commit/push until this report has been reviewed and explicitly approved.**

---

## 16. ChatGPT Review Findings and Corrections

*(Heading check: Line 1 of `docs/reports/PHASE_10_REPORT.md` is confirmed spelled `# PHASE 10 REPORT — Activity History` — the `HASE 10 REPORT` typo does not exist in the file on disk.)*

### R10.1 — Post-Transaction Response Accuracy

- **Original issue:** If the post-commit `ConsistentRead: true` `GetCommand` failed after a committed `TransactWriteCommand` in `needs.mjs` or `stock.mjs`, the helper silently returned computed fallback attributes without signaling that the values could be stale under concurrent claims/cancellations.
- **Exact correction:**
  - Updated `readNeedAfterCommit` (`backend/routes/needs.mjs`) and `readStockAfterCommit` (`backend/routes/stock.mjs`) to return `{ item, isEstimated }`, logging a `console.warn` on read failure.
  - Added `buildNeedMutationResponse` and `buildStockMutationResponse`:
    - When the consistent read succeeds (`isEstimated: false`): response payload is **100% unchanged** (full backwards compatibility).
    - When the post-commit read fails (`isEstimated: true`): mutation still returns `200 OK` (never falsely reported as failed) and explicitly sets `isEstimated: true` and `refreshRecommended: true` on the response payload so callers know to refresh before trusting quantities as authoritative.
- **Files modified:** `backend/routes/needs.mjs`, `backend/routes/stock.mjs`, `backend/tests/needs.test.mjs`, `backend/tests/stock.test.mjs`.
- **Technical justification:** Preserves both the atomic commit guarantee (never misreporting success as failure) and data honesty (never presenting stale estimates as authoritative DB values), with zero breaking change to normal responses.
- **API contract note for frontend:** `Shelter.jsx` and `Collection.jsx` already refresh from `GET /needs` and `GET /stock` after every mutation, so consumers automatically obtain authoritative quantities.

### R10.2 — Transaction Error Classification

- **Original issue:** Transaction `catch` blocks checked business-record failure reasons or re-read immediately without explicitly handling `ConditionalCheckFailed` on the appended activity `Put` item (`reasons[1]` in `needs.mjs` / `stock.mjs` / `claims.mjs` `PICKED_UP`, `reasons[2]` in `DELIVERED`, `reasons[3]` in `POST /claims` & `CANCELLED`).
- **Exact correction:**
  - Added explicit `ACTIVITY_CONFLICT` (`409`) checks for every activity `Put` index across **all** 9 transactions in `backend/routes/needs.mjs`, `backend/routes/stock.mjs`, and `backend/routes/claims.mjs`.
  - Preserved all existing business error codes (`DUPLICATE_ID`, `NEED_NOT_FOUND`, `NEED_CLOSED`, `INVALID_QUANTITY_REDUCTION`, `STOCK_NOT_FOUND`, `INSUFFICIENT_STOCK`, `INSUFFICIENT_REMAINING_NEED`, `INVALID_STATUS_TRANSITION`, `NEED_CONFLICT`, `STOCK_CONFLICT`, `CONFLICT`).
  - Confirmed `ResourceNotFoundException` (missing `BlanketRun-Activity` table) and `AccessDeniedException` (IAM denial) are **not** matched by `isTransactionConflict(err)` and bubble directly to `index.mjs` → `console.error` → HTTP `500 INTERNAL_ERROR` (never misclassified as `404`/`409`).
  - Verified no-op ordering: input validation, allowlist checks, existence checks (`404`), closed-need guards (`409 NEED_CLOSED`), and invariant checks (`409`) all execute **before** no-op short-circuits.
  - Added targeted mocked tests in `needs.test.mjs` (`ACTIVITY_CONFLICT`, `ResourceNotFoundException` → `500`, `AccessDeniedException` → `500`), `stock.test.mjs` (`ACTIVITY_CONFLICT`), and `claims.test.mjs` (`reasons[3]` → `ACTIVITY_CONFLICT`).
- **Files modified:** `backend/routes/needs.mjs`, `backend/routes/stock.mjs`, `backend/routes/claims.mjs`, `backend/tests/needs.test.mjs`, `backend/tests/stock.test.mjs`, `backend/tests/claims.test.mjs`.

### R10.3 — Privacy and Bounded Pagination

- **Original issue:** `sanitizeMetadata` filtered metadata **keys** only (not value types, control chars, or lengths), and filtered `QueryCommand` loops in `routes/activity.mjs` had no upper bound on DynamoDB queries per HTTP request.
- **Exact correction:**
  - Hardened `sanitizeMetadata` in `backend/utils/activity.mjs`:
    - Strips ASCII control characters (`0–31`, `127`) and trims strings.
    - Caps metadata strings at `100` chars (`128` for `needId` / `stockId`).
    - Allows only finite numbers (`Number.isFinite`) and non-empty strings; drops nested objects, arrays, booleans, `NaN`, and `Infinity`.
    - Explicit rendering requirement: `reportedActorName`, `shelterName`, and `collectionPoint` are **untrusted user-supplied labels** — UI components must render them as plain escaped text (never raw HTML / `dangerouslySetInnerHTML`).
  - Exported `MAX_ACTIVITY_QUERY_PAGES = 10` in `backend/utils/activity.mjs` and enforced it in `backend/routes/activity.mjs`: when `pagesFetched >= MAX_ACTIVITY_QUERY_PAGES` and `LastEvaluatedKey` still exists, the handler stops querying and returns `{ events: matched, nextCursor: encodeActivityCursor(exclusiveStartKey) }` — **never** declaring pagination complete prematurely and never skipping records.
  - Added targeted tests in `backend/tests/activity.test.mjs` verifying metadata value sanitization and bounded 10-page stop with a valid continuation cursor.
- **Files modified:** `backend/utils/activity.mjs`, `backend/routes/activity.mjs`, `backend/tests/activity.test.mjs`.

### Verification Results (Post-Correction)

- `npm --prefix backend test` (`BACKEND_EXIT=0`): **84/84 passed across 16 suites** (`574.3551ms`).
- `node --test frontend/tests/api.test.mjs` (`API_TEST_EXIT=0`): **6/6 passed** (`192.0247ms`).
- `npm --prefix frontend run lint` (`LINT_EXIT=0`): **0 errors, 0 warnings**.
- `npm --prefix frontend run build` (`BUILD_EXIT=0`): built cleanly in `175ms` (`dist/assets/index-DrT9JF4M.css 12.42 kB`, `dist/assets/index-PWq1H7_Q.js 258.58 kB`).

### Remaining Limitations

1. Live `BlanketRun-Activity` table creation, IAM permissions, and real DynamoDB transaction execution remain deferred until deployment approval.
2. When filtered pagination hits `MAX_ACTIVITY_QUERY_PAGES`, callers must continue passing `nextCursor` to scan further back in history (possibly receiving an empty `events` page with a non-null `nextCursor`).
3. `GLOBAL` activity visibility remains demo-level public data until Phase 15 Cognito authorization.

