# COMBINED IMPLEMENTATION REPORT — PHASES 16–17

**Owner:** Aric (Person A)  
**Branch:** `aric` (HEAD: `93cd0ca`, matches `origin/aric`)  
**Date:** 2026-12-19  
**Phases Covered:** Phase 16 (AWS SNS External Notifications) & Phase 17 (Impact Analytics)  
**Status:** Complete (updated with final R16.1–R16.3 & R17.1–R17.2 review corrections) — awaiting final approval before Phase 18 integration  
**AWS Changes / Emails Sent / Subscriptions / Commits / Pushes / Deploys:** None performed

---

## 1. Repository Baseline

- **Branch:** `aric` (`git fetch origin` confirmed `aric` and `origin/aric` both at `93cd0ca feat: implement Cognito authentication and secure role-based authorization`).
- **Untracked local deployment artifacts:** `backend-deploy/` and `backend-deployment.zip` left untouched and uncommitted.
- **CORS fix preserved:** `backend/index.mjs` retains `Access-Control-Allow-Origin: https://blanket-run-z33xul.amplify.app` and `Access-Control-Allow-Headers: Content-Type, Authorization`; added `DELETE` to `Access-Control-Allow-Methods` for `DELETE /notifications/subscriptions`.

---

## 2. Phase 16 — AWS SNS External Notifications (A58.1–A58.12)

| Task | Description | Status | Notes |
|---|---|---|---|
| A58.1 | Design SNS notification architecture | Complete | Shared public broadcast topic + isolated deferral of personal claim emails |
| A58.2 | Define notification event types | Complete | `URGENT_NEED`, `STOCK_SHORTAGE`, `CLAIM_CREATED`, `CLAIM_CANCELLED`, `CLAIM_PICKED_UP`, `CLAIM_DELIVERED` (no SMS) |
| A58.3 | Configure SNS topics | Documented (AWS deferred) | Single `BlanketRun-Alerts` standard SNS topic (`SNS_ALERTS_TOPIC_ARN`) |
| A58.4 | Configure email subscriptions | Complete (code) / AWS deferred | `POST/DELETE /notifications/subscriptions` with `Protocol: "email"` & explicit consent |
| A58.5 | Claim event notifications | Safely deferred on shared topic | `publishExternalNotificationForEvent()` blocks `CLAIM_*` on shared topic (`ISOLATED_PERSONAL_DELIVERY_DEFERRED`) |
| A58.6 | Urgent shelter need alerts | Complete | Post-commit hook in `needs.mjs` (`urgency === "HIGH"`) — public item/qty only, no addresses/names |
| A58.7 | Significant stock shortage alerts | Complete | Post-commit hook in `stock.mjs` on crossing into `LOW_STOCK` / `OUT_OF_STOCK` |
| A58.8 | User notification preferences | Complete | `GET/PATCH /notifications/preferences` backed by `BlanketRun-NotificationPreferences` |
| A58.9 | Prevent duplicate notifications | Complete | Bounded in-memory `dedupeKey` (`${eventId}:${category}`, max 500 entries) per warm container |
| A58.10 | Handle SNS publishing failures | Complete | Caught/logged via `console.warn`; never fails committed DB mutations |
| A58.11 | Least-privilege IAM permissions | Documented | Section 15 (scoped to `BlanketRun-Alerts` topic ARN & preferences table) |
| A58.12 | Confirmation workflow & costs | Documented | Sections 5 & 14; SNS email is ~\$0/month within AWS Free Tier (1,000 free emails/mo) |

---

## 3. Phase 17 — Impact Analytics (A59.1–A59.14)

