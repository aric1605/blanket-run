# PHASE 1 REPORT — Backend Foundation

**Owner:** Person A  
**Date:** 2026-12-19  
**Status:** Complete — awaiting review gate approval before starting Phase 2  
**AWS Deployment:** None performed in Phase 1 (local implementation and checks only)

---

## 1. Objective

Inspect the existing `blanket-run` repository and build the Phase 1 backend foundation:

- Shared DynamoDB DocumentClient in `backend/db.mjs` configured for the three existing tables in `ap-south-1`.
- Standard JSON response helper in `backend/utils/response.mjs` (without Lambda-level CORS headers).
- Shared validation helper and domain constants in `backend/utils/validation.mjs`.
- Modular Lambda router in `backend/index.mjs` compatible with API Gateway HTTP API payload format 2.0, including explicit `GET /health` and JSON 404 responses for unknown paths.
- Local verification without modifying `frontend/`, installing new dependencies, implementing Needs/Stock/Claims endpoints, or deploying to AWS.

---

## 2. Files Inspected

- Repository root: `C:\Coding\Projects\Aws\blanket-run` (contains `.git/`, `backend/`, `docs/` [empty], `frontend/`).
- `git log -n 5 --oneline` / `git branch -a`: branch `main` at commit `9d0a40d Initialize backend and first Lambda handler` (preceded by `bfbc54d Initial project setup`).
- `backend/index.mjs` — starter Lambda handler returning HTTP 200 `{ message: "Blanket Run backend is running!", status: "healthy" }` with `Content-Type: application/json` and `Access-Control-Allow-Origin: *`.
- `backend/package.json` — `"main": "index.js"`, `"type": "commonjs"`, dependencies:
  - `@aws-sdk/client-dynamodb`: `^3.1194.0`
  - `@aws-sdk/lib-dynamodb`: `^3.1194.0`
- `backend/node_modules/@aws-sdk/` — confirmed both `@aws-sdk/client-dynamodb` and `@aws-sdk/lib-dynamodb` are installed at version `3.1194.0`.
- `frontend/` (read-only inspection, no edits made):
  - Fresh Vite + React template (`react: ^19.3.1`, `react-dom: ^19.3.1`, `vite: ^8.4.3`, `"type": "module"`).
  - Inspected `frontend/package.json`, `frontend/vite.config.js`, `frontend/src/main.jsx`.
  - No custom Blanket Run components, pages, or services exist yet.
- Environment check: local `node -v` is `v24.12.0`, `npm -v` is `11.6.2`.

---

## 3. Files Created

- `backend/db.mjs`
- `backend/utils/response.mjs`
- `backend/utils/validation.mjs`
- `docs/reports/PHASE_1_REPORT.md` (this report)

*(A temporary verification script was created outside the repo in the conversation scratch directory and is not committed to the repository.)*

---

## 4. Files Modified

- `backend/index.mjs` — Replaced the single-response starter handler with a modular HTTP API v2.0 router exposing explicit `GET /health`, parameter segment matching (`:param`) with URL-decoding error handling, trailing-slash normalization, JSON 404 responses for unknown/unimplemented routes, and top-level error handling returning JSON 500. Removed the starter `Access-Control-Allow-Origin: *` header so API Gateway owns CORS.
- `backend/package.json` — Updated `"main"` from `"index.js"` to `"index.mjs"` to match the actual entry file. No dependencies or lockfile changes were made.

---

## 5. Implementation Details

### `backend/db.mjs`
- Creates a single `DynamoDBClient` and wraps it in `DynamoDBDocumentClient` at module scope so warm Lambda invocations reuse the client.
- Configures `AWS_REGION` as `process.env.AWS_REGION || "ap-south-1"`.
- Exports frozen `TABLES` object mapping to the existing DynamoDB tables (with environment-variable overrides for flexibility):
  - `TABLES.NEEDS`: `process.env.NEEDS_TABLE || "BlanketRun-Needs"`
  - `TABLES.STOCK`: `process.env.STOCK_TABLE || "BlanketRun-Stock"`
  - `TABLES.CLAIMS`: `process.env.CLAIMS_TABLE || "BlanketRun-Claims"`
