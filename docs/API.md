# Blanket Run API Reference

Base URL (live): `https://pj4phbsn33.execute-api.ap-south-1.amazonaws.com`  
Protocol: HTTP API Gateway payload format `2.0`, JSON request/response bodies.

---

## 1. Conventions

### Authentication
- Configured via explicit `AUTH_MODE` (`DISABLED` or `REQUIRED`). Any other/unset value fails closed with `500 INVALID_AUTH_CONFIG`.
- In `REQUIRED` mode, every route except `GET /health` and `OPTIONS /*` requires a verified Cognito **access** JWT (`Authorization: Bearer <access_token>`).
- Backend validates `token_use === "access"`, `iss`, `client_id`, future integer `exp`, `sub`, and `cognito:groups` (`VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN`).

### Standard Error Format
```json
{
  "error": {
    "code": "INSUFFICIENT_STOCK",
    "message": "Not enough stock available."
  }
}
```

Common status codes: `200`, `201`, `400`, `401`, `403`, `404`, `409`, `500`, `502`, `503`.

### Allowed Enumerations
- **Items:** `BLANKETS`, `JACKETS`, `FOOD`, `MEDICINE`
- **Urgency:** `HIGH`, `MEDIUM`, `LOW`
- **Quantity:** positive integer `1..10000`
- **Claim statuses:** `CLAIMED`, `PICKED_UP`, `DELIVERED`, `CANCELLED`
- **Derived need statuses (not stored):** `FULFILLED` > `CLOSED` > `FULLY_RESERVED` > `PARTIALLY_RESERVED` > `OPEN`
- **Optional `location` object:** `{ address?, city?, postalCode?, latitude?, longitude? }` (`latitude` and `longitude` must be supplied together; `null` clears on `PATCH`).

---

## 2. Health & CORS

| Method | Route | Auth | Purpose |
|---|---|---|---|
| `GET` | `/health` | Public | Returns `{ status: "healthy", message, timestamp }` |
| `OPTIONS` | `/{proxy+}` | Public | CORS preflight (`GET, POST, PATCH, DELETE, OPTIONS`; `Content-Type, Authorization`) |

---

## 3. Needs

### `GET /needs`
- **Auth:** Authenticated (any role in `REQUIRED`).
- **Response (`200`):** `{ "needs": [ ... ] }` sorted by urgency (`HIGH` → `MEDIUM` → `LOW`), then newest first.
- **Privacy & capabilities (`REQUIRED` mode):** Non-owners without an active linked claim receive coarse `{ city }` only for `location` and have `ownerUserId` stripped. Each item includes server-derived `canEdit` and `canClose` booleans.

### `POST /needs`
- **Roles:** `SHELTER`, `ADMIN`.
- **Body:** `{ "shelterName": "Hope Shelter", "item": "BLANKETS", "quantity": 40, "urgency": "HIGH", "location"?: { ... } }`
- **Constraints:** Rejects client-supplied ownership fields (`ownerUserId`, etc.) with `400 INVALID_FIELD`. Initializes `allocatedQuantity = 0`, `remainingQuantity = quantity`, `deliveredQuantity = 0`. Atomically records `NEED_CREATED` activity.
- **Response:** `201 Created` with the created need object (including derived `status`).

### `PATCH /needs/{id}`
- **Roles:** `SHELTER` (own needs only), `ADMIN` (any need, including legacy unowned).
- **Allowed fields:** `quantity`, `urgency`, `isClosed`, `location`.
- **Constraints:**
  - `isClosed` must be sent alone and must be `true` (reopening rejected with `400`). Repeated closure is idempotent (`200`, preserves original `closedAt`).
  - Closed needs reject `quantity`/`urgency`/`location` edits with `409 NEED_CLOSED`.
  - Quantity reductions below `allocatedQuantity` rejected with `409 INVALID_QUANTITY_REDUCTION`.
  - Conditional `#ownerUserId` guard enforced for non-admins.
  - If post-commit consistent read fails, mutation still returns `200` with `isEstimated: true, refreshRecommended: true`.