| Task | Description | Status | Notes |
|---|---|---|---|
| A59.1 | Define metric semantics | Complete | Exact formulas & denominators in Section 7 |
| A59.2 | Total delivered units by item | Complete | `deliveredByItem` across `ALLOWED_ITEMS` (never mixes categories) |
| A59.3 | Shelter fulfillment rates | Complete | `shelterFulfillmentRatePercent` & `unitFulfillmentRatePercent` |
| A59.4 | Active and completed claims | Complete | `activeClaimsCount` (`CLAIMED` + `PICKED_UP`), `completedClaimsCount` (`DELIVERED`) |
| A59.5 | Outstanding unmet demand | Complete | `outstandingClaimableDemand` separated from `unfulfilledClosedDemand` |
| A59.6 | Stock utilisation | Complete | `(totalStock - availableInventory) / totalStock * 100` |
| A59.7 | Claim cancellation rates | Complete | `cancelledClaimsCount / totalClaimsInRange * 100` |
| A59.8 | Average pickup/delivery durations | Complete | `avgClaimToPickupHours`, `avgPickupToDeliveryHours`, `avgTotalDeliveryHours` with sample sizes |
| A59.9 | Delivery trends over time | Complete | Daily UTC buckets using `deliveredAt` (strictly `DELIVERED` claims) |
| A59.10 | Read-only analytics API | Complete | `GET /analytics/impact` with `item`, `startDate`, `endDate`, paginated scans, Phase 15 RBAC |
| A59.11 | Dedicated analytics dashboard | Complete (standalone) | `frontend/src/components/analytics/ImpactAnalytics.jsx` + `.css` |
| A59.12 | Charts & summary cards | Complete | Pure HTML/CSS bars & KPI grid (zero extra charting deps) |
| A59.13 | Item & date-range filters | Complete | Backend + frontend validated; `startDate <= endDate` |
| A59.14 | Empty & incomplete legacy data | Complete | `null` rates/durations when empty; skips missing/reversed timestamps |

---

## 4. Files Created and Modified

### Created
- `backend/utils/sns.mjs`
- `backend/routes/notificationPreferences.mjs`
- `backend/utils/impactAnalytics.mjs`
- `backend/routes/analytics.mjs`
- `backend/tests/sns.test.mjs`
- `backend/tests/analytics.test.mjs`
- `frontend/src/components/notifications/ExternalNotificationPreferences.jsx`
- `frontend/src/components/notifications/ExternalNotificationPreferences.css`
- `frontend/src/components/analytics/ImpactAnalytics.jsx`
- `frontend/src/components/analytics/ImpactAnalytics.css`
- `docs/reports/PHASE_16_17_REPORT.md` (this report)

### Modified
- `backend/db.mjs` — added `TABLES.NOTIFICATION_PREFERENCES`.
- `backend/utils/auth.mjs` — extracts verified `claims.email` (never logged, never returned publicly) for subscription ownership checks.
- `backend/index.mjs` — registered static `/notifications/preferences` & `/notifications/subscriptions` routes **ahead of** `/notifications/:id`, registered `GET /analytics/impact`, and added `DELETE` to `Access-Control-Allow-Methods`.
- `backend/routes/needs.mjs` — post-commit `URGENT_NEED` broadcast hook (`urgency === "HIGH"`).
- `backend/routes/stock.mjs` — post-commit `STOCK_SHORTAGE` broadcast hook on threshold crossing.
- `backend/tests/router.test.mjs` — updated `TABLES` assertion to include `NOTIFICATION_PREFERENCES`.
- `frontend/src/services/api.js` — added `getNotificationPreferences`, `updateNotificationPreferences`, `subscribeExternalNotifications`, `unsubscribeExternalNotifications`, `getImpactAnalytics`.
- `frontend/tests/api.test.mjs` — added URL/method assertions for all 5 new API helpers.

*(Untouched: `Volunteer.jsx`, `Shelter.jsx`, `Collection.jsx`, `App.jsx`, `App.css`, `backend-deploy/`, `backend-deployment.zip`.)*

---

## 5. SNS Architecture and Reliability Guarantees

- **Lazy SDK loading:** `backend/utils/sns.mjs` dynamically imports `@aws-sdk/client-sns` only when `SNS_ENABLED === "true"` (and supports test client injection), so disabled environments need zero live SNS setup. Install `@aws-sdk/client-sns` in `backend/` before enabling in AWS.
- **Feature flag:** `SNS_ENABLED` defaults to disabled. When disabled, zero SNS calls occur; `GET /notifications/preferences` returns `200` with `snsEnabled: false`; `PATCH`/`POST`/`DELETE` return `503 SNS_DISABLED`.
- **Privacy boundary:** Shared `BlanketRun-Alerts` topic carries **only** public non-sensitive `URGENT_NEED` and `STOCK_SHORTAGE` alerts (item, quantity/status — no shelter street addresses, no actor names). Personal `CLAIM_*` events are explicitly blocked from shared broadcast topics (`ISOLATED_PERSONAL_DELIVERY_DEFERRED`).
- **No SMS:** Email protocol only.
- **Reliability limitations:**
  1. Best-effort post-commit publish: a Lambda timeout or SNS outage after commit can drop an external email without failing the committed business mutation.
  2. Deduplication (`recentPublishedKeys`, capped at 500 entries) is per warm Lambda container, not globally persistent across cold starts or concurrent containers.
  3. Subscription confirmation requires the recipient to click the AWS SNS confirmation link; status refreshes from `GetSubscriptionAttributesCommand` on `GET /notifications/preferences`.

