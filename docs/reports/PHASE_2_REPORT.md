# PHASE 2 REPORT — Needs Backend

**Owner:** Person A  
**Date:** 2026-12-19  
**Status:** Complete (updated with Phase 2 review fix) — awaiting final review gate approval before starting Phase 3  
**AWS Deployment:** None performed in Phase 2 (local implementation and mocked DynamoDB tests only)

> **Review Revision Note:** Per ChatGPT's Phase 2 review, `GET /needs` was updated from a bare array to `{ "needs": [...] }` (returning `{ "needs": [] }` when empty). `POST /needs` and `PATCH /needs/{id}` response shapes were left unchanged, and all need objects with derived `status` fields remain unchanged. The test suite was updated and re-run (26/26 passed).

---

## 1. Objective

Implement the Phase 2 Needs backend strictly following the locked specification and Phase 1 review follow-ups:

- Create `backend/routes/needs.mjs` with `GET /needs`, `POST /needs`, and `PATCH /needs/{id}`.
- Follow the exact `BlanketRun-Needs` schema (initializing `allocatedQuantity = 0`, `remainingQuantity = quantity`, `deliveredQuantity = 0`).
- Implement derived need status logic (`FULFILLED`, `FULLY_RESERVED`, `PARTIALLY_RESERVED`, `OPEN`) without storing `status` in DynamoDB.
- Enforce conditional updates in `PATCH /needs/{id}` so quantity cannot be reduced below `allocatedQuantity` and concurrent modifications cannot corrupt `remainingQuantity`.
- Register the Needs routes in `backend/index.mjs`.
- Address Phase 1 review follow-ups:
  1. Add reproducible automated tests inside the repository (`backend/tests/` + `npm test`).
  2. Expand router tests to cover parameterized routes, malformed URL encoding, unsupported methods, and unexpected exceptions.
  3. Check runtime compatibility toward Node.js 22.x (AWS Lambda runtime).
- Keep DynamoDB IAM and live connectivity verification queued for Phase 6.
- Do not implement Stock or Claims endpoints, modify `frontend/`, or deploy to AWS.

---

## 2. Files Inspected

- `backend/db.mjs`
- `backend/index.mjs`
- `backend/package.json`
- `backend/utils/response.mjs`
- `backend/utils/validation.mjs`
- Checked locally installed Node versions via `where.exe node` and `nvm list` (`24.12.0` active, `20.20.2` installed; `22.x` not installed locally).

---

## 3. Files Created

- `backend/routes/needs.mjs`
- `backend/tests/needs.test.mjs`
- `backend/tests/router.test.mjs`
- `docs/reports/PHASE_2_REPORT.md` (this report)

---

## 4. Files Modified

- `backend/index.mjs` — Imported `{ createNeed, listNeeds, updateNeed }` from `./routes/needs.mjs` and registered:
  - `GET /needs`
  - `POST /needs`
  - `PATCH /needs/:id`
- `backend/package.json` — Updated `"test"` script from placeholder error command to `"node --test"`. No dependencies or lockfile changes were made.

---

## 5. Implementation Details

### `backend/routes/needs.mjs`

Uses `docClient` and `TABLES.NEEDS` from `../db.mjs`, response helpers from `../utils/response.mjs`, validation helpers from `../utils/validation.mjs`, and `node:crypto` (`randomBytes`).

#### Derived status (`deriveNeedStatus`)
Matches Part 3.1 priority order exactly:
1. `need.deliveredQuantity === need.quantity` -> `"FULFILLED"`
2. `need.allocatedQuantity === need.quantity` -> `"FULLY_RESERVED"`
3. `need.allocatedQuantity > 0` -> `"PARTIALLY_RESERVED"`
4. Otherwise -> `"OPEN"`

`status` is **never written to DynamoDB**. `withDerivedStatus(need)` attaches `status` only when returning API responses.

#### `GET /needs` (`listNeeds`)
- Executes `ScanCommand` on `TABLES.NEEDS` in a pagination loop using `ExclusiveStartKey` / `LastEvaluatedKey` so results are not truncated if the table exceeds 1 MB.
- Sorts results by urgency (`HIGH` -> `MEDIUM` -> `LOW`) and newest `createdAt` first within the same urgency (matching Part 7).
- Attaches derived `status` to each item.
- Returns HTTP `200` with `{ "needs": [ ... ] }` (`{ "needs": [] }` if empty).

#### `POST /needs` (`createNeed`)
- Parses body via `parseJsonBody(event)` and validates:
  - `shelterName`: trimmed non-empty string (max 100 chars)
  - `item`: exact match in `["BLANKETS", "JACKETS", "FOOD", "MEDICINE"]`
  - `quantity`: positive integer (`1..10000`)
  - `urgency`: exact match in `["HIGH", "MEDIUM", "LOW"]`
