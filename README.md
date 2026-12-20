# Blanket Run

**Serverless winter-relief coordination that connects shelters, collection points, and volunteers — with atomic inventory reservation, deterministic matching, and verified delivery tracking.**

![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22.x-339933?logo=node.js&logoColor=white)
![AWS Lambda](https://img.shields.io/badge/AWS-Lambda%20%2B%20API%20Gateway-FF9900?logo=amazonwebservices&logoColor=white)
![DynamoDB](https://img.shields.io/badge/Amazon-DynamoDB-4053D6?logo=amazondynamodb&logoColor=white)
![Cognito](https://img.shields.io/badge/Amazon-Cognito-DD344C?logo=amazonwebservices&logoColor=white)

**Live Application:** [https://blanket-run-z33xul.amplify.app](https://blanket-run-z33xul.amplify.app)  
**AWS Region:** `ap-south-1` (Mumbai)

> [!NOTE]
> Blanket Run is a hackathon project built for transparent, reliable winter-relief coordination. It is **not** presented as production-grade or fully security-audited. See [Testing & Verification Status](docs/TESTING.md) and [Known Limitations](#known-limitations) below.

---

## The Problem

During winter relief drives, shelters frequently face urgent shortages of essentials (blankets, jackets, gloves, thermals, sleeping bags, socks) while nearby collection points hold available supplies. When coordination relies on spreadsheets, phone calls, or group chats:

- Multiple volunteers accidentally claim the same inventory (**double-allocation**).
- Promised supplies are confused with actually **delivered** supplies.
- Shelter requests remain outdated after partial deliveries or cancellations.
- Sensitive facility addresses can be over-exposed to unauthenticated visitors.

## Our Solution

Blanket Run is a role-aware web platform on AWS where **shelters**, **collection points**, and **volunteers** share one consistent source of truth:

- **Atomic Reservations:** Claim creation, cancellation, pickup, and delivery use **DynamoDB transactions** (`TransactWriteCommand`) and conditional expressions so available stock can never go negative and delivered quantities can never exceed allocated quantities.
- **Deterministic Matching & Prioritisation:** Transparent, rule-based algorithms match needs with compatible stock and rank delivery opportunities with explainable score breakdowns (no machine learning or generative AI).
- **Role-Based Access & Privacy:** Amazon Cognito Managed Login (OAuth 2.0 Authorization Code Grant with PKCE `S256`) and API Gateway JWT authorization protect endpoints, ownership, and exact facility coordinates.
- **Operational Visibility:** Atomic activity logs, per-user in-app notifications, opt-in Amazon SNS email alerts, and role-scoped impact analytics keep everyone aligned.

---

## How It Works

```text
Shelter posts need (e.g., 40 BLANKETS, HIGH urgency)
        │
Collection point adds stock (e.g., 30 BLANKETS)
        │
Volunteer browses deterministic match & delivery recommendations
        │
Volunteer claims 10 BLANKETS  ──► Atomic 4-item DynamoDB transaction:
                                  stock 30→20, need allocated 0→10,
                                  claim CREATED (CLAIMED), activity Put
        │
   ┌────┴──────────────────────────────┐
   │ (optional while CLAIMED)          │ (normal lifecycle)
Cancel Claim                      Mark Picked Up (PICKED_UP)
(atomically restores stock        Mark Delivered (DELIVERED)
 & need allocation)               (atomically increments delivered: 0→10)
```

### Role Workflows

| Role | What They Do |
|---|---|
| **Shelter (`SHELTER`)** | Create winter-relief needs with optional location details, edit quantities/urgency (preserving allocated amounts), close needs when no longer accepting claims, and monitor reserved vs. delivered progress. |
| **Collection Point (`COLLECTION`)** | Add inventory by standardized item category with optional location details, adjust stock safely without erasing reserved units, and track low-stock warnings. |
| **Volunteer (`VOLUNTEER`)** | Search/filter/sort open needs, review deterministic match & delivery recommendations, claim supplies, cancel unpicked claims if plans change, mark pickups and deliveries, and manage notification preferences. |
| **Admin (`ADMIN`)** | Global visibility across activity history, analytics, and management of legacy unowned records created before authentication was enabled. |

Self-registration via Cognito assigns the `VOLUNTEER` group automatically through a Post-Confirmation Lambda trigger. Elevated roles (`SHELTER`, `COLLECTION`, `ADMIN`) are assigned administratively.

---

## Key Features

### Core MVP
- Shelter need creation and derived status (`OPEN`, `PARTIALLY_RESERVED`, `FULLY_RESERVED`, `FULFILLED`, `CLOSED`).
- Collection-point inventory tracking with non-negative, reservation-preserving stock updates.
- Volunteer need search, filtering, sorting, and compatible stock selection.
- Atomic claim creation, pickup (`CLAIMED` → `PICKED_UP`), and delivery (`PICKED_UP` → `DELIVERED`).

### Advanced Features
- **Atomic Claim Cancellation:** Safely reverses `CLAIMED` reservations across stock, need, claim, and activity in one transaction.
- **Need Editing & Closure:** Concurrency-safe quantity/urgency edits and idempotent closure (`isClosed: true`) enforced at the DynamoDB transaction level; existing claims remain actionable.
- **Inventory Management & Low-Stock Intelligence:** Safe stock adjustments plus `OUT_OF_STOCK`, `LOW_STOCK`, and `SUFFICIENT` shortage insights.
- **Activity History:** Atomic audit trail across 9 event types with cursor-based pagination and `eventType` filtering.
- **Location Support:** Optional locality, city, postal code, and paired latitude/longitude coordinates with role-aware redaction.
- **In-App Notifications:** Per-user notification feed, unread count (exact or bounded-cap indicator), and per-user broadcast read receipts (`READ#`).
- **Deterministic Need-Stock Matching:** Ranks compatible stock across single or multiple collection points using a virtual stock pool to prevent double-allocation in suggestions.
- **Deterministic Delivery Recommendations:** Scores open deliveries by urgency, unmet demand, stock coverage, need age, and equivalent-scope straight-line proximity (Haversine) without fabricating missing distances.
- **Cognito Auth & RBAC:** Authorization Code + PKCE `S256`, single-flight token refresh, fail-closed `AUTH_MODE`, API Gateway JWT authorizer, ownership guards, and pre-redacted anti-oracle recommendations.
- **Amazon SNS Email Alerts:** Feature-flagged, consent-based double opt-in email notifications for public urgent-need and shortage alerts using Cognito UserInfo email verification and SNS `FilterPolicy`.
- **Impact Analytics:** Role-scoped summary of delivered vs. reserved units, Need Fulfillment Rate, claim cancellation rate, turnaround durations, and delivery trends — never inventing "people helped" estimates.

> **Important:** The matching and delivery recommendation engines are **100% deterministic, rule-based algorithms**. They do **not** use machine learning or generative AI.

---

## Architecture

![Blanket Run AWS Architecture](docs/assets/architecture.svg)

For sequence diagrams covering authentication, atomic claims, cancellation, pickup/delivery, and notification generation, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### AWS Services Used

| Service | Responsibility |
|---|---|
| **AWS Amplify Hosting** | Builds and hosts the React/Vite single-page frontend. |
| **Amazon Cognito** | Managed Login Hosted UI, OAuth 2.0 + PKCE `S256`, user groups, and Post-Confirmation `VOLUNTEER` assignment. |
| **Amazon API Gateway (HTTP API v2.0)** | Routes HTTPS requests, applies the JWT authorizer on `ANY /{proxy+}`, keeps `GET /health` & `OPTIONS /{proxy+}` public, and manages CORS. |
| **AWS Lambda (Node.js 22.x)** | Runs the REST API (`BlanketRun-API`) and Cognito Post-Confirmation trigger (`BlanketRun-PostConfirmation`). |
| **Amazon DynamoDB** | On-demand storage across six tables (`Needs`, `Stock`, `Claims`, `Activity`, `Notifications`, `NotificationPreferences`) with atomic transactions. |
| **Amazon SNS** | Publishes opt-in public email alerts (`BlanketRun-Alerts`) with per-subscription `FilterPolicy`. |

### Technology Stack

- **Frontend:** React 19, Vite 8, JavaScript (ES modules), CSS, Fetch API, ESLint 10.
- **Backend:** Node.js 22.x (AWS Lambda runtime), ES modules (`.mjs`), AWS SDK v3 (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-sns`).
- **Testing:** Node.js built-in test runner (`node --test`) with mocked AWS SDK clients and `fetch`.

---

## Repository Structure

```text
blanket-run/
├── backend/
│   ├── index.mjs                      # Lambda handler & 21-route HTTP router
│   ├── db.mjs                         # DynamoDB DocumentClient & table names
│   ├── package.json
│   ├── routes/                        # Route handlers (needs, stock, claims, activity, etc.)
│   │   ├── activity.mjs
│   │   ├── analytics.mjs
│   │   ├── claims.mjs
│   │   ├── insights.mjs
│   │   ├── needs.mjs
│   │   ├── notificationPreferences.mjs
│   │   ├── notifications.mjs
│   │   ├── recommendations.mjs
│   │   └── stock.mjs
│   ├── utils/                         # Shared auth, privacy, transactions, engines, SNS
│   │   ├── activity.mjs
│   │   ├── auth.mjs
│   │   ├── deliveryRecommendations.mjs
│   │   ├── impactAnalytics.mjs
│   │   ├── inventoryIntelligence.mjs
│   │   ├── location.mjs
│   │   ├── matchingEngine.mjs
│   │   ├── notifications.mjs
│   │   ├── privacy.mjs
│   │   ├── response.mjs
│   │   ├── sns.mjs
│   │   └── validation.mjs
│   └── tests/                         # 12 mocked test suites + test-env.mjs
├── frontend/
│   ├── .env.example                   # Frontend environment variable template
│   ├── package.json
│   ├── src/
│   │   ├── App.jsx / App.css / index.css / main.jsx
│   │   ├── pages/                     # Shelter, Collection, Volunteer, ActivityHistory
│   │   ├── services/                  # api.js, auth.js
│   │   └── components/                # Auth, needs, stock, claims, location,
│   │                                  # notifications, recommendations, analytics
│   └── tests/                         # api.test.mjs, auth.test.mjs
├── docs/
│   ├── assets/architecture.svg        # System architecture diagram
│   ├── ARCHITECTURE.md                # Diagrams & component architecture
│   ├── API.md                         # Complete REST API reference (21 routes)
│   ├── DATABASE.md                    # 6 DynamoDB tables & transactional invariants
│   ├── DEPLOYMENT.md                  # AWS setup, packaging, env vars & rollback
│   ├── SECURITY.md                    # Auth, RBAC, privacy & known security notes
│   ├── TESTING.md                     # Mocked, confirmed live & pending E2E status
│   ├── HACKATHON_SUBMISSION.md        # Hackathon project overview & write-up
│   ├── DEMO_SCRIPT.md                 # Under-3-minute demo script
│   └── reports/                       # Phase 1–19 reports
└── README.md
```

---

## Local Development

### Prerequisites
- Node.js **22.x** (matches AWS Lambda runtime; local checks have also been run on Node.js 24.x).
- `npm` 10+.

### 1. Install Dependencies
```bash
npm --prefix backend ci
npm --prefix frontend ci
```

### 2. Configure Frontend Environment
Copy `frontend/.env.example` to `frontend/.env.local` and adjust as needed:

```env
VITE_API_BASE_URL=https://pj4phbsn33.execute-api.ap-south-1.amazonaws.com
VITE_AUTH_MODE=DISABLED
VITE_COGNITO_DOMAIN=
VITE_COGNITO_CLIENT_ID=
VITE_COGNITO_REDIRECT_URI=http://localhost:5173
VITE_COGNITO_LOGOUT_URI=http://localhost:5173
```

To test against Cognito Managed Login locally, set `VITE_AUTH_MODE=REQUIRED` and populate your Cognito domain and public SPA client ID (without a client secret).

### 3. Run the Frontend Dev Server
```bash
npm --prefix frontend run dev
```

The backend runs as an AWS Lambda ES module handler (`backend/index.mjs`) and is verified locally through mocked unit/integration tests rather than a separate Express server.

### Backend Environment Variables (Lambda)
When deploying the Lambda function (`BlanketRun-API`), configure the following environment variables (never set `AWS_REGION` manually — Lambda provides it automatically):

| Variable | Example / Placeholder | Purpose |
|---|---|---|
| `AUTH_MODE` | `REQUIRED` (or `DISABLED` for local dev) | Fail-closed auth mode switch. |
| `COGNITO_ISSUER` | `https://cognito-idp.ap-south-1.amazonaws.com/<USER_POOL_ID>` | Expected JWT issuer. |
| `COGNITO_APP_CLIENT_ID` | `<APP_CLIENT_ID>` | Expected access token `client_id`. |
| `COGNITO_DOMAIN` | `https://<COGNITO_DOMAIN_PREFIX>.auth.ap-south-1.amazoncognito.com` | Used for Cognito UserInfo email verification. |
| `NEEDS_TABLE` / `STOCK_TABLE` / `CLAIMS_TABLE` | `BlanketRun-Needs` etc. | Core tables (defaults match standard names). |
| `ACTIVITY_TABLE` | `BlanketRun-Activity` | Atomic activity event table. |
| `NOTIFICATIONS_ENABLED` / `NOTIFICATIONS_TABLE` | `true` / `BlanketRun-Notifications` | In-app notifications toggle and table. |
| `SNS_ENABLED` / `SNS_TOPIC_ARN` | `true` / `arn:aws:sns:ap-south-1:<ACCOUNT_ID>:BlanketRun-Alerts` | Optional public email alerts. |
| `NOTIFICATION_PREFERENCES_TABLE` | `BlanketRun-NotificationPreferences` | Per-user SNS preference storage. |

Full step-by-step AWS configuration and IAM policies are documented in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## Testing & Verification

Run the automated mocked verification suites:

```bash
# Backend test suite (mocked DynamoDB, SNS, Cognito claims)
npm --prefix backend test

# Frontend API & OAuth session tests (mocked fetch & crypto)
node --test frontend/tests/api.test.mjs frontend/tests/auth.test.mjs

# Frontend ESLint
npm --prefix frontend run lint

# Frontend production build
npm --prefix frontend run build
```

Latest verified local baseline (see [docs/TESTING.md](docs/TESTING.md)):
- **Backend:** `129/129` passed across 30 suites.
- **Frontend:** `11/11` passed across 2 suites.
- **ESLint:** `0` errors, `0` warnings.
- **Build:** clean Vite production build.

**Live AWS status:** Manual live end-to-end verification has been completed successfully by both **Aric** and **Aditya** across the deployed application, covering authentication (Cognito Managed Login, self-registration, automatic `VOLUNTEER` assignment), shelter management, inventory management, volunteer workflows, deterministic recommendations, impact analytics, in-app notifications, and SNS email notifications. See [docs/TESTING.md](docs/TESTING.md) for the breakdown between automated mocked suites and live verification.

---

## Documentation

| Document | Description |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System overview and 6 Mermaid diagrams (auth, claims, lifecycle, notifications). |
| [docs/API.md](docs/API.md) | Complete REST API reference for all 21 routes. |
| [docs/DATABASE.md](docs/DATABASE.md) | All 6 DynamoDB tables, keys, invariants, and worked claim example. |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | AWS provisioning, Lambda packaging, env vars, smoke tests, and safe rollback. |
| [docs/SECURITY.md](docs/SECURITY.md) | Cognito PKCE, fail-closed RBAC, ownership guards, privacy redaction, and SNS consent. |
| [docs/TESTING.md](docs/TESTING.md) | Automated mocked tests and completed live verification by Aric and Aditya. |
| [docs/HACKATHON_SUBMISSION.md](docs/HACKATHON_SUBMISSION.md) | Problem, solution, technical challenges, and hackathon write-up. |
| [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) | Under-3-minute demo script centered on one full delivery. |
| [docs/reports/PHASE_18_19_REPORT.md](docs/reports/PHASE_18_19_REPORT.md) | Final branch integration and pre-deployment verification report. |

---

## Security & Privacy Overview

- **No trusted client identity:** In `AUTH_MODE=REQUIRED`, backend authorization reads only API Gateway's verified JWT authorizer context (`token_use=access`, `iss`, `client_id`, `exp`, `sub`, `cognito:groups`). Client-supplied names or IDs are never treated as ownership proof.
- **Location privacy:** Street addresses and exact coordinates are withheld from unauthorized roles; recommendation engines pre-redact coordinates so repeated distance queries cannot infer protected locations.
- **Notification & SNS isolation:** Authenticated notifications derive recipients server-side; broadcast read receipts are isolated per user. Shared SNS topics publish only public, non-sensitive alerts after verified email ownership (Cognito UserInfo) and double opt-in confirmation.
- **Safe failure modes:** Unknown `AUTH_MODE` values or missing Cognito config fail closed rather than silently disabling auth.

Read the full details in [docs/SECURITY.md](docs/SECURITY.md).

---

## Known Limitations

- **Ad blockers and `/analytics/impact`:** Some browser ad-blocking extensions block requests containing `/analytics` in the URL path, causing the Impact Analytics view to show a request error even when the API is healthy. Disabling the blocker for the Blanket Run domain resolves the observed issue.
- **Personal claim emails intentionally deferred:** To prevent exposing private claim details through a shared SNS topic, personal claim notifications remain available **in-app only**; SNS email delivery is limited to opt-in public alerts (`URGENT_NEED`, `STOCK_SHORTAGE`).
- **No road-network routing:** Delivery proximity uses straight-line (Haversine) distance only when coordinates are present on equivalent scopes; it does not reflect traffic or road travel time.
- **Single-region & public MVP scope:** Deployed to `ap-south-1` with a global activity/broadcast model suited for hackathon demonstration rather than multi-tenant production isolation.
- **Non-atomic cross-table analytics & best-effort SNS:** Impact analytics scans multiple tables without a point-in-time snapshot; SNS email publishing is non-blocking after commits (no DLQ/retry queue configured).

---

## Future Improvements

- Rename `/analytics/impact` to an ad-blocker-friendly path (e.g., `/impact/summary`).
- Add SQS + DLQ retry queues for asynchronous notification and SNS delivery durability.
- Add GSI-backed queries for larger multi-city datasets and true point-in-time analytics snapshots.
- Integrate optional road-distance routing and verified shelter/collection-point onboarding workflows.
- Add automated end-to-end browser tests (Playwright/Cypress) and CI/CD pipelines.

---

## Contributors

- **Aric** — Backend architecture, DynamoDB transactions, API Gateway/Lambda, Cognito authentication & RBAC, SNS notifications, matching & delivery recommendation engines, impact analytics, and AWS deployment.
- **Aditya** — Frontend dashboard UX, shelter/collection-point/volunteer workflows, search/filtering/sorting, activity history UI, notification panel, and live end-to-end testing.