- Sets `marshallOptions: { removeUndefinedValues: true }` on `DynamoDBDocumentClient`.

### `backend/utils/response.mjs`
- Defines frozen header `{ "Content-Type": "application/json" }`.
- Intentionally omits all `Access-Control-*` headers per Part 6 of the specification (API Gateway handles CORS to avoid duplicate/conflicting headers).
- Exports: `jsonResponse(statusCode, payload)`, `ok(data)`, `created(data)`, `errorResponse(statusCode, code, message)`, `badRequest(code, message)`, `notFound(code, message)`, `conflict(code, message)`, and `internalError(message)`.
- Error payloads follow the exact contract:
  ```json
  {
    "error": {
      "code": "NOT_FOUND",
      "message": "Route not found: GET /unknown"
    }
  }
  ```

### `backend/utils/validation.mjs`
- Exports frozen constants:
  - `ALLOWED_ITEMS`: `["BLANKETS", "JACKETS", "FOOD", "MEDICINE"]`
  - `ALLOWED_URGENCY`: `["HIGH", "MEDIUM", "LOW"]`
  - `CLAIM_STATUSES`: `["CLAIMED", "PICKED_UP", "DELIVERED", "CANCELLED"]`
  - `MAX_QUANTITY`: `10000`
  - `MAX_NAME_LENGTH`: `100`
  - `MAX_ID_LENGTH`: `128`
- Exports pure validation helpers returning `{ ok: true, value }` or `{ ok: false, error: { code, message } }`:
  - `parseJsonBody(event)` — handles missing/empty body, plain JSON strings, `isBase64Encoded: true` payloads, invalid JSON, and non-object JSON (`null`, arrays, primitives).
  - `validateNonEmptyString(value, fieldName, maxLength)` — ensures string type, trims whitespace, rejects empty or overly long values.
  - `validateItem(value)` — strictly requires exact uppercase match in `ALLOWED_ITEMS` (does not silently coerce lowercase strings).
  - `validateUrgency(value)` — strictly requires exact uppercase match in `ALLOWED_URGENCY`.
  - `validateQuantity(value, fieldName)` — requires `typeof value === "number"`, `Number.isInteger(value)`, and `1 <= value <= MAX_QUANTITY` (rejects numeric strings, floats, zero, negatives, `NaN`, `Infinity`).
  - `validateId(value, fieldName)` — trims, checks non-empty and length <= `MAX_ID_LENGTH`, rejects embedded whitespace.

### `backend/index.mjs`
- Reads `event?.requestContext?.http?.method?.toUpperCase()`, `event?.rawPath`, and `event?.queryStringParameters || {}` (API Gateway HTTP API payload format 2.0).
- Returns HTTP 400 `INVALID_REQUEST` if HTTP method is missing.
- Normalizes trailing slashes (`rawPath.replace(/\/+$/, "") || "/"`) so `/health/` resolves to `/health`.
- Compiles routes with exact and `:param` path segment matching (`decodeURIComponent` wrapped in `try/catch`, returning HTTP 400 `INVALID_PATH_PARAM` for malformed percent encoding).
- Registers only `GET /health` in Phase 1, returning HTTP 200:
  ```json
  {
    "status": "healthy",
    "message": "Blanket Run backend is running!",
    "timestamp": "<ISO string>"
  }
  ```
  Preserves both `status` and `message` from the original starter handler.
- Unmatched routes (and unmatched methods such as `POST /health`) return HTTP 404 JSON `{ error: { code: "NOT_FOUND", message: "Route not found: <METHOD> <PATH>" } }`.
- Unhandled exceptions are logged via `console.error` and return HTTP 500 `INTERNAL_ERROR` without exposing stack traces.
- Route handler signature prepared for Phases 2–4:
  ```js
  async ({ event, context, params, query }) => response
  ```

