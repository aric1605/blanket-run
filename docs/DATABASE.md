# Blanket Run Database Schema

Blanket Run uses six on-demand (`PAY_PER_REQUEST`) Amazon DynamoDB tables in `ap-south-1`. No Global Secondary Indexes (GSIs) are currently configured.

---

## 1. Tables Overview

| Table Name (Env Override) | Partition Key | Sort Key | Purpose |
|---|---|---|---|
| `BlanketRun-Needs` (`NEEDS_TABLE`) | `id` (String) | — | Shelter supply requirements and allocation/delivery counters |
| `BlanketRun-Stock` (`STOCK_TABLE`) | `id` (String) | — | Collection-point inventory and unreserved availability |
| `BlanketRun-Claims` (`CLAIMS_TABLE`) | `id` (String) | — | Volunteer claims linking one need and one stock record |
| `BlanketRun-Activity` (`ACTIVITY_TABLE`) | `scope` (String) | `sortKey` (String) | Atomic audit/activity event log (`GLOBAL` scope, timestamp + UUID) |
| `BlanketRun-Notifications` (`NOTIFICATIONS_TABLE`) | `recipientKey` (String) | `sortKey` (String) | Personal notifications, volunteer broadcasts, and per-user `READ#` receipts |
| `BlanketRun-NotificationPreferences` (`NOTIFICATION_PREFERENCES_TABLE`) | `userId` (String) | — | Per-user SNS email consent, categories, status, and server-side subscription ARN |

---

## 2. Detailed Table Schemas

### 2.1 `BlanketRun-Needs`
- **PK:** `id` (`need-<8 hex>`)
- **Attributes:** `shelterName`, `item`, `quantity`, `allocatedQuantity`, `remainingQuantity`, `deliveredQuantity`, `urgency`, `isClosed?`, `closedAt?`, `location?` (`{ address?, city?, postalCode?, latitude?, longitude? }`), `ownerUserId?`, `ownerDisplayName?`, `createdAt`, `updatedAt`.
- **Derived status (computed in code, not stored):** `FULFILLED` > `CLOSED` > `FULLY_RESERVED` > `PARTIALLY_RESERVED` > `OPEN`.
- **Access patterns:** `GetItem` by `id` (pre-flight & post-commit consistent reads); paginated `Scan` for listing, shortage insights, recommendations, and analytics.

### 2.2 `BlanketRun-Stock`
- **PK:** `id` (`stock-<8 hex>`)
- **Attributes:** `collectionPoint`, `item`, `quantity`, `availableQuantity`, `location?`, `ownerUserId?`, `ownerDisplayName?`, `createdAt`, `updatedAt`.
- **Note:** `quantity - availableQuantity` represents total allocated or already-delivered stock (not solely active reservations).
- **Access patterns:** `GetItem` by `id`; paginated `Scan` for listing, shortage insights, recommendations, and analytics.

### 2.3 `BlanketRun-Claims`
- **PK:** `id` (`claim-<8 hex>`)
- **Attributes:** `needId`, `stockId`, `shelterName`, `collectionPoint`, `volunteerName`, `volunteerUserId?`, `needOwnerUserId?`, `stockOwnerUserId?`, `item`, `quantity`, `status`, `createdAt`, `updatedAt`, `pickedUpAt?`, `deliveredAt?`, `cancelledAt?`.
- **Relationships:** References exactly one need (`needId`) and one stock record (`stockId`). Multiple collection points require separate claims.
- **Access patterns:** `GetItem` by `id`; paginated `Scan` (with server-side filter expressions by ownership in `REQUIRED` mode or `volunteerName` in `DISABLED` mode).

### 2.4 `BlanketRun-Activity`
- **PK:** `scope` (constant `"GLOBAL"`)
- **SK:** `sortKey` (`${createdAt}#act-${uuid}`)
- **Attributes:** `id`, `eventType`, `entityType`, `entityId`, `createdAt`, `visibility` (`"PUBLIC_MVP"` | `"SCOPED"`), `ownerUserId?`, `needOwnerUserId?`, `stockOwnerUserId?`, `volunteerUserId?`, `metadata` (sanitized allowlisted fields; **no `location` or `address`**).
- **Supported `eventType` values (9):** `NEED_CREATED`, `NEED_UPDATED`, `NEED_CLOSED`, `STOCK_ADDED`, `STOCK_UPDATED`, `CLAIM_CREATED`, `CLAIM_CANCELLED`, `CLAIM_PICKED_UP`, `CLAIM_DELIVERED`.
- **Access patterns:** `Query` descending (`ScanIndexForward: false`) bounded to 10 pages per HTTP request with opaque cursor pagination; internal ownership keys are stripped before returning to callers.

