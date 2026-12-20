# PHASE 15 — AUTHENTICATION & AUTHORIZATION ARCHITECTURE PROPOSAL

**Owner:** Aric (Person A)  
**Branch:** `aric` (HEAD: `0e08975`)  
**Date:** 2026-12-19  
**Tasks Covered:** Design & migration blueprint for **A57.1–A57.16** (Amazon Cognito + API Gateway JWT + Backend RBAC)  
**Status:** Architecture proposal awaiting explicit approval — **no AWS resources created, no code changed, no production auth modified**

---

## 1. Objective & Hard Security Requirements

Replace the demonstration-only `localStorage` role selector with **Amazon Cognito** authentication and **backend-enforced role-based authorization** while preserving the live public MVP during development.

Non-negotiable rules:
1. Never trust frontend role selection as authorization.
2. Never allow users to grant themselves privileged roles (`SHELTER`, `COLLECTION`, `ADMIN`).
3. Never trust client-submitted `volunteerName`, `shelterName`, `collectionPoint`, or `recipientKey` as proof of identity.
4. Validate authentication and authorization in the backend (defense-in-depth alongside API Gateway JWT authorization).
5. Never log passwords, tokens, authorization headers, or raw JWT payloads.
6. Preserve the working public MVP behind an explicit `AUTH_MODE` rollout switch until approved cutover.
7. Obtain explicit approval before creating AWS Cognito resources, changing API Gateway authorizers, or migrating existing data.

---

## 2. Current Baseline (`0e08975`)

- **Backend deps:** `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb` (no JWT/Cognito deps installed yet).
- **Frontend deps:** `react`, `react-dom` (no Auth/Amplify deps installed yet).
- **API Gateway:** `BlanketRun-HTTP-API` (`pj4phbsn33`, `ap-south-1`, payload format `2.0`).
- **Existing routes (16):**
  - `GET /health`
  - `GET /needs`, `POST /needs`, `PATCH /needs/:id`
  - `GET /stock`, `POST /stock`, `PATCH /stock/:id`
  - `GET /claims`, `POST /claims`, `PATCH /claims/:id`
  - `GET /insights/shortages`
  - `GET /activity`
  - `GET /notifications`, `PATCH /notifications/:id`
  - `GET /recommendations/matches`, `GET /recommendations/deliveries`
- **CORS note:** `backend/index.mjs` lines 101–113 currently allow `Access-Control-Allow-Headers: Content-Type`. Phase 15 will add `Authorization` to both API Gateway CORS and the Lambda `OPTIONS` handler (preserving the existing origin allowlist).

---

## 3. Authentication Architecture (A57.1)

```mermaid
flowchart LR
  User["Browser (React + Vite)"] -->|"PKCE Auth Code Flow"| Cognito["Amazon Cognito User Pool (ap-south-1)"]
  Cognito -->|"ID & Access JWTs"| User
  User -->|"Authorization: Bearer JWT"| APIGW["API Gateway HTTP API (JWT Authorizer)"]
  APIGW -->|"event.requestContext.authorizer.jwt.claims"| Lambda["BlanketRun-API (Lambda)"]
  Lambda -->|"RBAC + Ownership Check"| DDB["DynamoDB Tables"]
```

### Key Design Decisions

1. **Auth Flow (Recommended): Cognito Managed Login / Hosted UI + Authorization Code Grant with PKCE**
   - Uses standard Web Crypto PKCE + `fetch` token exchange — zero heavy AWS Amplify frontend bundle needed.
   - Public SPA App Client (no client secret).
   - Tokens stored in memory (with optional sessionStorage fallback for refresh across tab reloads; never logged).
   - *Alternative:* `amazon-cognito-identity-js` for embedded custom login forms (adds a dependency and custom password-reset/MFA UI maintenance).

