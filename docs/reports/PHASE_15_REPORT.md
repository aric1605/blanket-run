# PHASE 15 REPORT — Amazon Cognito Authentication and Authorization

**Owner:** Aric (Person A)  
**Branch:** `aric` (HEAD: `0e08975`)  
**Date:** 2026-12-19  
**Tasks Covered:** **A57.1–A57.16** (local implementation complete; AWS Cognito/API Gateway provisioning deferred pending explicit approval)  
**Status:** Complete (updated with R15.1–R15.5 final security review corrections) — awaiting final approval  
**AWS Changes / Commits / Pushes / Deploys:** None performed

---

## 1. Atomic Task Status (A57.1–A57.16)

| Task | Description | Status | Notes |
|---|---|---|---|
| A57.1 | Design authentication architecture | Complete | Approved in [PHASE_15_ARCHITECTURE.md](file:///c:/Coding/Projects/Aws/blanket-run/docs/reports/PHASE_15_ARCHITECTURE.md) with Mandatory Adjustments 1–8 |
| A57.2 | Configure Amazon Cognito User Pool | Documented (AWS deferred) | Exact settings in Section 7; not created in AWS yet |
| A57.3 | Configure Cognito application client | Documented (AWS deferred) | Public SPA client (no secret), Authorization Code + PKCE S256 |
| A57.4 | Define `VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN` roles | Complete (code + docs) | Allowlisted in `backend/utils/auth.mjs` and `frontend/src/services/auth.js` |
| A57.5 | Implement registration and login | Complete (local) | Hosted UI `/login` and `/signup` via PKCE S256 + state validation |
| A57.6 | Implement logout and session management | Complete (local) | Memory + `sessionStorage`, refresh token flow, expiry buffer, `/logout` redirect |
| A57.7 | Integrate frontend authentication | Complete (local) | `AuthProvider`, `AuthGate`, `AuthStatusBar`, role-aware navigation in `App.jsx` |
| A57.8 | Configure API Gateway JWT authorization | Documented (AWS deferred) | Exact HTTP API v2.0 JWT authorizer & CORS config in Section 7 |
| A57.9 | Implement backend role-based authorization | Complete | `requireAuth(auth, allowedRoles)` across all protected routes (`401` / `403`) |
| A57.10 | Associate records with authenticated identities | Complete | `ownerUserId`, `ownerDisplayName`, `volunteerUserId`, `needOwnerUserId`, `stockOwnerUserId` |
| A57.11 | Enforce resource ownership | Complete | Backend checks + DynamoDB conditional `#ownerUserId` / `#volunteerUserId` guards |
| A57.12 | Protect claim lifecycle operations | Complete | `POST /claims`, `PATCH /claims/:id` (`PICKED_UP`, `DELIVERED`, `CANCELLED`) |
| A57.13 | Protect need and stock modification operations | Complete | `POST/PATCH /needs`, `POST/PATCH /stock` + legacy `ADMIN`-only mutation rules |
| A57.14 | Secure notifications and activity visibility | Complete | Server-derived `USER:<sub>`, per-user broadcast read receipts, scoped `GET /activity` |
| A57.15 | Handle existing MVP records and migration | Complete (strategy + enforcement) | Non-destructive legacy-unowned rules; dry-run migration plan in Section 8 |
| A57.16 | Document authentication configuration | Complete | Full setup, env vars, IAM, rollback, costs, and limitations below |

---

## 2. Mandatory Adjustments Compliance

1. **Two explicit `AUTH_MODE` values only (`DISABLED` | `REQUIRED`):**
   - `OPTIONAL` mode was **not** implemented.
   - Empty/unset defaults to `DISABLED` (preserving existing public MVP during development).
   - Any unknown value (including `"OPTIONAL"`) **fails safely** with HTTP `500 INVALID_AUTH_CONFIG` on the backend and blocks app rendering on the frontend (`AuthGate` alert).
   - In `REQUIRED` mode: missing/invalid claims → `401`; insufficient role or non-owner → `403`.
2. **OAuth Security (`frontend/src/services/auth.js`):**
   - Authorization Code Grant + **PKCE S256** (`crypto.subtle.digest('SHA-256', ...)`).
   - Cryptographically random OAuth `state` (`crypto.getRandomValues`) stored in `sessionStorage` and **consumed one-time** on callback (mismatch/replay rejected).
   - Token expiry buffer (`60s`) triggers `grant_type=refresh_token` exchange.
   - Logout clears session/PKCE keys and redirects to Cognito `/logout`.
   - `Authorization: Bearer <accessToken>` injected by `frontend/src/services/api.js`; `401` triggers `onUnauthorized` session expiry handling.
   - Backend validates `token_use === "access"`, optional `COGNITO_ISSUER` / `COGNITO_APP_CLIENT_ID`, `exp`, and non-empty `sub` — rejects `id` tokens (`401 INVALID_TOKEN_TYPE`).
   - Zero passwords, client secrets, or AWS credentials in frontend code; zero logging of raw tokens or `Authorization` headers.
   - *Library note:* Zero external auth package was installed in this offline local phase to avoid unapproved `npm install` changes. Before production launch, the team may optionally swap the transport layer inside `frontend/src/services/auth.js` for `oidc-client-ts` or `aws-amplify` while keeping all `AuthContext`/`AuthGate` interfaces identical.
3. **Notification Isolation (Zero New Tables):**
   - In `REQUIRED` mode, client-supplied `recipientKey` is **ignored** for non-admins; identity is derived strictly from `USER:${claims.sub}`.
   - New authenticated events emit personal notifications directly to `USER:<sub>` using `needOwnerUserId`, `stockOwnerUserId`, `ownerUserId`, and `volunteerUserId`.
   - **Per-user broadcast read state:** When a `VOLUNTEER` marks a `ROLE:ALL_VOLUNTEERS` broadcast notification as read, the shared row is **never** mutated. Instead, an idempotent receipt `{ recipientKey: "USER:<sub>", sortKey: "READ#<notifId>", recordType: "BROADCAST_READ", notificationId, readAt }` is written to that volunteer's own partition. Volunteer A reading a broadcast does **not** affect Volunteer B's `isRead` / `unreadCount`.
   - Legacy demo notifications (`ROLE:SHELTER:<slug>`, `ROLE:COLLECTION:<slug>`, `ROLE:VOLUNTEER:<slug>`) are **never** exposed to unrelated authenticated users.
4. **Ownership Enforcement:**
   - Client-supplied `ownerUserId`, `ownerDisplayName`, `volunteerUserId`, `needOwnerUserId`, and `stockOwnerUserId` are **rejected with `400 INVALID_FIELD`** on `POST` and `PATCH`.
   - `POST /claims` derives `needOwnerUserId` and `stockOwnerUserId` from trusted DynamoDB reads and `volunteerUserId` from verified `claims.sub`.
   - DynamoDB `ConditionExpression` guards enforce `#ownerUserId = :actorUserId` (needs/stock) and `#volunteerUserId = :actorUserId` (claims) for non-admins, preserving all existing transactional inventory/allocation/activity guarantees.
5. **Legacy Records:**
   - Preserved untouched (no deletes, no fabricated ownership).
   - Open legacy needs/stock remain readable (with coarse location) and claimable by authenticated volunteers.
   - Modifying/closing legacy unowned needs, stock, or claims is restricted exclusively to `ADMIN` (`403` for non-admins).
6. **Consistent Privacy & Redaction:**
   - `redactLocation()` exposes `{ city }` only to non-owners without a linked active claim; strips `address`, `postalCode`, `latitude`, and `longitude`.
   - Applied consistently across `GET /needs`, `GET /stock`, `GET /recommendations/matches`, and `GET /recommendations/deliveries`.
   - `GET /recommendations/deliveries` additionally rounds `distanceKm` to whole km and sets `pickupLegKm: null`, `deliveryLegKm: null` when either endpoint is redacted (prevents coordinate trilateration).
   - `GET /activity` restricts full feed to `ADMIN`; non-admins receive only events scoped to their owned/claimed entities (`ownerUserId`, `needOwnerUserId`, `stockOwnerUserId`, `volunteerUserId`) and strips `reportedActorName` for other actors.
   - Ownership IDs (`ownerUserId`, `needOwnerUserId`, `stockOwnerUserId`, `volunteerUserId`) are stripped from non-admin API responses and public activity payloads.
7. **Frontend Scope Discipline:**
   - Dedicated modules/components: `services/auth.js`, `components/auth/useAuth.js`, `AuthContext.jsx`, `AuthGate.jsx`, `AuthGate.css`, `AuthStatusBar.jsx`.
   - Minimal edits to `api.js`, `App.jsx`, `.env.example`.
   - **Did NOT** mount `MatchRecommendations` or `DeliveryRecommendations` in `Volunteer.jsx`.
   - **Did NOT** implement Aditya's pending frontend assignments.
8. **No AWS Changes:** Zero AWS resources created or modified. `OPTIONS` CORS fix in `backend/index.mjs` preserved with `Authorization` added to `Access-Control-Allow-Headers`.

---

## 3. API Authorization Matrix (`AUTH_MODE=REQUIRED`)

| Endpoint | Roles Allowed | Ownership / Privacy Rule |
|---|---|---|
| `GET /health` | Public | Health check only |
| `OPTIONS /*` | Public | CORS preflight (`Content-Type, Authorization`) |
| `GET /needs` | Authenticated (any role) | Exact `location` for `ADMIN`, owner, or volunteer with active claim; coarse `city` otherwise; strips `ownerUserId` for non-admins |
| `POST /needs` | `SHELTER`, `ADMIN` | Rejects client ownership fields; stamps `ownerUserId = sub` |
| `PATCH /needs/:id` | `SHELTER`, `ADMIN` | Conditional `#ownerUserId = :sub`; legacy unowned → `ADMIN` only |
| `GET /stock` | Authenticated (any role) | Same location privacy rule as `GET /needs` |
| `POST /stock` | `COLLECTION`, `ADMIN` | Rejects client ownership fields; stamps `ownerUserId = sub` |
| `PATCH /stock/:id` | `COLLECTION`, `ADMIN` | Conditional `#ownerUserId = :sub`; legacy unowned → `ADMIN` only |
| `GET /claims` | Authenticated (any role) | Non-admin ignores `?volunteerName=`; filters union of `volunteerUserId`/`needOwnerUserId`/`stockOwnerUserId` matching user roles |
| `POST /claims` | `VOLUNTEER`, `ADMIN` | Rejects client ownership fields; stamps `volunteerUserId = sub`, denormalizes `needOwnerUserId`/`stockOwnerUserId` from DB |
| `PATCH /claims/:id` | `VOLUNTEER`, `ADMIN` | Conditional `#volunteerUserId = :sub`; legacy unowned → `ADMIN` only |
| `GET /insights/shortages` | Authenticated (any role) | Aggregated item counts only (no PII or locations) |
| `GET /activity` | Authenticated (any role) | `ADMIN`: full feed; non-admin: only own-entity events, other actors' names stripped, legacy events hidden |
| `GET /notifications` | Authenticated (any role) | Non-admin ignores `?recipientKey=`; personal `USER:<sub>` + per-user broadcast read overlay (for `VOLUNTEER`/`ADMIN`); legacy demo keys blocked |
| `PATCH /notifications/:id` | Authenticated (any role) | Personal update or per-user `READ#<id>` broadcast receipt; cross-user IDs return `404` |
| `GET /recommendations/matches` | `VOLUNTEER`, `SHELTER`, `ADMIN` | Location redaction applied to need & match entries |
| `GET /recommendations/deliveries` | `VOLUNTEER`, `ADMIN` | Location redaction + rounded `distanceKm` + null legs when unowned |

---

## 4. Files Created and Modified

### Created
- `backend/utils/auth.mjs`
- `backend/utils/privacy.mjs`
- `backend/tests/auth.test.mjs`
- `frontend/src/services/auth.js`
- `frontend/src/components/auth/useAuth.js`
- `frontend/src/components/auth/AuthContext.jsx`
- `frontend/src/components/auth/AuthGate.jsx`
- `frontend/src/components/auth/AuthGate.css`
- `frontend/src/components/auth/AuthStatusBar.jsx`
- `frontend/tests/auth.test.mjs`
- `docs/reports/PHASE_15_ARCHITECTURE.md`
- `docs/reports/PHASE_15_REPORT.md` (this report)

### Modified
- `backend/index.mjs` (added `Authorization` to `OPTIONS` CORS header + `resolveAuthContext(event)`)
- `backend/utils/activity.mjs` (optional internal ownership attributes + `viewer`-scoped `formatPublicActivityEvent`)
- `backend/utils/notifications.mjs` (`USER:<sub>` recipients for authenticated events + `buildBroadcastReadReceipt` + `isBroadcast`)
- `backend/routes/needs.mjs`, `stock.mjs`, `claims.mjs`, `activity.mjs`, `insights.mjs`, `notifications.mjs`, `recommendations.mjs`
- `frontend/src/services/api.js` (`setAuthTokenProvider`, `setUnauthorizedHandler`, Bearer header, `401` callback)
- `frontend/src/App.jsx` (`AuthProvider`, `AuthGate`, `AuthStatusBar`, role-aware navigation)
- `frontend/.env.example` (documented `VITE_AUTH_*` placeholders)
- `frontend/tests/api.test.mjs` (added Bearer + `401` handler test)

*(Unchanged: `Volunteer.jsx`, `Shelter.jsx`, `Collection.jsx`, `App.css`, `backend-deploy/`, `backend-deployment.zip`.)*

---

## 5. Actual Verification Commands and Results

*(All verification executed locally with mocked DynamoDB / Cognito JWT claims — **NO live Cognito or AWS calls claimed**.)*

| Command | Exit | Result |
|---|---|---|
| `npm --prefix backend test` | `0` | **116/116 passed** across **26 suites** (`1363.0587ms`) — includes 9 new tests in `auth.test.mjs` covering `AUTH_MODE`, `OPTIONS` CORS `Authorization`, JWT validation (`401`), RBAC (`403`), ownership conditions, legacy records, location redaction, scoped activity, and per-user broadcast notification isolation |
| `node --test frontend/tests/api.test.mjs frontend/tests/auth.test.mjs` | `0` | **9/9 passed** across **2 suites** (`220.6032ms`) — includes PKCE S256, state validation/replay rejection, token refresh, logout URL, Bearer header injection, and `401` expiry handler |
| `npm --prefix frontend run lint` | `0` | **0 errors, 0 warnings** (`eslint .`) |
| `npm --prefix frontend run build` | `0` | **Built cleanly in `276ms`** (`dist/assets/index-DG-KFFNN.css 14.34 kB`, `dist/assets/index-HYL5a1mO.js 272.03 kB`) |

---

## 6. Known Limitations & Remaining Details

1. **No live AWS/Cognito verification yet:** All JWT verification relies on mocked `event.requestContext.authorizer.jwt.claims` matching API Gateway HTTP API v2.0 format.
2. **Scoped `GET /notifications` pagination in `REQUIRED` mode:** Currently merges up to `100` personal + `100` broadcast items per request (`nextCursor: null`). Sufficient for MVP; add unified cross-partition cursor pagination if users exceed 100 notifications.
3. **Custom OAuth transport:** Uses a minimal zero-dependency Web Crypto PKCE client (`frontend/src/services/auth.js`). Optionally replace internals with `oidc-client-ts` or `aws-amplify` before high-security production use.
4. **Refresh token storage:** Stored in `sessionStorage` so refresh works across page reloads within a browser tab. HttpOnly cookie BFF pattern would provide stronger XSS resistance if ever needed beyond SPA hosting.
5. **Untrusted display names:** `shelterName`, `collectionPoint`, `volunteerName`, and `displayName` remain display labels only (never auth proof) and must be rendered as escaped plain text.
6. **Table scans on `GET /needs`, `/stock`, `/claims`, `/recommendations/*`:** Acceptable at hackathon scale; revisit GSIs (`ownerUserId`, `volunteerUserId`) if record volume grows.

---

## 7. AWS Provisioning Blueprint (NOT Executed — Requires Explicit Approval)

### 7.1 Cognito User Pool (`BlanketRun-Users`, `ap-south-1`)
- Sign-in: Email (verified). Self-registration: Enabled.
- Password policy: min 8 chars, uppercase, lowercase, number, symbol.
- MFA: Optional (OFF for hackathon demo speed).
- **Groups:** `VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN`.
- **Post-Confirmation Lambda Trigger (recommended):** Adds newly confirmed user to **`VOLUNTEER`** group only (`cognito-idp:AdminAddUserToGroup`). Never assigns `SHELTER`, `COLLECTION`, or `ADMIN` from client attributes.

### 7.2 Public SPA App Client (`BlanketRun-WebClient`)
- Client secret: **NONE** (public SPA).
- OAuth 2.0 grant: **Authorization Code Grant** only (disable Implicit grant).
- PKCE: **S256** (enforced by frontend).
- Scopes: `openid`, `email`, `profile`.
- Callback URLs: `http://localhost:5173`, `https://blanket-run-z33xul.amplify.app`.
- Sign-out URLs: `http://localhost:5173`, `https://blanket-run-z33xul.amplify.app`.
- Token validity: Access/ID = 60 min; Refresh = 7 days.

### 7.3 API Gateway HTTP API (`pj4phbsn33`)
- Create JWT Authorizer:
  - Issuer URL: `https://cognito-idp.ap-south-1.amazonaws.com/<USER_POOL_ID>`
  - Audience: `<APP_CLIENT_ID>`
  - Identity source: `$request.header.Authorization`
- Route authorizer attachment:
  - **Public (no authorizer):** `GET /health`, `OPTIONS /{proxy+}`
  - **Protected (JWT authorizer):** all other routes (`/needs`, `/stock`, `/claims`, `/insights/shortages`, `/activity`, `/notifications`, `/recommendations/*`)
- CORS `AllowHeaders`: `Content-Type`, **`Authorization`**. `AllowOrigins`: `http://localhost:5173`, `https://blanket-run-z33xul.amplify.app`.

### 7.4 Environment Variables
- **Lambda `BlanketRun-API`:**
  - `AUTH_MODE=DISABLED` (during initial deploy) → flip to `REQUIRED` on cutover.
  - `COGNITO_ISSUER=https://cognito-idp.ap-south-1.amazonaws.com/<USER_POOL_ID>`
  - `COGNITO_APP_CLIENT_ID=<APP_CLIENT_ID>`
  - *(Plus existing `NEEDS_TABLE`, `STOCK_TABLE`, `CLAIMS_TABLE`, `ACTIVITY_TABLE`, `NOTIFICATIONS_TABLE`, `NOTIFICATIONS_ENABLED`, `LOW_STOCK_THRESHOLD`.)*
- **Amplify / `frontend/.env`:**
  - `VITE_API_BASE_URL=https://pj4phbsn33.execute-api.ap-south-1.amazonaws.com`
  - `VITE_AUTH_MODE=DISABLED` → flip to `REQUIRED` on cutover.
  - `VITE_COGNITO_DOMAIN=https://<prefix>.auth.ap-south-1.amazoncognito.com`
  - `VITE_COGNITO_CLIENT_ID=<APP_CLIENT_ID>`
  - `VITE_COGNITO_REDIRECT_URI=https://blanket-run-z33xul.amplify.app`
  - `VITE_COGNITO_LOGOUT_URI=https://blanket-run-z33xul.amplify.app`

### 7.5 IAM Permissions
- **Post-Confirmation Trigger Role:** `cognito-idp:AdminAddUserToGroup` scoped to `BlanketRun-Users` pool ARN (+ standard CloudWatch Logs).
- **`BlanketRun-API` Lambda Role:** No extra Cognito IAM permissions needed (API Gateway verifies JWTs before invoking Lambda). DynamoDB permissions remain as documented in `PHASE_11_14_REPORT.md` (`BlanketRun-Activity`, `BlanketRun-Notifications`).

### 7.6 Deployment & Rollback Order
1. Provision `BlanketRun-Activity` and `BlanketRun-Notifications` + IAM (prerequisite from Phases 10 & 12).
2. Deploy updated `BlanketRun-API` Lambda with `AUTH_MODE=DISABLED` (zero break to live MVP).
3. Smoke-test public MVP endpoints + `OPTIONS` preflight (verifying `Authorization` header allowed).
4. Create Cognito User Pool, App Client, Groups, Post-Confirmation trigger, and initial `ADMIN` user.
5. Configure API Gateway JWT Authorizer on protected routes (keeping `GET /health` & `OPTIONS` public).
6. Set `AUTH_MODE=REQUIRED` + `COGNITO_*` env vars on Lambda, and `VITE_AUTH_MODE=REQUIRED` + `VITE_COGNITO_*` on Amplify; redeploy frontend.
7. Verify login/signup/refresh/logout, `401`/`403`, ownership, redaction, and notification isolation live.
- **Rollback (post-cutover):** Once authenticated users have created private records (`ownerUserId`/`volunteerUserId`), **do NOT disable authorization (`AUTH_MODE=DISABLED`) or detach the JWT authorizer**, as that would expose private user data. Instead:
  1. Roll back to the **previous verified `AUTH_MODE=REQUIRED` Lambda version/alias**, OR
  2. Temporarily return `503 MAINTENANCE` on protected routes (keeping `GET /health` and `OPTIONS` live) until the defect is fixed.
  *(Flipping back to `AUTH_MODE=DISABLED` is permitted only **before** any authenticated private records exist in production.)*

### 7.7 Estimated Cost
- Amazon Cognito Essentials/Lite: **free up to 10,000 MAUs** (~**\$0/month** at hackathon scale).
- Post-Confirmation trigger: negligible Lambda invocations (~**\$0/month**).

---

## 8. Dry-Run-First Legacy Migration Strategy

- **No production data modified.**
- Records created before Phase 15 remain valid as legacy unowned records (`ownerUserId` / `volunteerUserId` absent).
- Optional future backfill script (run **only after approval**):
  1. **Dry-run mode (default):** Scan target table, print `{ id, currentOwner: null, proposedOwnerSub }`, make zero writes.
  2. **Explicit apply mode (`--apply`):** Read an approved JSON mapping file (`{ "need-xxx": "<cognito-sub>", ... }`) and execute conditional `UpdateItem` with `ConditionExpression: "attribute_not_exists(#ownerUserId)"` so already-owned records are never overwritten.
  3. **Audit log:** Emit a record summary of modified vs skipped IDs.

---

## 9. Integration Dependencies & Final Git State

- **Pending after branch merge with Aditya:**
  - Mount `MatchRecommendations` and `DeliveryRecommendations` in `Volunteer.jsx` (mandatory from R11–14.4).
  - Apply Phase 7 `isClosed !== true` filter in `Volunteer.jsx`.
  - Wire Aditya's notification UI to omit `recipientKey` when `VITE_AUTH_MODE=REQUIRED` (backend derives identity automatically).
  - Ensure location discovery UI renders coarse `{ city }` gracefully when `address`/coordinates are redacted.
- **Branch:** `aric` (HEAD `0e08975`).
- **Staged/committed/pushed/deployed:** None. `backend-deploy/` and `backend-deployment.zip` remain untouched.

---

**STOP: Do not commit, push, merge, deploy, create AWS resources, or start Phase 16/17 until ChatGPT reviews and explicitly approves these corrections.**

---

## 10. ChatGPT Review Findings and Corrections

*(Phase 15 conditionally approved; this section documents the final targeted security correction pass for **R15.1–R15.5**.)*

### R15.1 — Fail-Closed Authentication Configuration

- **Original issue:** Unset `AUTH_MODE` defaulted silently to `DISABLED`; `COGNITO_ISSUER` and `COGNITO_APP_CLIENT_ID` were only checked if present; missing `exp` claims bypassed expiry check; malformed `cognito:groups` claims were silently coerced.
- **Exact correction (`backend/utils/auth.mjs`):**
  - `resolveAuthMode()` now **requires explicit** `AUTH_MODE=DISABLED` or `AUTH_MODE=REQUIRED`; unset, empty, or unknown values (including `OPTIONAL`) return `500 INVALID_AUTH_CONFIG`.
  - In `REQUIRED` mode, `COGNITO_ISSUER` (must parse as a valid `https://` URL without whitespace) and `COGNITO_APP_CLIENT_ID` (non-empty) are **mandatory** — missing/invalid values fail closed with `500 INVALID_AUTH_CONFIG`.
  - `claims.exp` is now mandatory and must be a finite integer strictly greater than current Unix seconds (`401 TOKEN_EXPIRED`).
  - `claims.sub` is validated as non-empty string with length `<= 128`.
  - Malformed `cognito:groups` (non-string/non-array/object) returns `401 INVALID_GROUPS_CLAIM` instead of silently coercing.
  - Added [test-env.mjs](file:///c:/Coding/Projects/Aws/blanket-run/backend/tests/test-env.mjs) and updated `backend/package.json` `"test"` script to `node --import ./tests/test-env.mjs --test` so legacy unit tests run explicitly under `AUTH_MODE=DISABLED`, while `backend/tests/auth.test.mjs` directly verifies unset/invalid/`REQUIRED` fail-closed behavior.
  - Deployment instructions updated: **`AUTH_MODE` must always be explicitly set** on Lambda (never left unset).

### R15.2 — Recommendation Location Privacy (Anti-Oracle)

- **Original issue:** Rounding `distanceKm` after computing Haversine distance still allowed indirect coordinate inference via repeated requests with varying volunteer `lat`/`lng`.
- **Exact correction (`backend/routes/recommendations.mjs`):**
  - Added `sanitizeRecordForViewer(record, viewer, allowedEntityIds)`.
  - Both `getMatchRecommendations` and `getDeliveryRecommendations` now **pre-redact** `needs` and `stock` **before** calling `buildMatchRecommendations()` / `buildDeliveryRecommendations()`.
  - Because unauthorized exact coordinates (`latitude`, `longitude`, `address`, `postalCode`) never enter the recommendation engine, repeated queries with arbitrary volunteer `lat`/`lng` produce **identical** `priorityScore`, `scoreBreakdown`, `distanceKm: null`, `pickupLegKm: null`, `deliveryLegKm: null`, `proximitySource: "NEUTRAL_FALLBACK"`, and coarse `{ city }` location.
  - Added an explicit anti-oracle test in `backend/tests/auth.test.mjs` comparing two distant volunteer coordinates against unowned facilities.

### R15.3 — OAuth Session Concurrency

- **Original issue:** Concurrent API requests near expiry could trigger duplicate `refresh_token` exchanges, and a delayed refresh finishing after logout could restore a cleared session.
- **Exact correction (`frontend/src/services/auth.js`, `frontend/src/components/auth/AuthContext.jsx`):**
  - Added `inFlightRefresh` promise deduplication so concurrent `getValidAccessToken()` calls share **one** token refresh request.
  - Added monotonic `sessionEpoch` counter incremented on every `clearSession()` / `logout()` / `401` expiry; any in-flight refresh whose `requestEpoch !== sessionEpoch` discards its response and returns `null` (never restoring a logged-out session).
  - Network/HTTP refresh errors clear the session safely (when `requestEpoch === sessionEpoch`).
  - Added `callbackHandledRef` guard in `AuthContext.jsx` (prevents React `<StrictMode>` double-invoke race), checks `code` / `error` / `state` in URL, consumes OAuth `state` and PKCE verifier one-time, and always strips query parameters via `window.history.replaceState` in `finally`.
  - Added concurrency & failure tests in `frontend/tests/auth.test.mjs`.

### R15.4 — Notification Pagination Transparency & `READ#` Receipt Fix

- **Original issue:** Scoped `GET /notifications` capped personal/broadcast reads at 100 items without explicit truncation flags, and `"READ#..."` receipts sorted **before** ISO `"2026-..."` timestamps under `ScanIndexForward: false` (risking receipts filling the query `Limit` before reaching real personal notifications).
- **Exact correction (`backend/routes/notifications.mjs`):**
  - Personal notification queries now use DynamoDB `KeyConditionExpression: "#recipientKey = :recipientKey AND #sortKey < :skUpper"` with `:skUpper = "READ"`, excluding `READ#...` receipts at the index level so they can never crowd out real notifications or be counted.
  - Added explicit truncation & completeness indicators for Aditya's UI:
    - `isTruncated` / `hasMore`
    - `personalTruncated`, `broadcastTruncated`, `receiptsTruncated`
    - `unreadCountIsExact`
    - `paginationNote` explaining the current 100-item per-partition limit and absence of unified cross-partition cursor pagination.

### R15.5 — Deployment, Route Coverage, Post-Confirmation Trigger & Rollback Security

- **API Gateway `ANY /{proxy+}` bypass prevention:**
  - The existing API Gateway HTTP API (`pj4phbsn33`) uses `ANY /{proxy+}` plus explicit routes. During cutover to `AUTH_MODE=REQUIRED`, **`ANY /{proxy+}` MUST NOT remain unauthenticated**.
  - Attach the JWT Authorizer (`BlanketRun-Cognito-JWT`) directly to `ANY /{proxy+}` (or replace `ANY /{proxy+}` with explicit JWT-protected routes), while keeping **explicit unauthenticated** routes for `GET /health` and `OPTIONS /{proxy+}` (explicit routes take precedence over catch-all routes in HTTP API v2.0).
  - Verify `Authorization` is included in **both** API Gateway CORS `AllowHeaders` (`Content-Type`, `Authorization`) and Lambda `OPTIONS` response headers (already added in `backend/index.mjs` line 110).
- **Safe post-cutover rollback:** Updated Section 7.6 — never switch back to `AUTH_MODE=DISABLED` or detach the JWT authorizer after authenticated private records exist. Roll back to a previous verified `AUTH_MODE=REQUIRED` Lambda version/alias or temporarily return `503 MAINTENANCE` on protected routes.
- **Post-Confirmation Lambda Trigger (minimal, `VOLUNTEER`-only assignment):**
  ```js
  import {
    AdminAddUserToGroupCommand,
    CognitoIdentityProviderClient,
  } from "@aws-sdk/client-cognito-identity-provider";

  const cognito = new CognitoIdentityProviderClient({});

  export const handler = async (event) => {
    // Only auto-assign VOLUNTEER on confirmed sign-up; NEVER trust client role attributes.
    if (event.triggerSource === "PostConfirmation_ConfirmSignUp") {
      await cognito.send(
        new AdminAddUserToGroupCommand({
          UserPoolId: event.userPoolId,
          Username: event.userName,
          GroupName: "VOLUNTEER",
        })
      );
    }
    return event;
  };
  ```
- **Least-privilege IAM policy for Post-Confirmation trigger:**
  ```json
  {
    "Version": "2012-10-17",
    "Statement": [
      {
        "Effect": "Allow",
        "Action": "cognito-idp:AdminAddUserToGroup",
        "Resource": "arn:aws:cognito-idp:ap-south-1:<ACCOUNT_ID>:userpool/<USER_POOL_ID>"
      },
      {
        "Effect": "Allow",
        "Action": ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
        "Resource": "arn:aws:logs:ap-south-1:<ACCOUNT_ID>:log-group:/aws/lambda/BlanketRun-PostConfirmation:*"
      }
    ]
  }
  ```

### Verification Results (Post-Correction, Local Mocked Only)

| Command | Exit | Result |
|---|---|---|
| `npm --prefix backend test` (`node --import ./tests/test-env.mjs --test`) | `0` | **119/119 passed** across **26 suites** (`1696.5235ms`) |
| `node --test frontend/tests/api.test.mjs frontend/tests/auth.test.mjs` | `0` | **11/11 passed** across **2 suites** (`313.7057ms`) |
| `npm --prefix frontend run lint` | `0` | **0 errors, 0 warnings** (`eslint .`) |
| `npm --prefix frontend run build` | `0` | **Built cleanly in `341ms`** (`dist/assets/index-DG-KFFNN.css 14.34 kB`, `dist/assets/index-BAiUk62-.js 272.21 kB`) |

### Remaining Limitations

1. Live Cognito User Pool, JWT Authorizer, and Post-Confirmation trigger remain unprovisioned (local mocked verification only).
2. Unified cross-partition cursor pagination for authenticated `GET /notifications` remains deferred (explicitly signaled via `isTruncated` / `hasMore` / `paginationNote`).
3. Refresh tokens are stored in `sessionStorage` for tab reload continuity (custom zero-dep PKCE client; optionally swap for `oidc-client-ts` / `aws-amplify` later).
4. `MatchRecommendations` and `DeliveryRecommendations` remain standalone awaiting `Volunteer.jsx` integration after branch merge with Aditya.