### 2.5 `BlanketRun-Notifications`
- **PK:** `recipientKey` (`USER:<sub>`, `ROLE:ALL_VOLUNTEERS`, or legacy demo `ROLE:<TYPE>:<slug>`)
- **SK:** `sortKey` — two record shapes coexist cleanly:
  1. Notification record: `${createdAt}#notif-${sha256(eventId:recipientKey).slice(0,24)}`
  2. Per-user broadcast read receipt: `READ#${notificationId}` (`recordType: "BROADCAST_READ"`, `notificationId`, `readAt`)
- **Why `#sortKey < "READ"`:** Under UTF-8 lexicographic ordering, ISO-8601 timestamps (`"2026-..."`) sort strictly before `"READ#..."`. Personal notification queries use `KeyConditionExpression: "#recipientKey = :pk AND #sortKey < :upper"` (`"READ"`) so receipts never crowd out notifications under `ScanIndexForward: false`.
- **Attributes (notification):** `id`, `eventId`, `eventType`, `entityType`, `entityId`, `title`, `message`, `isRead`, `readAt?`, `identityVerified`, `createdAt`.

### 2.6 `BlanketRun-NotificationPreferences`
- **PK:** `userId` (Cognito `sub`)
- **Attributes:** `email` (never returned unmasked), `emailVerifiedSource`, `emailEnabled`, `categories` (subset of `["URGENT_NEED", "STOCK_SHORTAGE"]`), `consentGiven`, `consentAt?`, `subscriptionArn?` (never returned via API), `subscriptionStatus` (`"NONE" | "PENDING_CONFIRMATION" | "CONFIRMED" | "UNSUBSCRIBED"`), `updatedAt`.

---

## 3. Transactional Invariants

All multi-record mutations use DynamoDB `TransactWriteCommand`:

1. **Non-negative inventory:** `availableQuantity >= 0` and `availableQuantity <= quantity`.
2. **Need accounting bounds:** `0 <= deliveredQuantity <= allocatedQuantity <= quantity` and `remainingQuantity = quantity - allocatedQuantity`.
3. **Closed needs:** Claim creation checks `attribute_not_exists(#isClosed) OR #isClosed = :false` inside the transaction, blocking concurrent claims against closed needs.
4. **Existing claims after closure:** Closing a need does **not** cancel existing claims; they remain valid for pickup, delivery, or cancellation. Cancelling restores quantities without reopening the need.
5. **Cancellation restores atomically:** `CLAIMED → CANCELLED` executes a 4-item transaction restoring `availableQuantity`, decreasing `allocatedQuantity`, increasing `remainingQuantity`, and writing `CLAIM_CANCELLED`. `deliveredQuantity` is untouched.
6. **Delivery does not restore stock:** `PICKED_UP → DELIVERED` executes a 3-item transaction using DynamoDB `ADD #deliveredQuantity :qty` and writing `CLAIM_DELIVERED`. `availableQuantity` stays decremented.
7. **Atomic activity recording:** Every business mutation (`POST/PATCH /needs`, `POST/PATCH /stock`, `POST/PATCH /claims`) writes its activity event in the **same transaction** — no activity event is recorded for a failed mutation.
8. **Legacy records:** Records created before Phase 15 lack `ownerUserId`/`volunteerUserId`. They are preserved intact, remain readable (with redacted location), open legacy needs remain claimable by authenticated volunteers, and mutations require `ADMIN`.

---

## 4. Worked Claim Lifecycle Example

Starting state:
- **Need (`need-1`):** `quantity = 40`, `allocatedQuantity = 0`, `remainingQuantity = 40`, `deliveredQuantity = 0`, derived status `OPEN`.
- **Stock (`stock-1`):** `quantity = 30`, `availableQuantity = 30`.

| Step | Action | Need (`qty / alloc / rem / deliv`) | Derived Status | Stock (`qty / avail`) | Claim Status |
|---|---|---|---|---|---|
| 0 | Initial state | `40 / 0 / 40 / 0` | `OPEN` | `30 / 30` | — |
| 1 | Volunteer claims **10** (`claim-1`) | `40 / 10 / 30 / 0` | `PARTIALLY_RESERVED` | `30 / 20` | `CLAIMED` |
| 2 | Volunteer picks up `claim-1` | `40 / 10 / 30 / 0` | `PARTIALLY_RESERVED` | `30 / 20` | `PICKED_UP` |
| 3 | Volunteer delivers `claim-1` | `40 / 10 / 30 / 10` | `PARTIALLY_RESERVED` | `30 / 20` | `DELIVERED` |
| 4 | Second volunteer claims **5** (`claim-2`) | `40 / 15 / 25 / 10` | `PARTIALLY_RESERVED` | `30 / 15` | `CLAIMED` |
| 5 | Second volunteer cancels `claim-2` | `40 / 10 / 30 / 10` | `PARTIALLY_RESERVED` | `30 / 20` | `CANCELLED` |

At every single step:
- `remainingQuantity === quantity - allocatedQuantity`
- `0 <= deliveredQuantity <= allocatedQuantity <= quantity`
- `0 <= availableQuantity <= quantity`
- Cancelled `claim-2` contributes `0` to reserved and `0` to delivered totals.