2. **Backend Identity Extraction (`backend/utils/auth.mjs`)**
   - Reads **only** `event.requestContext.authorizer?.jwt?.claims` populated by API Gateway's verified JWT Authorizer (never decodes untrusted `Authorization` headers in `REQUIRED` mode).
   - Extracts:
     - `userId`: `claims.sub`
     - `email`: `claims.email` (never returned publicly)
     - `displayName`: `claims.name || claims.preferred_username || claims.email` (untrusted display label only)
     - `roles`: parsed strictly from `claims["cognito:groups"]`
   - Supports safe phased rollout via **`AUTH_MODE`** env var:
     - `DISABLED` *(default during development)*: current public MVP behavior unchanged.
     - `OPTIONAL`: extracts verified identity when present and stamps `ownerUserId` / `volunteerUserId` on new records; allows unauthenticated legacy testing.
     - `REQUIRED`: rejects missing/invalid JWT claims with HTTP `401 UNAUTHORIZED` and enforces strict RBAC + ownership checks (`403 FORBIDDEN`).

3. **Zero Token Leakage**
   - Error messages and `console.error` logs must never dump `event.headers`, `Authorization`, `claims.email`, or raw JWT strings.
   - `frontend/src/services/api.js` injects `Authorization: Bearer <token>` only when a session token is present and clears session state on `401`.

---

## 4. Cognito User Pool & App Client Blueprint (A57.2, A57.3, A57.16)

*(Deferred — NOT created yet. Requires explicit approval.)*

| Setting | Proposed Value |
|---|---|
| Region | `ap-south-1` |
| User Pool Name | `BlanketRun-Users` |
| Sign-in identifier | Email (verified) |
| Self-registration | Enabled (assigns `VOLUNTEER` only via trigger — never privileged roles) |
| Password policy | Min 8 chars, upper, lower, number, symbol |
| MFA | Optional (OFF by default for hackathon demo speed) |
| App Client | `BlanketRun-WebClient` (Public client, **no client secret**) |
| OAuth Flow | Authorization Code Grant + PKCE (`S256`) |
| OAuth Scopes | `openid`, `email`, `profile` |
| Callback URLs | `http://localhost:5173`, `https://blanket-run-z33xul.amplify.app` |
| Logout URLs | `http://localhost:5173`, `https://blanket-run-z33xul.amplify.app` |
| Token lifetimes | ID/Access: 60 min; Refresh: 7 days |