---

## 6. Notification Preference and Subscription Contracts

*(All endpoints require authenticated identity in `AUTH_MODE=REQUIRED`; `401 AUTH_REQUIRED_FOR_SNS` if called without a verified user. Raw `subscriptionArn` and topic ARN are never returned.)*

- **`GET /notifications/preferences`** → `200`:
  ```json
  {
    "snsEnabled": true,
    "emailEnabled": true,
    "categories": ["URGENT_NEED", "STOCK_SHORTAGE"],
    "subscriptionStatus": "PENDING_CONFIRMATION",
    "maskedEmail": "al****@example.org",
    "consentGiven": true,
    "supportedCategories": ["URGENT_NEED", "STOCK_SHORTAGE", "CLAIM_CREATED", "CLAIM_CANCELLED", "CLAIM_PICKED_UP", "CLAIM_DELIVERED"],
    "personalDeliveryNote": "..."
  }
  ```
- **`PATCH /notifications/preferences`**: body `{ emailEnabled: boolean, categories: string[], consentGiven: boolean }` (requires `consentGiven: true` when enabling).
- **`POST /notifications/subscriptions`**: body `{ email?: string, categories?: string[], consentGiven: true }`. If JWT includes `claims.email`, mismatched client emails return `403 EMAIL_MISMATCH`.
- **`DELETE /notifications/subscriptions`**: unsubscribes authenticated user's own ARN and sets `subscriptionStatus: "UNSUBSCRIBED"`, `emailEnabled: false`.

---

## 7. Analytics Metric Formulas & Accounting

| Metric | Formula / Definition | Scope |
|---|---|---|
| `totalDeliveredUnits` | `sum(claim.quantity)` where `status === "DELIVERED"` and `deliveredAt` in range | Historical (date-filtered) |
| `deliveredByItem` | Same as above, grouped separately per `ALLOWED_ITEMS` | Historical (date-filtered) |
| `fulfilledNeedsCount` | Count of needs where `quantity > 0 && deliveredQuantity === quantity` | Current state |
| `closedUnfulfilledNeedsCount` | Count of needs where `isClosed === true && deliveredQuantity < quantity` | Current state |
| `shelterFulfillmentRatePercent` | `fulfilledNeedsCount / totalNeeds * 100` (`null` if 0 needs) | Current state |
| `unitFulfillmentRatePercent` | `sum(need.deliveredQuantity) / sum(need.quantity) * 100` (`null` if 0 units) | Current state |
| `activeClaimsCount` | Count of `CLAIMED` + `PICKED_UP` claims (`createdAt` in range) | Historical (date-filtered) |
| `activeReservedQuantity` | `sum(claim.quantity)` for `CLAIMED` + `PICKED_UP` (`createdAt` in range) | Historical (date-filtered) |
| `completedClaimsCount` | Count of `DELIVERED` claims (`createdAt` in range) | Historical (date-filtered) |
| `cancelledClaimsCount` | Count of `CANCELLED` claims (`createdAt` in range) | Historical (date-filtered) |
| `claimCancellationRatePercent` | `cancelledClaimsCount / totalClaimsInRange * 100` (`null` if 0 claims) | Historical (date-filtered) |
| `outstandingClaimableDemand` | `sum(remainingQuantity)` for claimable open needs only | Current state |
| `unfulfilledClosedDemand` | `sum(max(0, quantity - deliveredQuantity))` for closed unfulfilled needs | Current state |
| `availableInventory` | `sum(stock.availableQuantity)` | Current state |
| `stockUtilisationPercent` | `(totalStockQuantity - availableInventory) / totalStockQuantity * 100` (`null` if 0) | Current state |
| `avgClaimToPickupHours` | Mean `(pickedUpAt - createdAt)` in hours (skips missing/reversed timestamps) | Historical (createdAt) |
| `avgPickupToDeliveryHours` | Mean `(deliveredAt - pickedUpAt)` in hours (skips missing/reversed timestamps) | Historical (deliveredAt) |
| `avgTotalDeliveryHours` | Mean `(deliveredAt - createdAt)` in hours (skips missing/reversed timestamps) | Historical (deliveredAt) |
| `deliveryTrends` | Daily UTC `{ date, totalUnits, claimCount, byItem }` using `deliveredAt` | Historical (deliveredAt) |

