# PHASE 4 REPORT — Claims Integration and Backend Completion

**Owner:** Person A (with explicit user authorization to implement `backend/routes/claims.mjs` because Person B's module was not yet present in the repository or on remote branches)  
**Date:** 2026-12-19  
**Status:** Approved (IAM note updated per Phase 4 review) — ready to begin Phase 5 upon confirmation  
**AWS Deployment:** None performed in Phase 4 (local implementation and mocked DynamoDB tests only)

---

## 1. Objective

Complete the backend by implementing and integrating the Claims module:

- Inspect the repository and remote branches (`origin/aric`, `origin/main`) for Person B's `backend/routes/claims.mjs`.
- Confirm ownership decision with the user when `claims.mjs` was not found.
- Implement `backend/routes/claims.mjs` strictly matching the locked schema, lifecycle, atomic transactions, and API contract.
- Register `GET /claims`, `POST /claims`, and `PATCH /claims/{id}` in `backend/index.mjs`.
- Add reproducible tests in `backend/tests/claims.test.mjs` covering full transaction behavior, concurrency prevention, lifecycle transitions, double-delivery prevention, and validation.
- Update `backend/tests/router.test.mjs` for the complete backend route table.
- Do not modify `frontend/` or deploy to AWS.

---

## 2. Files Inspected

- `backend/` directory contents (confirmed `routes/claims.mjs` did not exist).
- Git state:
  - Active branch: `aric` at commit `5c2828a Complete phases 1-3: backend foundation, needs and stock APIs`.
  - Remote heads checked via `git ls-remote --heads origin`: only `refs/heads/aric` (`5c2828a...`) and `refs/heads/main` (`9d0a40d...`) exist — neither contains `claims.mjs`.
- `frontend/` directory contents (read-only; still fresh Vite + React template).

**Ownership confirmation:** After confirming `claims.mjs` was absent locally and on all remote branches, I paused and asked the user how to proceed. The user explicitly chose: *"Implement backend/routes/claims.mjs ourselves in Phase 4 following the locked spec and transaction contract."*

---

## 3. Files Created

- `backend/routes/claims.mjs`
- `backend/tests/claims.test.mjs`
- `docs/reports/PHASE_4_REPORT.md` (this report)

---

## 4. Files Modified

- `backend/index.mjs` — Imported `{ createClaim, listClaims, updateClaim }` from `./routes/claims.mjs` and registered:
  - `GET /claims`
  - `POST /claims`
  - `PATCH /claims/:id`
- `backend/tests/router.test.mjs` — Replaced the now-implemented `["GET", "/claims"]` unimplemented-route assertion with `["DELETE", "/claims"]`, `["PUT", "/claims"]`, and `["GET", "/claims/claim-123"]`.

---

## 5. Implementation Details

### `backend/routes/claims.mjs`

Reuses `docClient` and `TABLES` (`NEEDS`, `STOCK`, `CLAIMS`) from `../db.mjs`, response helpers from `../utils/response.mjs`, validation helpers from `../utils/validation.mjs`, and `node:crypto` (`randomBytes`).

#### `GET /claims` & `GET /claims?volunteerName=Alex` (`listClaims`)
- Executes paginated `ScanCommand` on `TABLES.CLAIMS` (`ExclusiveStartKey` / `LastEvaluatedKey` loop — continues looping even if a filtered page returns 0 items).
- When `query.volunteerName` is provided, trims and validates it is non-empty (returns `400 INVALID_INPUT` if blank whitespace) and applies `FilterExpression: "#volunteerName = :volunteerName"`.
- Sorts claims newest `createdAt` first.
- Returns HTTP `200` with `{ "claims": [ ... ] }` (`{ "claims": [] }` when empty), matching the wrapped list shape used by `GET /needs` and `GET /stock`.

#### `POST /claims` (`createClaim`) — Atomic 3-item `TransactWriteCommand`
- Validates `needId` (`validateId`), `stockId` (`validateId`), `volunteerName` (`validateNonEmptyString`), and `quantity` (`validateQuantity`).
- Pre-flight parallel reads (`Promise.all` with `GetCommand`) for `BlanketRun-Needs` and `BlanketRun-Stock` to return clear errors:
  - Missing need -> `404 NEED_NOT_FOUND`
  - Missing stock -> `404 STOCK_NOT_FOUND`
  - `need.item !== stock.item` -> `400 ITEM_MISMATCH`
  - `stock.availableQuantity < claimQuantity` -> `409 INSUFFICIENT_STOCK`
  - `need.remainingQuantity < claimQuantity` -> `409 INSUFFICIENT_REMAINING_NEED`
- Generates ID `claim-${randomBytes(4).toString("hex")}` and denormalizes `shelterName` and `collectionPoint` onto the claim record with `status: "CLAIMED"`.
- Executes one `TransactWriteCommand` with three operations in exact order:
  1. **Update `BlanketRun-Stock` (`TransactItems[0]`):**
     - `SET #availableQuantity = #availableQuantity - :qty, #updatedAt = :updatedAt`
     - `ConditionExpression: attribute_exists(#id) AND #availableQuantity >= :qty AND #item = :item`
  2. **Update `BlanketRun-Needs` (`TransactItems[1]`):**
     - `SET #allocatedQuantity = #allocatedQuantity + :qty, #remainingQuantity = #remainingQuantity - :qty, #updatedAt = :updatedAt`
     - `ConditionExpression: attribute_exists(#id) AND #remainingQuantity >= :qty AND #item = :item`
     - Does **not** write `status` to DynamoDB and does not touch `deliveredQuantity`.
  3. **Put `BlanketRun-Claims` (`TransactItems[2]`):**
     - `Item: claim`
     - `ConditionExpression: attribute_not_exists(#id)`
- Handles `TransactionCanceledException` (and `TransactionConflictException`) by inspecting `err.CancellationReasons`:
  - `reasons[0]?.Code === "ConditionalCheckFailed"` -> `409 INSUFFICIENT_STOCK`
  - `reasons[1]?.Code === "ConditionalCheckFailed"` -> `409 INSUFFICIENT_REMAINING_NEED`
  - `reasons[2]?.Code === "ConditionalCheckFailed"` -> `409 DUPLICATE_ID`
  - Fallback / `TransactionConflict` -> `409 CONFLICT`
- Returns HTTP `201` with the created claim object directly.

#### `PATCH /claims/{id}` (`updateClaim`) — Core Lifecycle (`CLAIMED -> PICKED_UP -> DELIVERED`)
- Validates `params.id` (`validateId`) and enforces strict field allowlist `["status"]` (`400 NO_UPDATES` / `400 INVALID_FIELD`).
- Validates `status` is in `CLAIM_STATUSES` (`400 INVALID_STATUS`).
- Only `"PICKED_UP"` and `"DELIVERED"` transitions are enabled (`"CLAIMED"` and `"CANCELLED"` return `400 INVALID_STATUS_TRANSITION`, since cancellation is deferred until after the core workflow per Parts 4 and 13).
- **Pickup (`status: "PICKED_UP"`):**
  - Conditional `UpdateCommand` setting `#status = :nextStatus, #pickedUpAt = :now, #updatedAt = :now` with `ConditionExpression: attribute_exists(#id) AND #status = :expectedStatus` (`"CLAIMED"`).
  - On `ConditionalCheckFailedException`, re-reads once to return `404 CLAIM_NOT_FOUND` or `409 INVALID_STATUS_TRANSITION`.
  - Returns HTTP `200` with the updated claim object (`ReturnValues: "ALL_NEW"`).
- **Delivery (`status: "DELIVERED"`):**
  - Pre-flight `GetCommand` verifies claim exists (`404 CLAIM_NOT_FOUND`) and `existing.status === "PICKED_UP"` (`409 INVALID_STATUS_TRANSITION`).
  - Executes one `TransactWriteCommand` with two operations:
    1. **Update `BlanketRun-Claims` (`TransactItems[0]`):**
       - `SET #status = :nextStatus, #deliveredAt = :now, #updatedAt = :now`
       - `ConditionExpression: attribute_exists(#id) AND #status = :expectedStatus` (`"PICKED_UP"`)
    2. **Update `BlanketRun-Needs` (`TransactItems[1]`):**
       - `ADD #deliveredQuantity :qty SET #updatedAt = :now`
       - `ConditionExpression: attribute_exists(#id)`
       - Guarantees each claim increments `deliveredQuantity` at most once.
  - Handles `TransactionCanceledException` / `TransactionConflictException`:
    - Missing need (`reasons[1]`) -> `404 NEED_NOT_FOUND`
    - Claim status changed concurrently (`reasons[0]`) -> re-reads once -> `404 CLAIM_NOT_FOUND` or `409 INVALID_STATUS_TRANSITION`
    - Fallback -> `409 CONFLICT`
  - Returns HTTP `200` with `{ ...existing, status: "DELIVERED", deliveredAt: now, updatedAt: now }`.

### Design decisions flagged for review
1. **`GET /claims` response shape:** Returns `{ "claims": [...] }`, consistent with `{ "needs": [...] }` and `{ "stock": [...] }`.
2. **Item mismatch status code:** Returns `400 ITEM_MISMATCH` on pre-flight mismatch (and `409` if an item somehow changes concurrently before the transaction executes).
3. **Cancellation deferred:** `{ "status": "CANCELLED" }` returns `400 INVALID_STATUS_TRANSITION` because cancellation is explicitly a stretch feature after the core workflow.
4. **Delivery transaction `deliveredQuantity` guard:** Uses `ADD #deliveredQuantity :qty` guarded by claim status `PICKED_UP -> DELIVERED` in the same transaction (since DynamoDB condition expressions cannot perform arithmetic across two attributes like `deliveredQuantity + qty <= allocatedQuantity`).
5. **DynamoDB reserved keywords:** Every attribute reference in expressions uses `ExpressionAttributeNames` (including `#item` and `#status`), and all tests assert zero unused expression tokens.

---

## 6. Tests Performed

Single command executed from repository root:

```powershell
node --check backend/db.mjs; node --check backend/utils/response.mjs; node --check backend/utils/validation.mjs; node --check backend/routes/needs.mjs; node --check backend/routes/stock.mjs; node --check backend/routes/claims.mjs; node --check backend/index.mjs; npm --prefix backend test; git status -s
```

---

## 7. Test Results

- `node --check` on all 7 backend `.mjs` files: exited with code `0`.
- `npm --prefix backend test` (Node `v24.12.0`): exited with code `0` — **55/55 passed across 12 suites** in `1564.6564ms`:

```text
> backend@1.0.0 test
> node --test

▶ GET /claims
  ✔ scans all pages and returns { claims: [...] } sorted newest first (9.0749ms)
  ✔ filters by trimmed volunteerName across paginated scans (2.0097ms)
  ✔ rejects blank volunteerName query param with 400 (0.8702ms)
  ✔ returns { claims: [] } when there are no claims (1.2388ms)
✔ GET /claims (16.9154ms)
▶ POST /claims
  ✔ executes a 3-item atomic TransactWriteCommand with denormalized names and returns 201 (9.6161ms)
  ✔ rejects missing need/stock (404), item mismatch (400), and insufficient qty (409) before transaction (7.3021ms)
  ✔ maps TransactionCanceledException reasons accurately to HTTP 409 codes (4.6359ms)
  ✔ prevents concurrent over-reservation when two volunteers claim 20 each from stock of 30 (1.9414ms)
  ✔ rejects invalid request bodies with HTTP 400 (1.6252ms)
✔ POST /claims (26.4779ms)
▶ PATCH /claims/{id}
  ✔ transitions CLAIMED -> PICKED_UP conditionally and sets pickedUpAt (3.1143ms)
  ✔ returns 404 or 409 when PICKED_UP conditional check fails (1.665ms)
  ✔ transitions PICKED_UP -> DELIVERED in a 2-item transaction using ADD on deliveredQuantity (1.0789ms)
  ✔ prevents delivering a claim from CLAIMED or delivering twice (prevents double-increment) (1.9892ms)
  ✔ maps delivery transaction cancellation when associated need is missing to 404 NEED_NOT_FOUND (2.3058ms)
  ✔ rejects unsupported transitions (CLAIMED, CANCELLED), unknown status, and disallowed fields with 400 (1.5504ms)
✔ PATCH /claims/{id} (12.605ms)
▶ deriveNeedStatus
  ✔ applies the exact priority order specified in Part 3.1 (11.3822ms)
✔ deriveNeedStatus (14.761ms)
▶ GET /needs
  ✔ scans all pages, derives status, and sorts by urgency then newest first (22.051ms)
  ✔ returns { needs: [] } when there are no needs (1.7039ms)
✔ GET /needs (25.6154ms)
▶ POST /needs
  ✔ creates a need with initialized quantities and never stores status in DynamoDB (6.6371ms)
  ✔ rejects invalid inputs with HTTP 400 and does not write to DynamoDB (3.0619ms)
  ✔ returns 409 DUPLICATE_ID on conditional Put failure (1.3377ms)
✔ POST /needs (14.7253ms)
▶ PATCH /needs/{id}
  ✔ increases quantity and adjusts remainingQuantity atomically via conditional update (9.1197ms)
  ✔ decreases quantity safely when staying at or above allocatedQuantity (5.9229ms)
  ✔ updates urgency only without reading or changing quantities (3.2331ms)
  ✔ handles no-op quantity update with urgency change cleanly (1.5116ms)
  ✔ rejects reduction below allocatedQuantity with 409 without sending UpdateCommand (1.0113ms)
  ✔ returns 404 NEED_NOT_FOUND when need does not exist (1.6276ms)
  ✔ returns 404 NEED_NOT_FOUND on urgency-only update when item does not exist (3.7405ms)
  ✔ classifies ConditionalCheckFailedException after concurrent claim as 409 INVALID_QUANTITY_REDUCTION (1.2524ms)
  ✔ classifies ConditionalCheckFailedException after concurrent quantity edit as 409 CONFLICT (2.4893ms)
  ✔ classifies ConditionalCheckFailedException after concurrent delete as 404 NEED_NOT_FOUND (2.6772ms)
  ✔ rejects empty body, disallowed fields, invalid quantity/urgency, and whitespace id with 400 (1.6256ms)
✔ PATCH /needs/{id} (37.2642ms)
▶ db and utils foundation
  ✔ exports ap-south-1 region, frozen table names, and DocumentClient (4.2971ms)
  ✔ formats JSON responses and errors without CORS headers (0.9707ms)
  ✔ validates constants, JSON bodies, strings, enums, quantities, and ids (3.1441ms)
✔ db and utils foundation (11.2279ms)
▶ Lambda HTTP API v2.0 router
  ✔ handles GET /health, trailing slash, and lowercase method (12.983ms)
  ✔ matches parameterized routes and URL-decodes path params (5.7843ms)
  ✔ returns 400 INVALID_PATH_PARAM on malformed URL encoding (4.7999ms)
  ✔ returns 404 NOT_FOUND for unsupported methods, unknown paths, and unimplemented routes (1.7106ms)
  ✔ returns 400 INVALID_REQUEST when HTTP method is missing (0.575ms)
  ✔ returns 500 INTERNAL_ERROR without leaking internal details on unexpected exceptions (7.1773ms)
✔ Lambda HTTP API v2.0 router (35.5282ms)
▶ GET /stock
  ✔ scans all pages and returns { stock: [...] } sorted by availableQuantity descending (5.2301ms)
  ✔ returns { stock: [] } when there are no stock items (1.6189ms)
✔ GET /stock (8.9015ms)
▶ POST /stock
  ✔ creates stock with availableQuantity initialized to quantity and returns 201 (7.3712ms)
  ✔ rejects invalid inputs with HTTP 400 and does not write to DynamoDB (2.7476ms)
  ✔ returns 409 DUPLICATE_ID on conditional Put failure (5.0345ms)
✔ POST /stock (16.1909ms)
▶ PATCH /stock/{id}
  ✔ increases quantity and availableQuantity by delta while preserving reserved stock (6.7666ms)
  ✔ decreases quantity safely down to reserved stock so availableQuantity hits 0 without going negative (2.1463ms)
  ✔ handles no-op quantity update without modifying availableQuantity or leaving unused tokens (0.9204ms)
  ✔ rejects reduction below reserved stock with 409 without sending UpdateCommand (5.1819ms)
  ✔ returns 404 STOCK_NOT_FOUND when stock item does not exist (1.0622ms)
  ✔ classifies ConditionalCheckFailedException after concurrent claim as 409 INVALID_QUANTITY_REDUCTION (0.8308ms)
  ✔ classifies ConditionalCheckFailedException after concurrent quantity edit as 409 CONFLICT (0.6907ms)
  ✔ classifies ConditionalCheckFailedException after concurrent delete as 404 STOCK_NOT_FOUND (0.8439ms)
  ✔ rejects empty body, disallowed fields, invalid quantity, and whitespace id with 400 (0.9974ms)
✔ PATCH /stock/{id} (21.1247ms)
ℹ tests 55
ℹ suites 12
ℹ pass 55
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1564.6564
```

- `git status -s` (prior to writing this report):
```text
 M backend/index.mjs
 M backend/tests/router.test.mjs
?? backend/routes/claims.mjs
?? backend/tests/claims.test.mjs
```

---

## 8. AWS Changes

None. No AWS resources were created, modified, or deployed in Phase 4.

---

## 9. Remaining Issues

- **Person B review recommended:** Because Person A authored `backend/routes/claims.mjs` (with user authorization), Person B should review the claim transaction and delivery transaction together with Person A to satisfy the shared learning goal in Part 9.
- **IAM permissions to verify in Phase 6 deployment:** Actual least-privilege DynamoDB permissions for the Lambda execution role will be verified directly against live AWS during Phase 6 across all three tables (`BlanketRun-Needs`, `BlanketRun-Stock`, `BlanketRun-Claims`). Note (per Phase 4 review): our `TransactWriteCommand` items use only `Update` and `Put` actions with inline `ConditionExpression`s—not standalone `ConditionCheck` items—so do **not** blindly add `dynamodb:ConditionCheckItem` unless live testing or a future `ConditionCheck` item actually requires it. Start from the operations we invoke (`dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem`, `dynamodb:Scan`) and verify with real calls in Phase 6.
- **Mocked DynamoDB only:** Live `TransactWriteCommand` execution and concurrent Lambda invocations against real DynamoDB are queued for Phase 6 / Phase 7.
- **Node.js 22 binary still not installed locally** (tests ran on `v24.12.0`).
- **Cancellation (`CLAIMED -> CANCELLED`)** is intentionally not implemented yet (stretch feature).
- **Frontend not started yet** (Phase 5 covers `frontend/src/services/api.js` and `frontend/src/pages/Volunteer.jsx`).

---

## 10. Integration Requirements

1. **Complete backend route map (`backend/index.mjs`):**
   - `GET /health`
   - `GET /needs`, `POST /needs`, `PATCH /needs/{id}`
   - `GET /stock`, `POST /stock`, `PATCH /stock/{id}`
   - `GET /claims` (optional `?volunteerName=<name>`), `POST /claims`, `PATCH /claims/{id}`
2. **Response shapes for Phase 5 (`api.js` & `Volunteer.jsx`) and Person B's dashboards:**
   - `GET /needs` -> `{ "needs": [...] }`
   - `GET /stock` -> `{ "stock": [...] }`
   - `GET /claims` -> `{ "claims": [...] }`
   - All `POST` endpoints -> HTTP `201` with created record directly.
   - All `PATCH` endpoints -> HTTP `200` with updated record directly.
   - All errors -> `{ "error": { "code": "...", "message": "..." } }`.
3. **Claims UX notes for `Volunteer.jsx` (Phase 5):**
   - Send `{ needId, stockId, volunteerName, quantity }` to `POST /claims`.
   - Handle `409 INSUFFICIENT_STOCK` and `409 INSUFFICIENT_REMAINING_NEED` by showing a clear message and refreshing needs/stock.
   - Pickup: `PATCH /claims/{id}` with `{ "status": "PICKED_UP" }`.
   - Delivery: `PATCH /claims/{id}` with `{ "status": "DELIVERED" }`.

---

## 11. Specification Compliance

- Exact `BlanketRun-Claims` schema including denormalized `shelterName`, `collectionPoint`, `pickedUpAt`, and `deliveredAt`.
- Atomic 3-item `TransactWriteCommand` on `POST /claims` with exact condition expressions (`availableQuantity >= claimQuantity AND item = requestedItem`, `remainingQuantity >= claimQuantity AND item = requestedItem`, `attribute_not_exists(id)`).
- Pre-flight reads for meaningful error messages.
- Core lifecycle `CLAIMED -> PICKED_UP -> DELIVERED` enforced conditionally.
- Atomic 2-item delivery transaction using DynamoDB `ADD` on `deliveredQuantity`.
- Consistent `{ error: { code, message } }` error format and standard HTTP status codes (`200, 201, 400, 404, 409, 500`).
- Zero changes to `frontend/`, zero new dependencies, zero AWS changes.
- **Documented ownership note:** `backend/routes/claims.mjs` (originally assigned to Person B) was implemented by Person A with explicit user approval because Person B's file was not yet available locally or on remote branches.

---

## 12. Next Phase Recommendation

After review and approval of Phase 4, proceed to **Phase 5 — Volunteer Dashboard and API Integration** (Person A):

- Create `frontend/src/services/api.js` using `VITE_API_BASE_URL` and matching the exact backend API contract (`{ needs }`, `{ stock }`, `{ claims }`, errors `{ error: { code, message } }`).
- Create `frontend/src/pages/Volunteer.jsx` with live needs/stock matching, default quantity `min(need.remainingQuantity, stock.availableQuantity)`, claim submission, claims list with Pickup/Deliver actions, error & HTTP 409 handling, refresh after mutations, and ~5-second polling.
- Avoid modifying Person B's frontend files (`App.jsx`, `Shelter.jsx`, `Collection.jsx`, `Navbar.jsx`, `StatCard.jsx`, `StatusBadge.jsx`).

**STOP: Do not begin Phase 5 until this report has been reviewed and explicitly approved.**
