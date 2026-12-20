# Blanket Run Testing & Verification Status

This document clearly separates **automated mocked verification**, **live AWS checks confirmed by Aric**, and **final end-to-end tests still in progress by Aditya**.

---

## 1. Automated Verification Results (Local / Mocked)

All automated tests run locally with mocked DynamoDB, SNS, Cognito JWT claims, and `fetch` responses — they do **not** hit live AWS resources.

| Suite / Command | Exit | Result |
|---|---|---|
| `npm --prefix backend ci` | `0` | 32 packages, 0 vulnerabilities |
| `npm --prefix frontend ci` | `0` | 193 packages, 0 vulnerabilities |
| `npm --prefix backend test` (`node --import ./tests/test-env.mjs --test`) | `0` | **129/129 passed** across 30 suites (`2904.8945ms`) |
| `node --test frontend/tests/api.test.mjs frontend/tests/auth.test.mjs` | `0` | **11/11 passed** across 2 suites (`257.881ms`) |
| `npm --prefix frontend run lint` | `0` | **0 errors, 0 warnings** (`eslint .`) |
| `npm --prefix frontend run build` | `0` | **Built cleanly in `1.43s`** |

### Backend Test Coverage (12 files)
- `router.test.mjs` — HTTP API v2.0 routing, URL param decoding, malformed encoding, `404`/`400`/`500` handling, frozen `TABLES`.
- `needs.test.mjs` — Creation, derived status priority, editing, quantity invariants, idempotent closure, activity recording, `ACTIVITY_CONFLICT`, estimated post-commit fallback.
- `stock.test.mjs` — Creation, reservation-preserving edits, non-negativity bounds, concurrent claim/cancellation conflicts, activity recording.
- `claims.test.mjs` — Atomic 4-item claim transaction, concurrent over-reservation protection, closed-need transaction guard, pickup, atomic delivery (`ADD`), cancellation restoration, duplicate prevention.
- `insights.test.mjs` — Low-stock threshold, `OUT_OF_STOCK`/`LOW_STOCK`/`SUFFICIENT`, shortage/surplus/coverage, pagination.
- `activity.test.mjs` — UUID event IDs, metadata value sanitization, cursor validation, bounded 10-page filtered pagination.
- `location.test.mjs` — Validation ranges, paired coordinates, length limits, `REMOVE #location`, no-op detection, Haversine distance.
- `notifications.test.mjs` — Feature flag disabled mode (`200`/`503`, zero DB calls), deterministic IDs, bounded unread count (`unreadCountIsExact`), idempotent mark-as-read.
- `recommendations.test.mjs` — Virtual stock pool (no double-allocation), multi-source partial fulfillment, single equivalent distance scope, neutral proximity fallback, validation.
- `auth.test.mjs` — Fail-closed `AUTH_MODE` & Cognito env validation, `OPTIONS` CORS `Authorization` header, `401` token validation, `403` RBAC/ownership/legacy rules, `canEdit`/`canClose`/`canManage` capability flags, anti-oracle recommendation pre-redaction, scoped activity, per-user broadcast `READ#` receipts & truncation flags.
- `sns.test.mjs` — Public-only categories, `FilterPolicy` generation & updates, Cognito UserInfo email verification, pending ARN reconciliation via `ListSubscriptionsByTopic`, idempotent resubscribe/unsubscribe, failure isolation.
- `analytics.test.mjs` — Metric formulas, reserved vs delivered separation, closed-unfulfilled vs fulfilled, date-only `endDate` UTC inclusivity, missing timestamp handling, empty datasets, role/owner scoping.

### Frontend Test Coverage (2 files)
- `api.test.mjs` — Trailing slash normalization, URL encoding, all 25 endpoint helpers, error preservation, invalid JSON/network/abort handling, Bearer header & `401` callback.
- `auth.test.mjs` — `DISABLED`/`REQUIRED`/invalid modes, PKCE `S256` URLs, one-time `state` validation, single-flight refresh deduplication, logout invalidation against delayed refresh, failed refresh cleanup, logout URL.

---

## 2. Live AWS Verification — Confirmed by Aric

The following checks have been manually confirmed against the deployed AWS environment (`ap-south-1`):

- [x] Cognito Managed Login sign-in flow.
- [x] Self-registration via Cognito.
- [x] Automatic `VOLUNTEER` group assignment via `BlanketRun-PostConfirmation`.
- [x] Backend health endpoint (`GET /health`).
- [x] Unauthenticated request rejection (`401`) on protected endpoints.
- [x] Browser CORS preflight (`OPTIONS`) and cross-origin requests.
- [x] In-app notifications retrieval and read state.
- [x] SNS email subscription creation and double opt-in confirmation.
- [x] SNS email alert delivery and preference/filter checks.

---

## 3. Live End-to-End Verification — In Progress (Aditya)

Aditya is currently completing final live end-to-end testing across the integrated application. **These checks are NOT yet marked passed:**

- [ ] Full Shelter workflow (create need with location, edit, close, verify closed-need UI state).
- [ ] Full Collection Point workflow (add stock with location, adjust inventory preserving allocations, low-stock badges).
- [ ] Full Volunteer workflow (search/filter/sort, apply `MatchRecommendations` & `DeliveryRecommendations`, claim, pickup, delivery, cancel a separate claim, verify timeline).
- [ ] Cross-role / cross-user negative checks (`403` on unauthorized edits/claims/notifications).
- [ ] Activity history scoping and `eventType` filter + pagination on live data.
- [ ] Impact analytics live dashboard verification across roles and date/item filters.

---

## 4. Known Browser Compatibility Issue

- **Ad blockers / privacy extensions may block `/analytics/impact`:** Some browser ad-blocking filter lists block URLs containing the path segment `/analytics`. In those browsers, the Impact Analytics dashboard displays a network/request error even though the backend endpoint is healthy.
- *Status:* Documented here for awareness; **no endpoint rename or code change was made during Phase 21**. Workarounds include disabling the blocker for the app domain during demos or renaming the route in a future maintenance pass.

---

## 5. Runtime Note

- Local automated tests were executed on **Node.js `v24.12.0`**, while the AWS Lambda runtime is **Node.js `22.x`**. No Node 24-only APIs are used in `backend/`.