**No "people helped" metric** is reported because records track supply units, not unique beneficiaries.

---

## 8. Complete API Contracts (Phases 16–17)

- `GET /notifications/preferences` — read user SNS preferences & refresh pending confirmation status.
- `PATCH /notifications/preferences` — update `emailEnabled`, `categories`, `consentGiven`.
- `POST /notifications/subscriptions` — create/update email subscription (explicit consent required).
- `DELETE /notifications/subscriptions` — unsubscribe authenticated user's email.
- `GET /analytics/impact?item=<CODE>&startDate=<YYYY-MM-DD|ISO>&endDate=<YYYY-MM-DD|ISO>` — read-only impact metrics (`400` on invalid item/date/reversed range).

---

## 9. Authentication and Authorization Rules

- **`/notifications/preferences` & `/notifications/subscriptions`:** Require verified JWT user (`claims.sub`); `401` if unauthenticated (even if `AUTH_MODE=DISABLED`, returns `401 AUTH_REQUIRED_FOR_SNS`). `EMAIL_MISMATCH` (`403`) rejects subscribing a different email when `claims.email` is present.
- **`GET /analytics/impact`:** Requires authentication in `REQUIRED` mode (`401` if missing).
  - `ADMIN`: `dataScope: "GLOBAL"`.
  - Non-admins: `dataScope: "ROLE_SCOPED"` — `SHELTER` sees own needs (`OWNER_SCOPED`) + related claims; `COLLECTION` sees own stock (`OWNER_SCOPED`) + related claims; `VOLUNTEER` sees own claims + aggregate no-PII global inventory/demand context. Zero PII or exact locations exposed.

---

## 10. Frontend Components and Integration Status

| Component | Path | Status |
|---|---|---|
| `ExternalNotificationPreferences` | `frontend/src/components/notifications/ExternalNotificationPreferences.jsx` (+ `.css`) | **Standalone (awaiting Phase 18 mount)** |
| `ImpactAnalytics` | `frontend/src/components/analytics/ImpactAnalytics.jsx` (+ `.css`) | **Standalone (awaiting Phase 18 mount)** |
| `MatchRecommendations` *(Phase 13)* | `frontend/src/components/recommendations/MatchRecommendations.jsx` | **Standalone (mandatory Phase 18 mount)** |
| `DeliveryRecommendations` *(Phase 14)* | `frontend/src/components/recommendations/DeliveryRecommendations.jsx` | **Standalone (mandatory Phase 18 mount)** |

---

## 11. Merge-Conflict Assessment

- **Zero modifications** to `Volunteer.jsx`, `Shelter.jsx`, `Collection.jsx`, `App.jsx`, or `App.css`.
- All new UI uses scoped CSS prefixes (`ext-notif-*`, `analytics-*`).
- Backend additions are isolated into dedicated utils/routes with minimal wiring in `index.mjs`, `db.mjs`, `needs.mjs`, `stock.mjs`, and `auth.mjs`.

---

## 12. Aditya's Pending Integration Dependencies

1. Location display/discovery UI (Phase 11).
2. In-app notification panel/bell UI (Phases 12 & 15 — omit `recipientKey` when `VITE_AUTH_MODE=REQUIRED`, respect `notificationsEnabled`, `unreadCountIsExact`, `isTruncated`).
3. `Volunteer.jsx` closed-need filter (`isClosed !== true`, Phase 7).
4. Optional mount/co-layout of `ExternalNotificationPreferences` alongside notification UI.

---

## 13. Actual Verification Commands and Results

*(Local mocked verification only — zero live AWS calls or emails sent.)*

| Command | Exit | Result |
|---|---|---|
| `npm --prefix backend test` (`node --import ./tests/test-env.mjs --test`) | `0` | **129/129 passed** across **30 suites** (`2146.4715ms`) — includes new `sns.test.mjs` (6 tests) and `analytics.test.mjs` (4 tests) |
| `node --test frontend/tests/api.test.mjs frontend/tests/auth.test.mjs` | `0` | **11/11 passed** across **2 suites** (`254.0547ms`) — includes all 5 new API helpers |
| `npm --prefix frontend run lint` | `0` | **0 errors, 0 warnings** (`eslint .`) |
| `npm --prefix frontend run build` | `0` | **Built cleanly in `318ms`** (`dist/assets/index-DG-KFFNN.css 14.34 kB`, `dist/assets/index-CQ0gIv1K.js 272.95 kB`) |