- **Errors:** `400`, `403`, `404 NEED_NOT_FOUND`, `409`.

---

## 4. Stock

### `GET /stock`
- **Auth:** Authenticated (any role in `REQUIRED`).
- **Response (`200`):** `{ "stock": [ ... ] }` sorted by `availableQuantity` descending.
- **Privacy & capabilities (`REQUIRED` mode):** Exact `location` redacted to `{ city }` for unauthorized viewers; `ownerUserId` stripped for non-admins; includes server-derived `canManage` boolean.

### `POST /stock`
- **Roles:** `COLLECTION`, `ADMIN`.
- **Body:** `{ "collectionPoint": "Community Centre", "item": "BLANKETS", "quantity": 30, "location"?: { ... } }`
- **Constraints:** Initializes `availableQuantity = quantity`. Rejects client-supplied ownership fields. Atomically records `STOCK_ADDED` activity.
- **Response:** `201 Created` with the created stock object.

### `PATCH /stock/{id}`
- **Roles:** `COLLECTION` (own stock only), `ADMIN` (any stock, including legacy unowned).
- **Allowed fields:** `quantity`, `location`.
- **Constraints:** Preserves `allocatedOrDelivered = quantity - availableQuantity`; reductions below allocated/delivered rejected with `409 INVALID_QUANTITY_REDUCTION`. Conditional `#ownerUserId` guard enforced for non-admins. Post-commit hook emits `STOCK_SHORTAGE` SNS alert if crossing into `LOW_STOCK` or `OUT_OF_STOCK`.
- **Response:** `200 OK` (may include `isEstimated: true, refreshRecommended: true` if post-commit read fails).

---

## 5. Claims

### `GET /claims`
- **Auth:** Authenticated (any role in `REQUIRED`).
- **Query:** Optional `volunteerName` (used **only** in `DISABLED` mode or by `ADMIN`; ignored for non-admins in `REQUIRED` mode, where results are scoped by `volunteerUserId`/`needOwnerUserId`/`stockOwnerUserId`).
- **Response (`200`):** `{ "claims": [ ... ] }` sorted newest first. Private ownership IDs stripped for non-admins.

### `POST /claims`
- **Roles:** `VOLUNTEER`, `ADMIN`.
- **Body:** `{ "needId": "need-...", "stockId": "stock-...", "quantity": 10, "volunteerName"?: "Alex" }` (`volunteerName` required in `DISABLED` mode; display label only in `REQUIRED` mode).
- **Behavior:** Executes 4-item atomic `TransactWriteCommand` (decrement stock, allocate need checking `isClosed != true`, put claim, put `CLAIM_CREATED` activity). Denormalizes `needOwnerUserId`/`stockOwnerUserId` from trusted DB reads.
- **Response:** `201 Created` with the claim object directly.
- **Errors:** `400 ITEM_MISMATCH` / `INVALID_FIELD`, `404 NEED_NOT_FOUND` / `STOCK_NOT_FOUND`, `409 INSUFFICIENT_STOCK` / `INSUFFICIENT_REMAINING_NEED` / `NEED_CLOSED` / `DUPLICATE_ID` / `ACTIVITY_CONFLICT`.

### `PATCH /claims/{id}`
- **Roles:** `VOLUNTEER` (own claims only), `ADMIN` (any claim, including legacy unowned).
- **Body:** `{ "status": "PICKED_UP" | "DELIVERED" | "CANCELLED" }`.
- **Transitions:**
  - `CLAIMED → PICKED_UP` (2-item tx + `CLAIM_PICKED_UP` activity).
  - `PICKED_UP → DELIVERED` (3-item tx using `ADD deliveredQuantity` + `CLAIM_DELIVERED` activity).
  - `CLAIMED → CANCELLED` (4-item tx restoring stock & unallocating need + `CLAIM_CANCELLED` activity).
