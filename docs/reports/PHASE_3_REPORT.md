# PHASE 3 REPORT — Stock Backend

**Owner:** Person A  
**Date:** 2026-12-19  
**Status:** Complete — awaiting review gate approval before starting Phase 4  
**AWS Deployment:** None performed in Phase 3 (local implementation and mocked DynamoDB tests only)

---

## 1. Objective

Implement the Phase 3 Stock backend strictly following the locked specification and existing architecture:

- Create `backend/routes/stock.mjs` implementing `GET /stock`, `POST /stock`, and `PATCH /stock/{id}`.
- Ensure `GET /stock` returns `{ "stock": [...] }` (and `{ "stock": [] }` when empty).
- Ensure `POST /stock` returns HTTP `201` with the created stock object directly.
- Ensure `PATCH /stock/{id}` preserves already-reserved stock (`quantity - availableQuantity`), never allows `availableQuantity` to become negative, and uses conditional DynamoDB updates to protect against concurrent modifications.
- Register Stock routes in `backend/index.mjs`.
- Add reproducible automated tests in `backend/tests/stock.test.mjs` and update `backend/tests/router.test.mjs`.
- Do not implement Claims endpoints, modify `frontend/`, or deploy to AWS.

---

## 2. Files Inspected

- `backend/index.mjs`
- `backend/routes/needs.mjs` (to mirror established conventions and concurrency patterns)
- `backend/tests/router.test.mjs`

---

## 3. Files Created

- `backend/routes/stock.mjs`
- `backend/tests/stock.test.mjs`
- `docs/reports/PHASE_3_REPORT.md` (this report)

---

## 4. Files Modified

- `backend/index.mjs` — Imported `{ createStock, listStock, updateStock }` from `./routes/stock.mjs` and registered:
  - `GET /stock`
  - `POST /stock`
  - `PATCH /stock/:id`
- `backend/tests/router.test.mjs` — Replaced the now-implemented `["GET", "/stock"]` unimplemented-route assertion with `["DELETE", "/stock"]`, `["PUT", "/stock"]`, and `["GET", "/stock/stock-123"]` (keeping `["GET", "/claims"]` as the unimplemented route returning `404`).

---

## 5. Implementation Details

### `backend/routes/stock.mjs`

Reuses `docClient` and `TABLES.STOCK` from `../db.mjs`, response helpers from `../utils/response.mjs`, validation helpers from `../utils/validation.mjs`, and `node:crypto` (`randomBytes`).

#### `GET /stock` (`listStock`)
- Executes `ScanCommand` on `TABLES.STOCK` in a pagination loop using `ExclusiveStartKey` / `LastEvaluatedKey`.
- Sorts by `availableQuantity` descending, with newest `createdAt` first as a deterministic tie-breaker (matching Part 7).
- Returns HTTP `200` with `{ "stock": [ ... ] }` (`{ "stock": [] }` when empty).

#### `POST /stock` (`createStock`)
- Parses body via `parseJsonBody(event)` and validates:
  - `collectionPoint`: trimmed non-empty string (max 100 chars)
  - `item`: exact match in `["BLANKETS", "JACKETS", "FOOD", "MEDICINE"]`
  - `quantity`: positive integer (`1..10000`)
- Generates ID as `stock-${randomBytes(4).toString("hex")}` (8 hex chars, e.g., `stock-2b7d44aa`).
- Initializes `availableQuantity = quantity` and sets `createdAt` and `updatedAt` to the same ISO timestamp.
- Writes with `PutCommand` and `ConditionExpression: "attribute_not_exists(#id)"` (returns `409 DUPLICATE_ID` on collision).
- Returns HTTP `201` with the created stock object directly.