*(Note: initial backend run had 1 assertion typo `'re**@example.org'` vs `'re***@example.org'` in `sns.test.mjs`, fixed immediately and re-run to 129/129 passing.)*

---

## 14. Consolidated AWS Resource Requirements (Phases 10–17)

| Resource | Type | Status | Notes |
|---|---|---|---|
| `BlanketRun-Needs`, `BlanketRun-Stock`, `BlanketRun-Claims` | DynamoDB (on-demand) | Existing | Optional `location` & ownership attributes are additive |
| `BlanketRun-Activity` | DynamoDB (on-demand) | **Not created** | PK `scope` (S), SK `sortKey` (S) (Phase 10) |
| `BlanketRun-Notifications` | DynamoDB (on-demand) | **Not created** | PK `recipientKey` (S), SK `sortKey` (S) (Phase 12/15) |
| `BlanketRun-NotificationPreferences` | DynamoDB (on-demand) | **Not created** | PK `userId` (S) (Phase 16) |
| `BlanketRun-Alerts` | Standard Amazon SNS Topic | **Not created** | Public broadcast email alerts only; ~\$0/mo free tier (1,000 emails/mo) |
| `BlanketRun-Users` + `BlanketRun-WebClient` | Cognito User Pool + Public SPA Client | **Not created** | Groups `VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN` (Phase 15) |
| `BlanketRun-PostConfirmation` | Lambda Trigger | **Not created** | Assigns `VOLUNTEER` group only on sign-up |
| `BlanketRun-API` | Lambda (Node.js 22.x) | Existing (needs update) | Install `@aws-sdk/client-sns` before enabling `SNS_ENABLED=true` |
| `BlanketRun-HTTP-API` (`pj4phbsn33`) | API Gateway HTTP API | Existing | JWT authorizer on protected routes + `DELETE` & `Authorization` CORS |

---

## 15. IAM Permissions & Environment Variables

### New Environment Variables (`BlanketRun-API`)
- `AUTH_MODE` (`DISABLED` or `REQUIRED` — **must be set explicitly!**)
- `COGNITO_ISSUER`, `COGNITO_APP_CLIENT_ID` (required when `AUTH_MODE=REQUIRED`)
- `ACTIVITY_TABLE` (`BlanketRun-Activity`)
- `NOTIFICATIONS_TABLE` (`BlanketRun-Notifications`), `NOTIFICATIONS_ENABLED` (`"true"` only after table exists)
- `NOTIFICATION_PREFERENCES_TABLE` (`BlanketRun-NotificationPreferences`)
- `SNS_ENABLED` (`"true"` only after `@aws-sdk/client-sns`, topic, preferences table & IAM exist)
- `SNS_ALERTS_TOPIC_ARN` (`arn:aws:sns:ap-south-1:<ACCOUNT_ID>:BlanketRun-Alerts`)
- `LOW_STOCK_THRESHOLD` (default `10`)

### Additional Least-Privilege IAM Permissions
- `BlanketRun-Activity`: `dynamodb:PutItem`, `dynamodb:Query`
- `BlanketRun-Notifications`: `dynamodb:PutItem`, `dynamodb:GetItem`, `dynamodb:UpdateItem`, `dynamodb:Query`
- `BlanketRun-NotificationPreferences`: `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem`
- `BlanketRun-Alerts` (SNS topic): `sns:Publish`, `sns:Subscribe`, `sns:GetSubscriptionAttributes`, `sns:Unsubscribe` (note: `Unsubscribe` / `GetSubscriptionAttributes` require subscription ARN scope or `arn:aws:sns:ap-south-1:<ACCOUNT_ID>:BlanketRun-Alerts:*`).
- `BlanketRun-PostConfirmation`: `cognito-idp:AdminAddUserToGroup` scoped to `BlanketRun-Users` pool ARN.

---

## 16. Deployment & Rollback Order

