# Blanket Run Architecture

This document explains how Blanket Run's frontend, authentication, API, transactional storage, notifications, recommendation engines, and analytics work together on AWS (`ap-south-1`, Mumbai).

![Blanket Run AWS Architecture](./assets/architecture.svg)

---

## 1. Component Overview

| Layer | Technology / Service | Responsibility |
|---|---|---|
| Frontend | React 19 + Vite 8 (JavaScript) | Role-aware workspace for Shelters, Collection Points, Volunteers, and Admins (`frontend/src/`) |
| Hosting | AWS Amplify Hosting | Builds `frontend/` (`npm ci` → `npm run build` → `dist/`) and serves the static SPA from `mvp-integration` |
| Identity | Amazon Cognito User Pool + Managed Login | Email sign-up/sign-in, OAuth 2.0 Authorization Code Grant with PKCE `S256`, groups (`VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN`) |
| Sign-Up Trigger | `BlanketRun-PostConfirmation` Lambda | Automatically adds confirmed new sign-ups to `VOLUNTEER` only (never assigns privileged roles from client input) |
| API Edge | Amazon API Gateway HTTP API (payload v2.0) | CORS preflight, JWT Authorizer validation on `ANY /{proxy+}`, explicit public routes for `GET /health` and `OPTIONS /{proxy+}` |
| Compute | `BlanketRun-API` AWS Lambda (Node.js 22.x ES modules) | 21 REST routes, fail-closed auth/RBAC/ownership, transactional writes, deterministic recommendations, shortage insights, analytics |
| Storage | Amazon DynamoDB (6 on-demand tables) | Persistent records for needs, stock, claims, activity events, in-app notifications, and external notification preferences |
| External Alerts | Amazon SNS (`BlanketRun-Alerts`) | Post-commit public email alerts (`URGENT_NEED`, `STOCK_SHORTAGE`) governed by per-subscription `FilterPolicy` |

---

## 2. Overall AWS Architecture

```mermaid
flowchart LR
  User["Browser (React + Vite)"] --> Amplify["AWS Amplify Hosting"]
  User -->|"OAuth Code + PKCE S256"| Cognito["Amazon Cognito User Pool"]
  Cognito --> Trigger["PostConfirmation Lambda (VOLUNTEER)"]
  User -->|"Bearer Access JWT"| APIGW["API Gateway HTTP API (JWT Authorizer)"]
  APIGW --> Lambda["BlanketRun-API (Node.js 22.x)"]
  Lambda -->|"TransactWrite / Query / Scan"| DDB[("6 DynamoDB Tables")]
  Lambda -->|"Post-commit FilterPolicy alerts"| SNS["Amazon SNS (BlanketRun-Alerts)"]
  SNS -->|"Confirmed email"| Subscribers["Email Subscribers"]
```

---

## 3. Authentication Sequence (PKCE S256)

The frontend (`frontend/src/services/auth.js`) uses a public SPA app client (no client secret) with OAuth 2.0 Authorization Code Grant, PKCE `S256`, and a one-time cryptographically random `state` token stored in `sessionStorage`. Concurrent refreshes share a single in-flight promise (`inFlightRefresh`), and logout increments `sessionEpoch` so delayed refresh responses cannot restore a cleared session.

```mermaid
sequenceDiagram
  participant B as Browser SPA
  participant C as Cognito Managed Login
  participant P as PostConfirmation Lambda
  participant A as API Gateway (JWT Authorizer)
  participant L as BlanketRun-API Lambda

  B->>C: GET /login or /signup (code_challenge S256, state)
  C->>P: On new sign-up confirm (PostConfirmation_ConfirmSignUp)
  P->>C: AdminAddUserToGroup(VOLUNTEER)
  C-->>B: Redirect with ?code=...&state=...
  B->>B: Validate & consume state once; strip URL params
  B->>C: POST /oauth2/token (code, code_verifier)
  C-->>B: Access JWT, ID JWT, Refresh Token
  B->>A: API request (Authorization: Bearer access_jwt)
  A->>A: Verify JWT signature (JWKS), issuer, audience
  A->>L: Invoke with requestContext.authorizer.jwt.claims
  L->>L: Verify token_use=access, iss, client_id, exp, sub, groups
  L-->>B: Authorized JSON response (401/403 on failure)
```

---

## 4. Claim Creation & Atomic Inventory Reservation

`POST /claims` reads the need and stock first for clear validation errors (`404`, `400 ITEM_MISMATCH`, `409`), then executes one atomic `TransactWriteCommand` containing **four** items: decrement stock, allocate need, create claim, and record `CLAIM_CREATED` activity. Transaction conditions are the final authority against concurrent over-reservation or concurrent need closure.

```mermaid
sequenceDiagram
  participant V as Volunteer
  participant L as BlanketRun-API
  participant D as DynamoDB

  V->>L: POST /claims (needId, stockId, quantity)
  L->>D: GetCommand (Need, Stock)
  L->>L: Validate open need, item match, sufficient qty
  L->>D: TransactWriteCommand (4 atomic items)
  Note over D: 1. Update Stock (availableQuantity >= qty AND item = req)<br/>2. Update Need (remainingQuantity >= qty AND isClosed != true)<br/>3. Put Claim (attribute_not_exists(id))<br/>4. Put Activity (CLAIM_CREATED)
  alt All conditions pass
    D-->>L: Commit succeeded
    L->>D: Best-effort Put in-app notifications (USER:sub)
    L-->>V: 201 Created (claim object)
  else Condition fails (race / closed / insufficient)
    D-->>L: TransactionCanceledException
    L-->>V: 409 Conflict (specific error code)
  end
```