### Decisions worth flagging for review
1. **`ALLOWED_ITEMS` / `ALLOWED_URGENCY` strict casing:** Exact uppercase codes are enforced rather than auto-uppercasing inputs.
2. **Limits:** `MAX_QUANTITY = 10000`, `MAX_NAME_LENGTH = 100`, `MAX_ID_LENGTH = 128` were chosen as sensible defaults.
3. **`package.json` `"type": "commonjs"`:** Left unchanged because all backend files use `.mjs` (which Node.js 22+ and Lambda always execute as ES modules regardless of `"type"`). Can be changed to `"type": "module"` if the team prefers, though `.mjs` makes module format explicit.
4. **Unmatched HTTP method status code:** Returning HTTP 404 (not 405) for e.g. `POST /health` to stay strictly within the status codes listed in Part 5 (`200, 201, 400, 404, 409, 500`).
5. **No `backend/routes/` directory yet:** Not created in Phase 1 since no Needs, Stock, or Claims endpoints are implemented yet.
6. **Removed Lambda CORS header:** The starter `index.mjs` returned `Access-Control-Allow-Origin: *`. It was removed per Part 6. **Important:** When this new `index.mjs` is eventually deployed in Phase 6, API Gateway CORS must be configured before browser testing.

---

## 6. Tests Performed

1. Inspected repository structure, backend files, frontend manifest, AWS SDK versions, and Node/npm versions:
   ```powershell
   Get-ChildItem -Recurse -Force -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\(node_modules|\.git)(\\|$)' } | Select-Object FullName, Mode, Length | Format-Table -AutoSize
   node -v; npm -v; if (Test-Path .git) { git status -s } else { Write-Output "No .git in root" }; if (Test-Path backend\node_modules\@aws-sdk) { Get-ChildItem backend\node_modules\@aws-sdk | Select-Object Name } else { Write-Output "No backend/node_modules/@aws-sdk" }
   node -e "const c=require('./backend/node_modules/@aws-sdk/client-dynamodb/package.json'); const l=require('./backend/node_modules/@aws-sdk/lib-dynamodb/package.json'); console.log('client-dynamodb:', c.version, 'lib-dynamodb:', l.version);"
   ```
2. Syntax checks and unit/router verification script (`C:\Users\aricv\.gemini\antigravity\brain\3e5403b8-10e9-4095-a6b5-7b7a72ab408a\scratch\phase1_check.mjs`):
   ```powershell
   node --check backend/db.mjs; node --check backend/utils/response.mjs; node --check backend/utils/validation.mjs; node --check backend/index.mjs; node C:\Users\aricv\.gemini\antigravity\brain\3e5403b8-10e9-4095-a6b5-7b7a72ab408a\scratch\phase1_check.mjs
   ```
3. Git status check:
   ```powershell
   git status -s
   ```

---

## 7. Test Results

- `node -v`: `v24.12.0`
- `npm -v`: `11.6.2`
- SDK versions: `client-dynamodb: 3.1194.0 lib-dynamodb: 3.1194.0`
- `node --check` on all 4 backend `.mjs` files: exited with code `0` (no syntax errors).
- Phase 1 verification script (`phase1_check.mjs`): exited with code `0`:
  ```text
  PASS: db.mjs exports region, frozen table names, and DocumentClient
  PASS: response.mjs formats 200/201/error JSON without CORS headers
  PASS: validation.mjs constants match specification
  PASS: parseJsonBody handles plain JSON, base64 JSON, and invalid inputs
  PASS: validateNonEmptyString trims and rejects invalid strings
  PASS: validateItem and validateUrgency enforce exact enum codes
  PASS: validateQuantity enforces positive integer bounds
  PASS: validateId trims and rejects empty or whitespace-containing ids
  PASS: GET /health returns 200 healthy JSON without CORS headers
  PASS: GET /health/ trailing slash and lowercase method work
  PASS: Unknown routes and unimplemented routes return JSON 404
  PASS: Missing HTTP method returns JSON 400

  ALL CHECKS PASSED (12 tests)
  ```
- `git status -s`:
  ```text
   M backend/index.mjs
   M backend/package.json
  ?? backend/db.mjs
  ?? backend/utils/
  ```
  (Note: `docs/reports/PHASE_1_REPORT.md` was written after this `git status -s` check.)

**Overall:** 12/12 local checks passed.

---