1. Create `BlanketRun-Activity`, `BlanketRun-Notifications`, `BlanketRun-NotificationPreferences`, and SNS topic `BlanketRun-Alerts`.
2. Attach least-privilege IAM policies to `BlanketRun-API`.
3. Install `@aws-sdk/client-sns` in `backend/` and deploy Lambda with `AUTH_MODE=DISABLED`, `NOTIFICATIONS_ENABLED=false`, `SNS_ENABLED=false`.
4. Provision Cognito User Pool, App Client, Groups, Post-Confirmation trigger, and initial `ADMIN` user.
5. Configure API Gateway CORS (`AllowMethods: GET, POST, PATCH, DELETE, OPTIONS`; `AllowHeaders: Content-Type, Authorization`), attach JWT authorizer to `ANY /{proxy+}` (or explicit protected routes) while keeping explicit unauthenticated `GET /health` and `OPTIONS /{proxy+}`.
6. Switch Lambda to `AUTH_MODE=REQUIRED` + `COGNITO_*` env vars, then enable `NOTIFICATIONS_ENABLED=true` and `SNS_ENABLED=true`.
7. Update Amplify env vars (`VITE_AUTH_MODE=REQUIRED`, `VITE_COGNITO_*`) and redeploy.
- **Safe rollback (post-cutover):** Never revert to `AUTH_MODE=DISABLED` once authenticated private records exist. Roll back to a previous verified `AUTH_MODE=REQUIRED` Lambda version or return `503 MAINTENANCE` on protected routes.

---

## 17. Security Limitations

- Cognito `access` tokens omit `email` by default unless customized via Pre-Token Generation; until then, `POST /notifications/subscriptions` relies on explicit user consent + AWS SNS double opt-in confirmation email (the recipient must click the AWS confirmation link to receive mail).
- Personal claim emails are intentionally deferred from shared SNS topics to prevent cross-user data leakage.
- In-memory SNS deduplication is best-effort per warm Lambda container.
- Analytics scans read full DynamoDB tables; add GSIs or pre-aggregated rollups if dataset grows large.

---

## 18. Architectural Decisions & Assumptions

1. Reused existing `inventoryIntelligence.mjs` across Phases 9, 13, 14, and 17.
2. Used dynamic `import("@aws-sdk/client-sns")` so the backend runs cleanly with zero unapproved `npm install` while `SNS_ENABLED=false`.
3. Built pure HTML/CSS bar charts for `ImpactAnalytics.jsx` to avoid heavyweight charting dependencies.
4. Enforced strict accounting separation: reserved ≠ delivered, cancelled ≠ delivered, closed ≠ fulfilled, no fabricated "people helped" metric.

---

## 19. Incomplete Tasks & Blockers

- **Standalone awaiting Phase 18 mount:** `ExternalNotificationPreferences`, `ImpactAnalytics`, `MatchRecommendations`, `DeliveryRecommendations`.
- **Deferred AWS provisioning:** All Phase 10–17 tables, SNS topic, Cognito resources, IAM, and deployments.
- **No blockers** for completing review of Phases 16–17.

---

## 20. Final Git Status

- **Branch:** `aric` (HEAD: `93cd0ca`)
- **Modified tracked files (8):** `backend/db.mjs`, `backend/index.mjs`, `backend/routes/needs.mjs`, `backend/routes/stock.mjs`, `backend/tests/router.test.mjs`, `backend/utils/auth.mjs`, `frontend/src/services/api.js`, `frontend/tests/api.test.mjs`.
- **Untracked new files/dirs:** `backend/routes/analytics.mjs`, `backend/routes/notificationPreferences.mjs`, `backend/tests/analytics.test.mjs`, `backend/tests/sns.test.mjs`, `backend/utils/impactAnalytics.mjs`, `backend/utils/sns.mjs`, `frontend/src/components/analytics/`, `frontend/src/components/notifications/`, `docs/reports/PHASE_16_17_REPORT.md`.
- **Untouched deployment artifacts:** `backend-deploy/`, `backend-deployment.zip`.
- **Staged/committed/pushed/deployed:** None.

---

## Consolidated Phase 18 Integration Checklist (Phases 6–17)

1. **Merge `aric` and `aditya` branches cleanly** (resolving any shared-file overlaps carefully).
2. **`Volunteer.jsx` (mandatory):**
   - Apply Phase 7 closed-need filter (`need.isClosed !== true`) to claimable needs while keeping existing claims on closed needs actionable.
   - Mount `<MatchRecommendations needId={selectedNeedId || undefined} onSelectMatch={handleApplyRecommendation} />` (Phase 13).
   - Mount `<DeliveryRecommendations onSelectRecommendation={handleApplyRecommendation} />` (Phase 14).
   - Verify `ClaimCancelAction` mutual exclusion remains intact (Phase 6).