### Environment Variables (future)
- **Backend (`BlanketRun-API`):** `AUTH_MODE` (`DISABLED` | `OPTIONAL` | `REQUIRED`), `COGNITO_USER_POOL_ID`, `COGNITO_APP_CLIENT_ID`, `COGNITO_ISSUER`.
- **Frontend (`frontend/.env` / Amplify):** `VITE_AUTH_MODE`, `VITE_COGNITO_DOMAIN`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_REDIRECT_URI`, `VITE_COGNITO_LOGOUT_URI`.

### Estimated AWS Cost
- Cognito Lite/Essentials tier: **free up to 10,000 MAUs** — effectively **\$0/month** for hackathon scale.

---

## 5. Role Model & Safe Role Assignment (A57.4)

Cognito User Pool Groups (source of truth for authorization):

| Group | Purpose |
|---|---|
| `VOLUNTEER` | Browse eligible needs/stock, view recommendations, create/pick up/deliver/cancel own claims |
| `SHELTER` | Create/edit/close own shelter needs; view claims & delivery progress for own needs |
| `COLLECTION` | Add/edit own collection-point stock; view pickup claims for own stock |
| `ADMIN` | Pre-provisioned out-of-band only; manage legacy MVP records and role assignments |

### Self-Registration Safety
- Clients **cannot** choose their own Cognito group.
- **Recommended Option A (Most Secure):** A Cognito **Post-Confirmation** Lambda trigger automatically adds newly confirmed users to the `VOLUNTEER` group only. `SHELTER`, `COLLECTION`, and `ADMIN` memberships are assigned exclusively by an administrator via Cognito console/CLI.
- **Alternative Option B (Pre-Approved Organization List):** Same Post-Confirmation trigger checks a server-side allowlist table/map for verified org emails before granting `SHELTER` or `COLLECTION`. Never trust a client-supplied role attribute.

---

## 6. Endpoint Authorization & Visibility Matrix (A57.8–A57.14)

Applies when `AUTH_MODE=REQUIRED`:

| Route | Allowed Roles | Ownership / Scoping & Privacy Rules |
|---|---|---|
| `GET /health` | Public (no JWT route auth) | Returns health status only |
| `GET /needs` | `VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN` | Redact exact `location.address` / exact coords for non-owners unless user has an active claim for that need (expose coarse `city` for discovery) |
| `POST /needs` | `SHELTER`, `ADMIN` | Server sets `ownerUserId = sub`; `shelterName` treated as display label |
| `PATCH /needs/:id` | `SHELTER`, `ADMIN` | `SHELTER` may update/close **only** records where `ownerUserId === sub` (`403` otherwise) |
| `GET /stock` | `VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN` | Same coarse-vs-exact location visibility rule as `/needs` |
| `POST /stock` | `COLLECTION`, `ADMIN` | Server sets `ownerUserId = sub` |
| `PATCH /stock/:id` | `COLLECTION`, `ADMIN` | `COLLECTION` may update **only** records where `ownerUserId === sub` |
| `GET /claims` | `VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN` | Ignore untrusted `?volunteerName=` for isolation: `VOLUNTEER` sees `volunteerUserId === sub`; `SHELTER` sees `needOwnerUserId === sub`; `COLLECTION` sees `stockOwnerUserId === sub`; `ADMIN` sees all |
| `POST /claims` | `VOLUNTEER`, `ADMIN` | Server sets `volunteerUserId = sub`, `needOwnerUserId = need.ownerUserId`, `stockOwnerUserId = stock.ownerUserId` |
| `PATCH /claims/:id` | `VOLUNTEER`, `ADMIN` | `VOLUNTEER` may `PICKED_UP` / `DELIVERED` / `CANCELLED` **only** own claims (`volunteerUserId === sub`) |
| `GET /insights/shortages` | Authenticated (any role) | Aggregated item counts only (no PII or addresses) |
| `GET /activity` | `ADMIN` (full feed) / Scoped users (own entities) | Replace unauthenticated `GLOBAL` feed exposure: non-admin users receive only events matching their owned entities or redacted item-level summaries without actor names |
| `GET /notifications` | Authenticated (any role) | **Ignore** untrusted `?recipientKey=`. Derive `recipientKey` server-side from `USER:<sub>` (plus `ROLE:ALL_VOLUNTEERS` for `VOLUNTEER` role) |
| `PATCH /notifications/:id` | Authenticated (any role) | Derive `recipientKey` server-side from `USER:<sub>`; block cross-user mark-as-read (`403`/`404`) |
| `GET /recommendations/matches` | `VOLUNTEER`, `SHELTER`, `ADMIN` | Advisory only; apply location redaction for non-owners |
| `GET /recommendations/deliveries` | `VOLUNTEER`, `ADMIN` | Advisory only; apply location redaction until claim is created |

---

## 7. Data Ownership Schema Extensions (A57.10, A57.11)

Additive fields on new writes (no breaking changes to existing attributes):
- **`BlanketRun-Needs`:** `ownerUserId` (String, Cognito `sub`), `ownerDisplayName` (String, label only).
- **`BlanketRun-Stock`:** `ownerUserId` (String, Cognito `sub`), `ownerDisplayName` (String, label only).
- **`BlanketRun-Claims`:** `volunteerUserId` (String, Cognito `sub`), `needOwnerUserId` (String | null), `stockOwnerUserId` (String | null) — denormalized at claim creation so ownership checks never require extra cross-table lookups.
- **`BlanketRun-Notifications`:** migrate `recipientKey` generation from slugged demo names (`ROLE:SHELTER:<slug>`) to verified `USER:<sub>` using `need.ownerUserId`, `stock.ownerUserId`, and `claim.volunteerUserId` (keeping `ROLE:ALL_VOLUNTEERS` broadcast for `NEED_CREATED`).

---

## 8. Legacy MVP Record Migration Strategy (A57.15)

Existing live records in DynamoDB were created before authentication and lack `ownerUserId` / `volunteerUserId`.

**Safe, non-destructive strategy:**
1. **Do NOT bulk-delete or invent fake user IDs.**
2. **In application code:** Treat records without `ownerUserId` / `volunteerUserId` as `legacyUnowned`:
   - Readable by authenticated users (with coarse location visibility).
   - Open legacy needs remain claimable by authenticated `VOLUNTEER` users (the newly created claim receives `volunteerUserId = sub`, `needOwnerUserId = null`, `stockOwnerUserId = null`).
   - Editing/closing legacy needs/stock or mutating legacy claims requires `ADMIN` group membership (never open to arbitrary users!).
3. **Optional one-off backfill script (requires approval before running):**
   - Only after real `SHELTER` / `COLLECTION` accounts exist, an admin can run a dry-run-first script mapping specific legacy record IDs → verified Cognito `sub` values via conditional `UpdateItem` (`attribute_not_exists(ownerUserId)`).
4. **Notification migration:** Old demo notifications keyed by `ROLE:SHELTER:<slug>` remain inert/read-only for `ADMIN` archival; new notifications use `USER:<sub>`.

---

## 9. Implementation Plan (After Approval)

1. **Step 1 (Local code, `AUTH_MODE=DISABLED` default — zero AWS changes):**
   - `backend/utils/auth.mjs` (JWT claims extraction, RBAC/ownership helpers, location redaction, safe error helpers `401`/`403`).
   - Wire auth checks into `index.mjs` (incl. `Authorization` CORS header), `needs.mjs`, `stock.mjs`, `claims.mjs`, `activity.mjs`, `notifications.mjs`, `recommendations.mjs`.
   - `frontend/src/services/auth.js` (PKCE Hosted UI helper) + `frontend/src/components/auth/` (login/logout/session status bar) + `api.js` Bearer token header injection.
   - Unit tests for `DISABLED`, `OPTIONAL`, and `REQUIRED` modes (unauthorized `401`, forbidden `403`, cross-user isolation, legacy record rules, zero token logging).
2. **Step 2 (AWS setup — requires separate explicit approval):**
   - Create Cognito User Pool, App Client, Groups, and optional Post-Confirmation trigger.
   - Attach API Gateway JWT Authorizer to protected routes (keeping `GET /health` and `OPTIONS` public).
   - Update API Gateway CORS `AllowHeaders` to include `Authorization`.
3. **Step 3 (Cutover):**
   - Roll out `AUTH_MODE=OPTIONAL` → verify → switch to `AUTH_MODE=REQUIRED`.

---

## 10. Open Decisions Needed Before Starting Implementation

1. **Cognito UI approach:** Confirm **Hosted UI / Managed Login with PKCE** (recommended, zero heavy frontend deps) vs. `amazon-cognito-identity-js` embedded forms.
2. **Self-registration role assignment:** Confirm **Post-Confirmation assigns `VOLUNTEER` only; admin assigns `SHELTER` / `COLLECTION`** (recommended).
3. **Location privacy level:** Confirm redacting street-level `location.address` & exact coordinates for non-owners until a claim is created (exposing `city` only for discovery).
4. **Activity feed visibility:** Confirm restricting full `GET /activity` to `ADMIN` and scoping non-admin views to their own entities' events.
5. **Local implementation timing:** Confirm starting **Step 1 (local code behind `AUTH_MODE=DISABLED`)** before provisioning any AWS Cognito resources.

---

**STOP: Awaiting approval on this architecture and the 5 open decisions above before writing Phase 15 code or creating any AWS Cognito resources.**