- Generates ID as `need-${randomBytes(4).toString("hex")}` (8 hex chars, e.g., `need-a1b2c3d4`).
- Initializes:
  - `allocatedQuantity: 0`
  - `remainingQuantity: quantity`
  - `deliveredQuantity: 0`
  - `createdAt` and `updatedAt` to the same ISO timestamp
- Writes with `PutCommand` and `ConditionExpression: "attribute_not_exists(#id)"` (returns HTTP `409 DUPLICATE_ID` on collision).
- Does **not** store `status` in DynamoDB.
- Returns HTTP `201` with the created need object including derived `status: "OPEN"`.

#### `PATCH /needs/{id}` (`updateNeed`)
- Validates `params.id` with `validateId`.
- Parses body and requires at least one updatable field (`quantity` or `urgency`).
- Rejects any field outside `["quantity", "urgency"]` with HTTP `400 INVALID_FIELD` so immutable/managed fields (`allocatedQuantity`, `deliveredQuantity`, `remainingQuantity`, `item`, `shelterName`, `id`, `status`, timestamps) cannot be overwritten.
- **Urgency-only update:** Uses a single `UpdateCommand` setting `#urgency` and `#updatedAt` with `ConditionExpression: "attribute_exists(#id)"`, returning `404 NEED_NOT_FOUND` on conditional failure.
- **Quantity update (with optional urgency):**
  1. Reads the current need via `GetCommand` (returns `404 NEED_NOT_FOUND` if missing).
  2. Pre-flight check: if `newQuantity < existing.allocatedQuantity`, returns `409 INVALID_QUANTITY_REDUCTION` without issuing an update.
  3. Computes `delta = newQuantity - existing.quantity` and executes a conditional `UpdateCommand`:
     - Always checks: `attribute_exists(#id) AND #quantity = :expectedQuantity AND #allocatedQuantity <= :newQuantity`
     - If `delta > 0`: `SET #quantity = :newQuantity, #remainingQuantity = #remainingQuantity + :delta`
     - If `delta < 0`: `SET #quantity = :newQuantity, #remainingQuantity = #remainingQuantity - :decrease` and additionally checks `#remainingQuantity >= :decrease`
     - If `delta === 0`: updates only `#updatedAt` (and `#urgency` if provided) while preserving the condition checks.
     - Uses `ExpressionAttributeNames` / `ExpressionAttributeValues` with zero unused tokens in all three branches.
     - Uses `ReturnValues: "ALL_NEW"`.
  4. **Why relative `remainingQuantity` adjustment matters:** If a volunteer claims stock concurrently between `GetCommand` and `UpdateCommand`, DynamoDB evaluates the condition against the latest item and adjusts `remainingQuantity` relative to the latest value instead of overwriting it—preserving `remainingQuantity = quantity - allocatedQuantity` in every outcome.
  5. On `ConditionalCheckFailedException`, re-reads once to classify accurately:
     - Deleted concurrently -> `404 NEED_NOT_FOUND`
     - `newQuantity < latest.allocatedQuantity` -> `409 INVALID_QUANTITY_REDUCTION`
     - `quantity` edited concurrently -> `409 CONFLICT`

### Design decisions flagged for review
1. **List response shape (updated per review):** `GET /needs` returns `{ "needs": [ ... ] }` (and `{ "needs": [] }` when empty). `POST /needs` and `PATCH /needs/{id}` return the single need object directly.
2. **Derived `status` in API responses:** Never stored in DynamoDB; computed and included on `GET`, `POST`, and `PATCH` responses.
3. **Strict PATCH field allowlist:** Unknown or immutable keys in `PATCH /needs/{id}` return HTTP `400 INVALID_FIELD` instead of being silently ignored.
4. **Extra `GET /needs` sorting:** Backend sorts by urgency then newest `createdAt` first (matches frontend matching rules in Part 7).
5. **Reproducible tests without extra dependencies:** Uses Node's built-in `node:test`, `node:assert/strict`, and `mock.method(docClient, "send", ...)` inside `backend/tests/`. Also includes an assertion helper (`assertAllExpressionTokensUsed`) ensuring no unused DynamoDB expression tokens can cause runtime `ValidationException`.

---

## 6. Tests Performed

1. Checked available Node versions:
   ```powershell
   where.exe node; if (Get-Command nvm -ErrorAction SilentlyContinue) { nvm list } else { Write-Output "No nvm found" }
   ```
2. Syntax check and repo test suite (active Node `v24.12.0`):
   ```powershell
   node --check backend/db.mjs; node --check backend/utils/response.mjs; node --check backend/utils/validation.mjs; node --check backend/routes/needs.mjs; node --check backend/index.mjs; npm --prefix backend test
   ```