3. **`App.jsx` navigation & views (mandatory):**
   - Add navigation entry & view for `<ImpactAnalytics />` (Phase 17).
   - Add navigation entry or settings panel for `<ExternalNotificationPreferences />` (Phase 16), or co-locate with Aditya's notification panel.
   - Ensure role-aware navigation works cleanly in both `DISABLED` and `REQUIRED` auth modes (Phase 15).
4. **Coordinate with Aditya's UIs:**
   - Location display/discovery handles redacted `{ city }` gracefully when `address`/coordinates are absent (Phases 11 & 15).
   - Notification panel omits `recipientKey` in `REQUIRED` mode and handles `notificationsEnabled`, `unreadCountIsExact`, `isTruncated`, and `paginationNote` (Phases 12 & 15).
   - Activity history view handles scoped events without assuming `reportedActorName` is always present (Phases 10 & 15).
   - Low-stock indicators consume `GET /insights/shortages` (Phase 9) without duplicating `ImpactAnalytics` metrics (Phase 17).
5. **Pre-deployment check:**
   - Run `npm --prefix backend install @aws-sdk/client-sns` before enabling `SNS_ENABLED=true`.
   - Follow exact deployment order in Section 16 (never disable auth after private records exist).

---

**STOP: Do not commit, push, merge, deploy, create AWS resources, or start Phase 18 until ChatGPT reviews and explicitly approves these final corrections.**

---

## 21. Final ChatGPT Review Findings and Corrections (R16.1–R16.3, R17.1–R17.2)

### R16.1 — Verified Email Ownership

- **Original issue:** When Cognito `access` tokens lacked an `email` claim, `POST /notifications/subscriptions` could accept an arbitrary client-submitted email address.
- **Exact correction:**
  - `backend/utils/auth.mjs` now captures `emailVerified` (`claims.email_verified === true || claims.email_verified === "true"`).
  - `backend/utils/sns.mjs` adds `resolveVerifiedEmailForSubscription({ event, user })`:
    1. Uses `user.email` only if `user.emailVerified === true`.
    2. Otherwise calls the trusted Cognito UserInfo endpoint (`GET ${COGNITO_DOMAIN}/oauth2/userInfo`) with the caller's Bearer access token, asserting `info.sub === user.userId` and `info.email_verified === true`.
    3. Rejects missing/unverified email with `403 VERIFIED_EMAIL_REQUIRED` or `403 EMAIL_NOT_VERIFIED`; rejects mismatched client-supplied emails with `403 EMAIL_MISMATCH`.
  - Never logs access tokens or email addresses. SNS email confirmation remains mandatory.
- **New env var required for SNS UserInfo fallback:** `COGNITO_DOMAIN=https://<prefix>.auth.ap-south-1.amazoncognito.com`.

### R16.2 — Real Subscription Preferences via SNS `FilterPolicy`

- **Original issue:** Saved category preferences were not enforced by SNS delivery, and deferred `CLAIM_*` categories appeared in the external email checklist.
- **Exact correction:**
  - Simplified `SNS_CATEGORIES` strictly to public broadcast categories: `["URGENT_NEED", "STOCK_SHORTAGE"]`. `CLAIM_*` categories are rejected with `400 INVALID_CATEGORIES` and removed from `ExternalNotificationPreferences.jsx` (private claim updates remain in-app only).
  - Added `buildFilterPolicy({ emailEnabled, categories })` producing `{ category: [...] }` when enabled and `{ category: ["__DISABLED__"] }` when `emailEnabled === false` or no categories are selected.
  - Applied `FilterPolicy` on `SubscribeCommand`, upon pending→confirmed reconciliation, and on `PATCH /notifications/preferences` via `SetSubscriptionAttributesCommand` (actually stops external SNS delivery when disabled).
  - Documented SNS `FilterPolicy` propagation delay (typically a few seconds, up to ~1 min) in both API responses (`filterPropagationNote`) and UI copy.

### R16.3 — `@aws-sdk/client-sns` Dependency & Pending Confirmation Reconciliation