#### `PATCH /stock/{id}` (`updateStock`)
- Validates `params.id` with `validateId`.
- Parses body and enforces strict field allowlist `["quantity"]` (rejects empty body / missing `quantity` with `400 NO_UPDATES`, disallowed keys such as `availableQuantity`, `collectionPoint`, `item` with `400 INVALID_FIELD`, invalid quantities with `400 INVALID_QUANTITY`).
- Reads current item via `GetCommand` (returns `404 STOCK_NOT_FOUND` if missing).
- Computes `reservedQuantity = existing.quantity - existing.availableQuantity`.
- Pre-flight check: if `newQuantity < reservedQuantity`, returns `409 INVALID_QUANTITY_REDUCTION` without issuing `UpdateCommand`.
- Computes `delta = newQuantity - existing.quantity` and executes a conditional `UpdateCommand`:
  - **Increase (`delta > 0`):**
    - `SET #updatedAt = :updatedAt, #quantity = :newQuantity, #availableQuantity = #availableQuantity + :delta`
    - `ConditionExpression: attribute_exists(#id) AND #quantity = :expectedQuantity`
    - Preserves any concurrent claim reservation made between `Get` and `Update`.
  - **Decrease (`delta < 0`, `decrease = -delta`):**
    - `SET #updatedAt = :updatedAt, #quantity = :newQuantity, #availableQuantity = #availableQuantity - :decrease`
    - `ConditionExpression: attribute_exists(#id) AND #quantity = :expectedQuantity AND #availableQuantity >= :decrease`
    - Guarantees `availableQuantity` can never drop below `0` even under concurrent claims.
  - **No-op (`delta === 0`):**
    - `SET #updatedAt = :updatedAt`
    - `ConditionExpression: attribute_exists(#id) AND #quantity = :expectedQuantity`
    - Does not include unused `:newQuantity` or `#availableQuantity` tokens.
- Uses `ExpressionAttributeNames` / `ExpressionAttributeValues` with zero unused tokens across all three branches (verified by `assertAllExpressionTokensUsed` in tests).
- Uses `ReturnValues: "ALL_NEW"`.
- On `ConditionalCheckFailedException`, re-reads once to classify accurately:
  - Deleted concurrently -> `404 STOCK_NOT_FOUND`
  - `newQuantity < (latest.quantity - latest.availableQuantity)` -> `409 INVALID_QUANTITY_REDUCTION`
  - Concurrent `quantity` edit -> `409 CONFLICT`
- Returns HTTP `200` with the updated stock object directly.

### Design decisions flagged for review
1. **Strict PATCH allowlist:** Only `quantity` is updatable via `PATCH /stock/{id}`; disallowed keys return `400 INVALID_FIELD`.
2. **Backend sorting on `GET /stock`:** Sorted by `availableQuantity` descending (then newest `createdAt` first), consistent with Part 7 matching rules.
3. **Response shape consistency:** Matches Phase 2 — `GET /stock` returns `{ "stock": [...] }`, while `POST /stock` and `PATCH /stock/{id}` return the single stock object directly.
4. **No `reservedQuantity` stored in DynamoDB:** Stored schema matches Part 3.2 exactly (`id`, `collectionPoint`, `item`, `quantity`, `availableQuantity`, `createdAt`, `updatedAt`).

---

## 6. Tests Performed

Single command executed from repository root:

```powershell
node --check backend/db.mjs; node --check backend/utils/response.mjs; node --check backend/utils/validation.mjs; node --check backend/routes/needs.mjs; node --check backend/routes/stock.mjs; node --check backend/index.mjs; npm --prefix backend test; git status -s
```

---

## 7. Test Results

- `node --check` on all 6 backend `.mjs` files: exited with code `0`.
- `npm --prefix backend test` (Node `v24.12.0`): exited with code `0` — **40/40 passed across 9 suites** in `310.6079ms`:

```text
> backend@1.0.0 test
> node --test

▶ deriveNeedStatus
  ✔ applies the exact priority order specified in Part 3.1 (0.7596ms)
✔ deriveNeedStatus (1.6332ms)
▶ GET /needs
  ✔ scans all pages, derives status, and sorts by urgency then newest first (2.5218ms)
  ✔ returns { needs: [] } when there are no needs (0.3896ms)
✔ GET /needs (3.0771ms)
▶ POST /needs
  ✔ creates a need with initialized quantities and never stores status in DynamoDB (2.304ms)
  ✔ rejects invalid inputs with HTTP 400 and does not write to DynamoDB (0.8857ms)
  ✔ returns 409 DUPLICATE_ID on conditional Put failure (0.8558ms)
✔ POST /needs (4.505ms)
▶ PATCH /needs/{id}
  ✔ increases quantity and adjusts remainingQuantity atomically via conditional update (1.6948ms)
  ✔ decreases quantity safely when staying at or above allocatedQuantity (0.532ms)
  ✔ updates urgency only without reading or changing quantities (0.3532ms)
  ✔ handles no-op quantity update with urgency change cleanly (0.4568ms)
  ✔ rejects reduction below allocatedQuantity with 409 without sending UpdateCommand (0.3057ms)
  ✔ returns 404 NEED_NOT_FOUND when need does not exist (0.3337ms)
  ✔ returns 404 NEED_NOT_FOUND on urgency-only update when item does not exist (0.3569ms)
  ✔ classifies ConditionalCheckFailedException after concurrent claim as 409 INVALID_QUANTITY_REDUCTION (0.3171ms)
  ✔ classifies ConditionalCheckFailedException after concurrent quantity edit as 409 CONFLICT (0.3144ms)
  ✔ classifies ConditionalCheckFailedException after concurrent delete as 404 NEED_NOT_FOUND (0.3721ms)
  ✔ rejects empty body, disallowed fields, invalid quantity/urgency, and whitespace id with 400 (0.3509ms)
✔ PATCH /needs/{id} (5.8649ms)
▶ db and utils foundation
  ✔ exports ap-south-1 region, frozen table names, and DocumentClient (1.6972ms)
  ✔ formats JSON responses and errors without CORS headers (0.4676ms)
  ✔ validates constants, JSON bodies, strings, enums, quantities, and ids (0.8342ms)
✔ db and utils foundation (4.0508ms)
▶ Lambda HTTP API v2.0 router
  ✔ handles GET /health, trailing slash, and lowercase method (2.4813ms)
  ✔ matches parameterized routes and URL-decodes path params (1.8652ms)
  ✔ returns 400 INVALID_PATH_PARAM on malformed URL encoding (0.469ms)
  ✔ returns 404 NOT_FOUND for unsupported methods, unknown paths, and unimplemented routes (0.513ms)
  ✔ returns 400 INVALID_REQUEST when HTTP method is missing (0.2727ms)
  ✔ returns 500 INTERNAL_ERROR without leaking internal details on unexpected exceptions (0.7275ms)
✔ Lambda HTTP API v2.0 router (6.989ms)
▶ GET /stock
  ✔ scans all pages and returns { stock: [...] } sorted by availableQuantity descending (3.9568ms)
  ✔ returns { stock: [] } when there are no stock items (0.6634ms)
✔ GET /stock (6.0893ms)
▶ POST /stock
  ✔ creates stock with availableQuantity initialized to quantity and returns 201 (2.9959ms)
  ✔ rejects invalid inputs with HTTP 400 and does not write to DynamoDB (1.3669ms)
  ✔ returns 409 DUPLICATE_ID on conditional Put failure (0.8488ms)
✔ POST /stock (5.5699ms)
▶ PATCH /stock/{id}
  ✔ increases quantity and availableQuantity by delta while preserving reserved stock (1.6978ms)
  ✔ decreases quantity safely down to reserved stock so availableQuantity hits 0 without going negative (0.6827ms)
  ✔ handles no-op quantity update without modifying availableQuantity or leaving unused tokens (0.4289ms)
  ✔ rejects reduction below reserved stock with 409 without sending UpdateCommand (0.3218ms)
  ✔ returns 404 STOCK_NOT_FOUND when stock item does not exist (0.3572ms)
  ✔ classifies ConditionalCheckFailedException after concurrent claim as 409 INVALID_QUANTITY_REDUCTION (0.4701ms)
  ✔ classifies ConditionalCheckFailedException after concurrent quantity edit as 409 CONFLICT (0.6657ms)
  ✔ classifies ConditionalCheckFailedException after concurrent delete as 404 STOCK_NOT_FOUND (0.8055ms)
  ✔ rejects empty body, disallowed fields, invalid quantity, and whitespace id with 400 (0.9757ms)
✔ PATCH /stock/{id} (7.236ms)
ℹ tests 40
ℹ suites 9
ℹ pass 40
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 310.6079
```