- **Response:** `200 OK` with updated claim object.
- **Errors:** `400`, `403`, `404 CLAIM_NOT_FOUND` / `NEED_NOT_FOUND`, `409 INVALID_STATUS_TRANSITION` / `STOCK_CONFLICT` / `NEED_CONFLICT` / `ACTIVITY_CONFLICT`.

---

## 6. Shortage Insights

### `GET /insights/shortages`
- **Auth:** Authenticated (any role in `REQUIRED`).
- **Query:** Optional `threshold` (integer `0..10000`, defaults to `LOW_STOCK_THRESHOLD` or `10`).
- **Response (`200`):** `{ lowStockThreshold, items: [...], stockAlerts: [...], totals: {...}, generatedAt, consistencyNote }`.
- **Semantics:** Excludes closed & fulfilled needs from remaining demand; `stockAlerts` contains `OUT_OF_STOCK` and `LOW_STOCK` stock records only; `demandCoveragePercent` is `null` when `remainingDemandQuantity === 0`.

---

## 7. Activity History

### `GET /activity`
- **Auth:** Authenticated (any role in `REQUIRED`).
- **Query:** Optional `limit` (`1..100`, default `25`), `cursor`, `eventType`, `entityType` (`NEED`/`STOCK`/`CLAIM`), `entityId`.
- **Scoping:** `ADMIN` receives the full feed; non-admins receive only events linked to their owned/claimed entities, with unrelated `reportedActorName` stripped.
- **Pagination:** Newest-first, bounded to `10` DynamoDB queries per HTTP call; returns `{ events: [...], nextCursor }`. Internal `scope`, `sortKey`, and ownership IDs are stripped.

---

## 8. Recommendations (Advisory Only)

### `GET /recommendations/matches`
- **Roles:** `VOLUNTEER`, `SHELTER`, `ADMIN`.
- **Query:** Optional `needId`, optional `item`.
- **Behavior:** Virtual stock pool prevents double-recommending available units across needs; prefers single-source full coverage before multi-source partial fulfillment. Pre-redacts unauthorized locations before computation.
- **Response (`200`):** `{ recommendations: [...], advisoryNote, generatedAt }`.

### `GET /recommendations/deliveries`
- **Roles:** `VOLUNTEER`, `ADMIN`.
- **Query:** Optional `item`, optional `limit` (`1..50`, default `10`), optional `lat` & `lng` (must be supplied together).
- **Behavior:** Pre-redacts unauthorized exact coordinates **before** scoring (prevents repeated-query coordinate inference). Compares only one equivalent `comparisonScope` per response (`VOLUNTEER_TO_STOCK_TO_SHELTER`, `STOCK_TO_SHELTER`, or `NONE`) with a fixed `10/20` neutral proximity fallback.
- **Response (`200`):** `{ recommendations: [...], totalCandidates, comparisonScope, neutralProximityScore, weights, distanceDisclaimer, advisoryNote, generatedAt }`.

---

## 9. In-App Notifications

### `GET /notifications`
- **Auth:** Authenticated (any role in `REQUIRED`).
- **Query:** `limit` (`1..100`, default `25`), `unreadOnly` (`"true"|"false"`), plus `recipientKey` / `cursor` (used in `DISABLED` mode or by `ADMIN`).
- **Isolation (`REQUIRED`):** Non-admins cannot supply `recipientKey`; backend reads `USER:<sub>` (filtering `#sortKey < "READ"`), plus `ROLE:ALL_VOLUNTEERS` and `READ#` receipts for `VOLUNTEER`/`ADMIN`.
- **Disabled state:** Returns `200` with `notificationsEnabled: false`, empty `notifications`, zero DynamoDB calls.
- **Response (`200`):** `{ notifications, unreadCount, unreadCountIsExact, isTruncated?, hasMore?, personalTruncated?, broadcastTruncated?, receiptsTruncated?, nextCursor, paginationNote?, notificationsEnabled, identityNote }`.