3. Compatibility run on installed Node `v20.20.2` (explicit paths):
   ```powershell
   $n20 = "$env:NVM_HOME\v20.20.2\node.exe"; & $n20 --test backend/tests/needs.test.mjs backend/tests/router.test.mjs
   ```
4. Checked working tree:
   ```powershell
   git status -s
   ```

---

## 7. Test Results

- **`node --check`** on all 5 backend `.mjs` files: exited with code `0`.
- **Re-run after review fix (`node --check backend/routes/needs.mjs; npm --prefix backend test`, Node `v24.12.0`)**: exited with code `0` — **26/26 passed across 6 suites** in `290.6699ms`:
  ```text
  ▶ deriveNeedStatus
    ✔ applies the exact priority order specified in Part 3.1 (1.1385ms)
  ✔ deriveNeedStatus (2.0179ms)
  ▶ GET /needs
    ✔ scans all pages, derives status, and sorts by urgency then newest first (32.4711ms)
    ✔ returns { needs: [] } when there are no needs (0.5705ms)
  ✔ GET /needs (33.2591ms)
  ▶ POST /needs
    ✔ creates a need with initialized quantities and never stores status in DynamoDB (3.1403ms)
    ✔ rejects invalid inputs with HTTP 400 and does not write to DynamoDB (0.8289ms)
    ✔ returns 409 DUPLICATE_ID on conditional Put failure (0.4426ms)
  ✔ POST /needs (4.6888ms)
  ▶ PATCH /needs/{id}
    ✔ increases quantity and adjusts remainingQuantity atomically via conditional update (1.4664ms)
    ✔ decreases quantity safely when staying at or above allocatedQuantity (0.3634ms)
    ✔ updates urgency only without reading or changing quantities (0.3303ms)
    ✔ handles no-op quantity update with urgency change cleanly (0.3716ms)
    ✔ rejects reduction below allocatedQuantity with 409 without sending UpdateCommand (0.2578ms)
    ✔ returns 404 NEED_NOT_FOUND when need does not exist (0.2465ms)
    ✔ returns 404 NEED_NOT_FOUND on urgency-only update when item does not exist (0.3052ms)
    ✔ classifies ConditionalCheckFailedException after concurrent claim as 409 INVALID_QUANTITY_REDUCTION (0.3126ms)
    ✔ classifies ConditionalCheckFailedException after concurrent quantity edit as 409 CONFLICT (0.3008ms)
    ✔ classifies ConditionalCheckFailedException after concurrent delete as 404 NEED_NOT_FOUND (0.3499ms)
    ✔ rejects empty body, disallowed fields, invalid quantity/urgency, and whitespace id with 400 (0.3352ms)
  ✔ PATCH /needs/{id} (5.0485ms)
  ▶ db and utils foundation
    ✔ exports ap-south-1 region, frozen table names, and DocumentClient (2.1875ms)
    ✔ formats JSON responses and errors without CORS headers (0.4643ms)
    ✔ validates constants, JSON bodies, strings, enums, quantities, and ids (0.6713ms)
  ✔ db and utils foundation (4.2882ms)
  ▶ Lambda HTTP API v2.0 router
    ✔ handles GET /health, trailing slash, and lowercase method (1.6489ms)
    ✔ matches parameterized routes and URL-decodes path params (1.1446ms)
    ✔ returns 400 INVALID_PATH_PARAM on malformed URL encoding (0.2964ms)
    ✔ returns 404 NOT_FOUND for unsupported methods, unknown paths, and unimplemented routes (0.6283ms)
    ✔ returns 400 INVALID_REQUEST when HTTP method is missing (0.2352ms)
    ✔ returns 500 INTERNAL_ERROR without leaking internal details on unexpected exceptions (0.5247ms)
  ✔ Lambda HTTP API v2.0 router (4.878ms)
  ℹ tests 26
  ℹ suites 6
  ℹ pass 26
  ℹ fail 0
  ℹ cancelled 0
  ℹ skipped 0
  ℹ todo 0
  ℹ duration_ms 290.6699
  ```
- **Node `v20.20.2` compatibility run (prior to 1-line wrapper fix)**: exited with code `0` — **26/26 passed across 6 suites** in `497.493ms` (note: AWS SDK v3 emitted a `NodeVersionSupportWarning` noting Node >=22 will be required after January 2027; Lambda runtime is already Node.js 22.x).
- **`git status -s`** (prior to writing this report):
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

None. No AWS resources were created, modified, or deployed in Phase 2.

---

## 9. Remaining Issues