## 8. AWS Changes

None. No AWS resources were created, modified, or deployed in Phase 1.

---

## 9. Remaining Issues

- **Needs, Stock, and Claims endpoints** are intentionally not implemented yet (scheduled for Phases 2, 3, and 4).
- **Local vs. Lambda Node.js version:** Local machine runs Node.js `v24.12.0` while AWS Lambda `BlanketRun-API` runs Node.js `22.x`. All code uses standard ES features compatible with Node.js 22.x, but runtime behavior has not yet been tested on Lambda itself.
- **No live DynamoDB connectivity test yet:** `docClient` initialization was tested locally, but no DynamoDB read/write calls were executed in Phase 1.
- **No unit tests yet for `:param` route matching** (including malformed percent-encoding returning 400 `INVALID_PATH_PARAM`) because no parameterized routes are registered in Phase 1. These will be tested in Phase 2 when `PATCH /needs/{id}` is added.
- **No `parseJsonBody` test for invalid base64** and no `handler` test verifying the 500 `INTERNAL_ERROR` catch branch (will remain easy to cover when routes are added).
- **Existing starter CORS header removed locally:** Do not deploy this handler until API Gateway CORS is configured (Phase 6), or browser calls will fail CORS checks.

---

## 10. Integration Requirements

For **Person B** (when authoring `backend/routes/claims.mjs`):

1. Do **not** create a separate DynamoDB client; import `{ docClient, TABLES }` from `../db.mjs`.
2. Reuse response helpers (`ok`, `created`, `badRequest`, `notFound`, `conflict`, `errorResponse`) from `../utils/response.mjs`. Do **not** add `Access-Control-*` headers.
3. Reuse validation helpers and constants (`ALLOWED_ITEMS`, `CLAIM_STATUSES`, `parseJsonBody`, `validateNonEmptyString`, `validateQuantity`, `validateId`) from `../utils/validation.mjs`.
4. Design route handlers to accept the router context object:
   ```js
   export async function someHandler({ event, context, params, query }) { ... }
   ```
   - `params.id` will hold the URL-decoded `{id}` segment for `PATCH /claims/{id}`.
   - `query.volunteerName` will hold the optional query string for `GET /claims?volunteerName=Alex`.
5. Do **not** independently edit `backend/index.mjs`; Person A will integrate `claims.mjs` routes in Phase 4.

---

## 11. Specification Compliance

- Uses exact existing DynamoDB table names (`BlanketRun-Needs`, `BlanketRun-Stock`, `BlanketRun-Claims`) in `ap-south-1`.
- Uses existing `@aws-sdk/client-dynamodb` and `@aws-sdk/lib-dynamodb` dependencies without adding new packages.
- Uses HTTP API payload format 2.0 fields (`event.requestContext.http.method`, `event.rawPath`).
- Explicit `GET /health` route and JSON 404 for unknown paths.
- Consistent `{ error: { code, message } }` error format.
- No CORS headers returned from Lambda.
- Exact allowed item codes, urgency levels, and claim statuses.
- Strictly scoped to Phase 1: no Needs/Stock/Claims routes implemented, no `frontend/` modifications, no AWS deployment.
- **Minor deviations:** None. (Design choices for strict enum casing, `MAX_QUANTITY = 10000`, `"type": "commonjs"` kept in `package.json`, and returning 404 instead of 405 for unsupported methods on existing paths are documented in Section 5 for review.)

---

## 12. Next Phase Recommendation

After review and approval of Phase 1, proceed to **Phase 2 — Needs Backend** (Person A):

- Create `backend/routes/needs.mjs` implementing `GET /needs`, `POST /needs`, and `PATCH /needs/{id}`.
- Enforce exact schema (`allocatedQuantity = 0`, `remainingQuantity = quantity`, `deliveredQuantity = 0`), derived status helper, conditional updates preventing reduction below `allocatedQuantity`, and validation for quantity/urgency updates.
- Register Needs routes in `backend/index.mjs` and test all endpoints including parameterized `:id` matching and malformed percent-encoding.

**STOP: Do not begin Phase 2 until this report has been reviewed and explicitly approved.**