- `git status -s` (prior to writing this report):
```text
 M backend/index.mjs
 M backend/package.json
?? backend/db.mjs
?? backend/routes/
?? backend/tests/
?? backend/utils/
?? docs/
```

---

## 8. AWS Changes

None. No AWS resources were created, modified, or deployed in Phase 3.

---

## 9. Remaining Issues

- **Claims endpoints** are intentionally not implemented yet (Phase 4 — Person B owns `backend/routes/claims.mjs`).
- **Node.js 22 binary still not installed locally** (tests ran on `v24.12.0`; Phase 2 previously verified the same style/API subset passes on `v20.20.2`).
- **Mocked DynamoDB only:** Live DynamoDB calls and IAM permissions remain queued for Phase 6 deployment and verification.
- **No frontend changes** (Volunteer dashboard + `api.js` are Phase 5).
- **Reminder:** Do not deploy until API Gateway CORS is configured (Phase 6), since Lambda omits CORS headers.

---

## 10. Integration Requirements

For **Person B**:

1. **Stock API response shapes:**
   - `GET /stock` returns `{ "stock": [ ... ] }` (`{ "stock": [] }` when empty), sorted by `availableQuantity` descending then newest `createdAt` first.
   - `POST /stock` returns HTTP `201` with the created stock object directly.
   - `PATCH /stock/{id}` returns HTTP `200` with the updated stock object directly.
2. **Fields present on every `BlanketRun-Stock` item:**
   - `id`, `collectionPoint`, `item`, `quantity`, `availableQuantity`, `createdAt`, `updatedAt`.
3. **Claims transaction compatibility (`backend/routes/claims.mjs`):**
   - In the atomic claim `TransactWriteCommand`, decrement `availableQuantity` with condition `availableQuantity >= claimQuantity AND item = requestedItem`.
   - Do **not** modify `quantity` during claims (reserved stock is derived as `quantity - availableQuantity`).
4. **Conventions for `Collection.jsx`:**
   - Send only `{ quantity }` to `PATCH /stock/{id}` (extra/immutable fields return HTTP `400 INVALID_FIELD`).
   - Handle HTTP `409 INVALID_QUANTITY_REDUCTION` when attempting to reduce below reserved stock, and `409 CONFLICT` on concurrent modification.

---

## 11. Specification Compliance

- Implements `GET /stock`, `POST /stock`, `PATCH /stock/{id}` per Part 5.
- `GET /stock` returns `{ "stock": [...] }`.
- `POST /stock` returns HTTP `201` with the created stock object.
- Follows exact `BlanketRun-Stock` schema (no extra stored fields).
- Preserves already-reserved stock and prevents negative `availableQuantity` with conditional updates.
- Uses consistent `{ error: { code, message } }` error format and standard HTTP status codes (`200, 201, 400, 404, 409, 500`).
- Zero changes to `frontend/`, zero Claims routes implemented, zero new dependencies, zero AWS changes.
- **Minor deviations:** None.

---

## 12. Next Phase Recommendation

After review and approval of Phase 3, proceed to **Phase 4 — Claims Integration and Backend Completion** (collaborating with Person B):

- Inspect Person B's `backend/routes/claims.mjs` once delivered.
- Verify it matches the agreed API contract, shared `db.mjs` / `utils/*` modules, atomic `TransactWriteCommand` requirements, and `GET /claims` response shape (`{ "claims": [...] }`).
- Integrate Claims routes into `backend/index.mjs`, update router tests, and run full backend tests including transaction conflict and lifecycle scenarios.

**STOP: Do not begin Phase 4 until this report has been reviewed and explicitly approved.**