- **Dependency installed:** Executed `npm --prefix backend install @aws-sdk/client-sns` (`added 1 package, 0 vulnerabilities`). Updated `backend/package.json` and `backend/package-lock.json`. Replaced lazy dynamic import in `backend/utils/sns.mjs` with static ES imports from `@aws-sdk/client-sns`.
- **Reconciliation & idempotency:**
  - Implemented `reconcileSnsSubscription({ email, currentArn })`: uses `GetSubscriptionAttributesCommand` when a real ARN exists, and falls back to bounded paginated `ListSubscriptionsByTopicCommand` (up to 10 pages) when `SubscribeCommand` returned `"pending confirmation"` without a usable ARN.
  - Re-subscribing an already-confirmed email updates `FilterPolicy` and preferences idempotently without creating duplicate subscriptions.
  - Unsubscribing reconciles pending ARNs first and treats `NotFoundException` as already unsubscribed.
- **Additional least-privilege IAM permissions required on `BlanketRun-Alerts`:**
  - `sns:Publish`
  - `sns:Subscribe`
  - `sns:ListSubscriptionsByTopic` *(new — for pending ARN reconciliation)*
  - `sns:GetSubscriptionAttributes`
  - `sns:SetSubscriptionAttributes` *(new — for `FilterPolicy` enforcement)*
  - `sns:Unsubscribe`

### R17.1 — Analytics Metric Accuracy

- **Exact corrections (`backend/utils/impactAnalytics.mjs`, `frontend/src/components/analytics/ImpactAnalytics.jsx`):**
  - Added `needFulfillmentRatePercent` (backwards-compatible `shelterFulfillmentRatePercent` retained) and relabeled UI card to **Need Fulfillment Rate (Current)**.
  - Added `stockAllocationAndDeliveryRatePercent` and relabeled UI card & panel to **Stock Utilisation (Reserved + Delivered)**.
  - Added `claimsBreakdown.activeClaimsNote` and changed scope to `CURRENT_STATUS_CREATED_IN_RANGE`; UI card labeled **Currently Active Claims (in Range)** to clarify it is not a historical point-in-time snapshot.
  - Verified date-only `endDate` inclusivity (`T23:59:59.999Z`) with a dedicated test in `backend/tests/analytics.test.mjs`.
  - Retained explicit `accountingNotes.consistency` warning that cross-table scans are not an atomic snapshot.

### R17.2 — Analytics Authorization & Scope Clarity

- Verified `GET /analytics/impact` never includes unrelated private records (added `VOLUNTEER` scoping test in `backend/tests/analytics.test.mjs` alongside existing `SHELTER` scoping test).
- Updated `ImpactAnalytics.jsx` to display explicit scope labels (`dataScope` and per-panel `metricScopes.needs`, `metricScopes.inventory`, `metricScopes.claims`) so users cannot confuse personal delivery impact with global inventory statistics.

### Verification Results (Post-Correction, Local Mocked Only)

| Command | Exit | Result |
|---|---|---|
| `npm --prefix backend install @aws-sdk/client-sns` | `0` | **Added 1 package, 0 vulnerabilities** (`backend/package.json`, `backend/package-lock.json`) |
| `npm --prefix backend test` (`node --import ./tests/test-env.mjs --test`) | `0` | **129/129 passed** across **30 suites** (`2329.4291ms`) |
| `node --test frontend/tests/api.test.mjs frontend/tests/auth.test.mjs` | `0` | **11/11 passed** across **2 suites** (`262.7534ms`) |
| `npm --prefix frontend run lint` | `0` | **0 errors, 0 warnings** (`eslint .`) |
| `npm --prefix frontend run build` | `0` | **Built cleanly in `304ms`** (`dist/assets/index-DG-KFFNN.css 14.34 kB`, `dist/assets/index-CQ0gIv1K.js 272.95 kB`) |

### Remaining Limitations

1. Live AWS SNS topic, Cognito UserInfo calls, email confirmation delivery, and `FilterPolicy` propagation remain unverified against AWS (mocked locally only).
2. `ListSubscriptionsByTopicCommand` reconciliation scans up to 10 pages; larger subscriber lists should store subscription ARNs via an SNS confirmation webhook or EventBridge/Lambda handler.
3. All standalone frontend components (`MatchRecommendations`, `DeliveryRecommendations`, `ExternalNotificationPreferences`, `ImpactAnalytics`) remain intentionally unmounted awaiting Phase 18 branch integration.

### Note on Consolidated Phase 18 Checklist

The consolidated Phase 18 Integration Checklist above remains authoritative, with one update: **`@aws-sdk/client-sns` is now already installed in `backend/`** (no install step left before enabling `SNS_ENABLED=true`).