---

## 5. Claim Cancellation Flow

Cancellation is allowed **only** from `CLAIMED` (never after pickup or delivery). `PATCH /claims/{id}` with `{ "status": "CANCELLED" }` executes a four-item atomic transaction restoring available stock and unallocating the need without reopening a closed need and without modifying `deliveredQuantity`.

```mermaid
sequenceDiagram
  participant V as Volunteer / Admin
  participant L as BlanketRun-API
  participant D as DynamoDB

  V->>L: PATCH /claims/{id} { status: "CANCELLED" }
  L->>D: GetCommand (Claim)
  L->>L: Verify ownership (or ADMIN) and status === CLAIMED
  L->>D: TransactWriteCommand (4 atomic items)
  Note over D: 1. Claim: CLAIMED -> CANCELLED (+ volunteerUserId guard)<br/>2. Stock: availableQuantity += qty (item match, >= 0)<br/>3. Need: allocated -= qty, remaining += qty (allocated >= qty)<br/>4. Put Activity (CLAIM_CANCELLED)
  D-->>L: Commit succeeded
  L->>D: Best-effort Put in-app notifications
  L-->>V: 200 OK (cancelled claim)
```

---

## 6. Pickup and Delivery Lifecycle

```mermaid
stateDiagram-v2
  [*] --> CLAIMED : POST /claims (atomic reserve + allocate)
  CLAIMED --> PICKED_UP : PATCH /claims/{id} (2-item tx + activity)
  CLAIMED --> CANCELLED : PATCH /claims/{id} (4-item tx restores qty)
  PICKED_UP --> DELIVERED : PATCH /claims/{id} (3-item tx ADD deliveredQuantity)
  DELIVERED --> [*]
  CANCELLED --> [*]
```

Delivery uses a three-item `TransactWriteCommand`:
1. Conditionally transition claim `PICKED_UP → DELIVERED` (preventing double-delivery increments).
2. Increment `deliveredQuantity` on the linked need using DynamoDB `ADD`.
3. Insert `CLAIM_DELIVERED` into `BlanketRun-Activity`.

Inventory (`availableQuantity`) is **not** restored on delivery because those units left the collection point.

---

## 7. Activity & Notification Generation

Every business mutation records an event in `BlanketRun-Activity` **inside the same DynamoDB transaction**. After commit, notifications run as best-effort operations so a notification outage never corrupts or reports a committed mutation as failed.

```mermaid
flowchart TD
  Tx["DynamoDB TransactWriteCommand commits"] --> Act["Activity Event stored atomically in BlanketRun-Activity"]
  Tx --> InApp["In-App Notifications (BlanketRun-Notifications)"]
  InApp --> Personal["Personal USER:sub rows (claim/need lifecycle)"]
  InApp --> Broadcast["ROLE:ALL_VOLUNTEERS broadcast (NEED_CREATED)"]
  Broadcast --> Receipt["Per-user READ#id receipt under USER:sub"]
  Tx --> SNSCheck{"SNS_ENABLED === 'true'?"}
  SNSCheck -->|"No"| Skip["No external call"]
  SNSCheck -->|"Yes & URGENT_NEED / STOCK_SHORTAGE"| SNSPub["Publish to BlanketRun-Alerts (no PII/addresses)"]
  SNSCheck -->|"Yes & CLAIM_*"| Defer["Blocked from shared topic (in-app only)"]
  SNSPub --> Filter["Per-subscription SNS FilterPolicy"]
```

---

## 8. Deterministic Recommendation & Analytics Modules

All matching, prioritisation, shortage, and analytics engines are pure, deterministic JavaScript modules (no machine learning or generative AI):

- **Shortage Intelligence (`backend/utils/inventoryIntelligence.mjs`):** Aggregates available stock and remaining claimable demand per item category (excluding closed and fulfilled needs) using a configurable threshold (`LOW_STOCK_THRESHOLD`, default `10`).
- **Intelligent Matching (`backend/utils/matchingEngine.mjs`):** Uses a virtual stock pool to allocate compatible stock across open needs without double-recommending the same units, preferring single-source full coverage before multi-source partial fulfillment.
- **Delivery Recommendations (`backend/utils/deliveryRecommendations.mjs`):** Scores eligible `(need, stock)` pairs on a normalized `0–100` scale (`urgency: 35`, `unmetDemand: 20`, `coverage: 15`, `age: 10`, `proximity: 20`). Uses great-circle straight-line Haversine distance only when equivalent coordinates are present and pre-redacted for the viewer; otherwise applies a fixed `10/20` neutral proximity fallback without fabricating `0 km`.
- **Impact Analytics (`backend/utils/impactAnalytics.mjs`):** Separates current-state need/inventory metrics from date-filtered historical claims/delivery trends, computes duration averages strictly from valid timestamps, and omits unverified "people helped" estimates.

---

## 9. Deployment Note

- All application routes sit in `backend/index.mjs` (compiled with static `/notifications/preferences` and `/notifications/subscriptions` routes placed ahead of `/notifications/:id`).
- Known limitation: `GET /analytics/impact`, `GET /needs`, `GET /stock`, `GET /claims`, and recommendation endpoints use DynamoDB `ScanCommand` pagination, which is suitable for hackathon scale but should move to GSIs or pre-aggregated rollups at high volume.