- **Node.js 22 binary not installed locally:** Only `24.12.0` and `20.20.2` are present via `nvm`. Code passed cleanly on both `20.20.2` and `24.12.0`, using only standard APIs supported in Node.js 22.x, but has not yet been executed on Node.js 22 itself.
- **Mocked DynamoDB only:** Real DynamoDB calls, IAM permissions (`dynamodb:Scan`, `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem`), and expression evaluation against AWS DynamoDB have not yet been executed (scheduled for Phase 6 deployment and live testing).
- **Stock and Claims endpoints** are not implemented yet (Phases 3 and 4).
- **Unlikely `GET /needs` pagination edge case:** If the table ever grows very large, a full scan could be slow; acceptable for the hackathon MVP (complex GSIs are explicitly out of scope).
- **Minor untested branch:** Re-read inside `updateNeed`'s `ConditionalCheckFailedException` catch block assumes the re-read succeeds; if the re-read itself throws, the top-level handler returns `500 INTERNAL_ERROR` (safe behavior).
- **Reminder:** Do not deploy until API Gateway CORS is configured (Phase 6), since Lambda intentionally omits CORS headers.

---

## 10. Integration Requirements

For **Person B**:

1. **Needs API response shape:**
   - `GET /needs` returns `{ "needs": [ ... ] }` (`{ "needs": [] }` when empty), sorted by urgency (`HIGH`, `MEDIUM`, `LOW`) then newest `createdAt` first.
   - `POST /needs` returns HTTP `201` with the created need object.
   - `PATCH /needs/{id}` returns HTTP `200` with the updated need object.
   - Every returned need includes derived `status` (`OPEN`, `PARTIALLY_RESERVED`, `FULLY_RESERVED`, `FULFILLED`), even though `status` is **not** stored in DynamoDB.
2. **Fields present on every `BlanketRun-Needs` item:**
   - `id`, `shelterName`, `item`, `quantity`, `allocatedQuantity`, `remainingQuantity`, `deliveredQuantity`, `urgency`, `createdAt`, `updatedAt`.
3. **Claims transaction compatibility (`backend/routes/claims.mjs`):**
   - When creating a claim, update the need conditionally using `remainingQuantity >= claimQuantity AND item = requestedItem`, incrementing `allocatedQuantity` and decrementing `remainingQuantity`.
   - When delivering a claim, increment `deliveredQuantity` using DynamoDB `ADD` inside the delivery transaction.
   - Do **not** write `status` into `BlanketRun-Needs`.
4. **Conventions for `Shelter.jsx`:**
   - Send only `{ quantity }`, `{ urgency }`, or `{ quantity, urgency }` to `PATCH /needs/{id}`. Extra/immutable fields return HTTP `400 INVALID_FIELD`.
   - Handle HTTP `409 INVALID_QUANTITY_REDUCTION` when a shelter tries to reduce `quantity` below `allocatedQuantity`, and `409 CONFLICT` on concurrent modification.

---

## 11. Specification Compliance

- Implements `GET /needs`, `POST /needs`, `PATCH /needs/{id}` per Part 5.
- Follows exact `BlanketRun-Needs` schema and invariants (`allocatedQuantity = 0`, `remainingQuantity = quantity`, `deliveredQuantity = 0` on create; `remainingQuantity = quantity - allocatedQuantity` maintained on update).
- Derives status with the exact priority table and never stores `status` in DynamoDB.
- Rejects reductions below `allocatedQuantity` with HTTP `409`.
- Uses conditional writes to prevent unsafe concurrent modifications.
- Uses consistent `{ error: { code, message } }` error format and HTTP status codes (`200, 201, 400, 404, 409, 500`).
- Zero changes to `frontend/`, zero new npm dependencies, zero AWS changes.
- **Minor deviations:** None. (Including derived `status` in API responses, strict PATCH field allowlist, and backend sorting by urgency/createdAt are noted in Section 5 for review confirmation.)
- **Resolved review item:** `GET /needs` updated from bare array to `{ "needs": [...] }` per Phase 2 review (`POST /needs` and `PATCH /needs/{id}` unchanged).

---

## 12. Next Phase Recommendation

After review and approval of Phase 2, proceed to **Phase 3 — Stock Backend** (Person A):

- Create `backend/routes/stock.mjs` implementing `GET /stock`, `POST /stock`, and `PATCH /stock/{id}`.
- Preserve already-reserved stock (`quantity - availableQuantity`) when updating stock quantities and never allow `availableQuantity` to go negative.
- Use conditional updates preventing unsafe concurrent modifications (matching the pattern established in `needs.mjs`).
- Register Stock routes in `backend/index.mjs` and add `backend/tests/stock.test.mjs`.

**STOP: Do not begin Phase 3 until this report has been reviewed and explicitly approved.**