### `PATCH /notifications/{id}`
- **Auth:** Authenticated (any role in `REQUIRED`).
- **Body:** `{ "createdAt": "<ISO>", "isRead": true, "recipientKey"?: "..." }` (`recipientKey` ignored for non-admins in `REQUIRED`).
- **Behavior:** Marks personal notification read (preserving original `readAt`) or writes an idempotent per-user `READ#<id>` receipt for `VOLUNTEER` broadcast notifications without mutating the shared row.
- **Errors:** `400`, `404 NOTIFICATION_NOT_FOUND`, `503 NOTIFICATIONS_DISABLED`.

---

## 10. External SNS Notification Preferences

*(All four endpoints require a verified JWT user; `401 AUTH_REQUIRED_FOR_SNS` if unauthenticated.)*  
Supported public categories only: `URGENT_NEED`, `STOCK_SHORTAGE`. Personal `CLAIM_*` categories are rejected (`400 INVALID_CATEGORIES`).

| Method | Route | Disabled (`SNS_ENABLED != "true"`) | Behavior |
|---|---|---|---|
| `GET` | `/notifications/preferences` | `200` `{ snsEnabled: false, ... }` | Reads prefs, reconciles `PENDING_CONFIRMATION` via `GetSubscriptionAttributes` or bounded `ListSubscriptionsByTopic`, applies `FilterPolicy` on confirmation. Masks email; never returns ARNs. |
| `PATCH` | `/notifications/preferences` | `503 SNS_DISABLED` | Body: `{ emailEnabled, categories, consentGiven }`. Updates `FilterPolicy` on confirmed subscriptions (`["__DISABLED__"]` sentinel stops delivery). |
| `POST` | `/notifications/subscriptions` | `503 SNS_DISABLED` | Body: `{ email?, categories?, consentGiven: true }`. Verifies email ownership via verified claims or Cognito `/oauth2/userInfo` (`sub` match + `email_verified: true`). Rejects mismatches with `403 EMAIL_MISMATCH`. Idempotent for confirmed same email. |
| `DELETE` | `/notifications/subscriptions` | `503 SNS_DISABLED` | Reconciles pending ARN if needed, calls `Unsubscribe`, marks `UNSUBSCRIBED` and `emailEnabled: false`. |

---

## 11. Impact Analytics

### `GET /analytics/impact`
- **Auth:** Authenticated (any role in `REQUIRED`).
- **Query:** Optional `item`, `startDate` (`YYYY-MM-DD` or ISO), `endDate` (`YYYY-MM-DD` or ISO; date-only includes full UTC day through `23:59:59.999Z`). Rejects invalid values or `startDate > endDate` with `400`.
- **Scoping:** `ADMIN` receives `GLOBAL`; non-admins receive `ROLE_SCOPED` (`needs`: `OWNER_SCOPED` for `SHELTER`, else `GLOBAL_AGGREGATE_NO_PII`; `inventory`: `OWNER_SCOPED` for `COLLECTION`, else `GLOBAL_AGGREGATE_NO_PII`; `claims`: `ROLE_AND_OWNER_SCOPED`).
- **Response (`200`):** `{ dataScope, metricScopes, filters, summary, needsBreakdown, inventoryBreakdown, claimsBreakdown, deliveredByItem, deliveryTrends, durations, accountingNotes, generatedAt }`.
- **Key summary fields:** `totalDeliveredUnits`, `fulfilledNeedsCount`, `needFulfillmentRatePercent` (+ backwards-compatible `shelterFulfillmentRatePercent`), `unitFulfillmentRatePercent`, `activeClaimsCount`, `completedClaimsCount`, `cancelledClaimsCount`, `claimCancellationRatePercent`, `outstandingClaimableDemand`, `unfulfilledClosedDemand`, `availableInventory`, `activeReservedQuantity`, `historicallyDeliveredQuantity`, `stockUtilisationPercent` (+ `stockAllocationAndDeliveryRatePercent`). No "people helped" estimate is returned.
