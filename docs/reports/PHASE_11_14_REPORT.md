# COMBINED IMPLEMENTATION REPORT — PHASES 11–14

**Owner:** Aric (Person A)  
**Branch:** `aric` (HEAD: `1c7e1f6`)  
**Date:** 2026-12-19  
**Phases Covered:** Phase 11 (Location Support), Phase 12 (In-App Notifications), Phase 13 (Intelligent Need-Stock Matching), Phase 14 (Intelligent Delivery Recommendations)  
**Status:** Complete (updated with R11–14.1 through R11–14.5 review corrections) — awaiting final review before one combined commit and Phase 15 architectural review  
**AWS Deployment / Table Creation / IAM / Commit / Push:** None performed

---

## 1. Repository Synchronisation and Baseline

- **Current branch:** `aric`
- **HEAD commit:** `1c7e1f6 feat: implement low-stock intelligence and shortage insights API` (includes Phases 8 and 9; parent `93b147e` includes Phases 6 and 7; `f13846b` is the CORS `OPTIONS` fix).
- **Branches present:** `aric` (active), `main`, `mvp-integration`, plus remotes `origin/aditya`, `origin/aric`, `origin/main`, `origin/mvp-integration`.
- **Untracked local AWS deployment artifacts:** `backend-deploy/` and `backend-deployment.zip` were left untouched and uncommitted.
- **CORS fix preserved:** `backend/index.mjs` lines 101–113 still explicitly handle `OPTIONS` preflight returning HTTP `200` with `Access-Control-Allow-Origin: https://blanket-run-z33xul.amplify.app`, `Access-Control-Allow-Methods: GET, POST, PATCH, OPTIONS`, and `Access-Control-Allow-Headers: Content-Type`.
- **Staging area:** Empty. All Phase 10 and Phases 11–14 changes remain unstaged/untracked in the working tree for controlled review.
- **No separate Phase 11–14 reports created** — this is the single combined report as requested.

---

## 2. Phase 10 Correction Confirmation

Prior to running Phases 11–14, Phase 10 corrections **R10.1–R10.3** and `docs/reports/PHASE_10_REPORT.md` were inspected and confirmed:

- **Report heading typo check:** Line 1 of `docs/reports/PHASE_10_REPORT.md` reads `# PHASE 10 REPORT — Activity History` (the `HASE 10 REPORT` typo is not present on disk).
- **Section 16 present:** `docs/reports/PHASE_10_REPORT.md` lines 264–316 contain `## 16. ChatGPT Review Findings and Corrections` documenting:
  - **R10.1 (Post-Transaction Response Accuracy):** `readNeedAfterCommit` and `readStockAfterCommit` return `{ item, isEstimated }`. When a post-commit consistent read fails, the mutation still returns HTTP `200` with `isEstimated: true` and `refreshRecommended: true` rather than silently presenting stale quantities as authoritative.
  - **R10.2 (Transaction Error Classification):** Explicit `ACTIVITY_CONFLICT` (`409`) checks handle conditional failures on every activity `Put` item index across all 9 transactions. `ResourceNotFoundException` and `AccessDeniedException` bubble to HTTP `500 INTERNAL_ERROR`.
  - **R10.3 (Privacy and Bounded Pagination):** `sanitizeMetadata` strips ASCII control chars, trims strings, caps lengths (`100`/`128`), and allows only finite numbers and non-empty strings. `MAX_ACTIVITY_QUERY_PAGES = 10` bounds filtered query scans and returns a valid continuation `nextCursor`.
- **Note on Phase 10 separation:** Phase 10 files remain uncommitted in the same working tree alongside Phases 11–14. Before committing, files can be staged cleanly by phase (see Section 24).

---

## 3. Phase 11 — Location Support (A41–A46)

| Task | Description | Status | Implementation |
|---|---|---|---|
| A41 | Optional location schema for needs and stock | Complete | `backend/utils/location.mjs` (`address`, `city`, `postalCode`, `latitude`, `longitude`) |
| A42 | Coordinate range, pair, and length validation | Complete | `validateLocation()` (max 160/80/20 chars, control-char stripping, lat `[-90, 90]`, lng `[-180, 180]`, both-or-neither rule, rounded to 6 decimals) |
| A43 | Backwards compatibility with records lacking location | Complete | Missing `location` accepted everywhere; `locationsEqual(undefined, null) === true` |
| A44 | Extend existing create/edit endpoints (no duplicate routes) | Complete | `POST /needs`, `PATCH /needs/{id}`, `POST /stock`, `PATCH /stock/{id}` support optional `location` and `location: null` (`REMOVE #location`) |
| A45 | Preserve quantity invariants & atomic activity recording | Complete | Existing `TransactWriteCommand` conditions preserved; `address`/`location` deliberately **excluded** from `GLOBAL` activity metadata |
| A46 | Reusable frontend location inputs (forms only) | Complete | `LocationFields.jsx`, `LocationFields.css`, `locationFormUtils.js` integrated into `Shelter.jsx`, `Collection.jsx`, `NeedEditDialog.jsx`, `EditStockDialog.jsx` |

**Privacy note:** Form copy explicitly instructs users to enter public facility or locality details only and not private residential addresses. Activity feed events never store `location` or `address`.

**Dependency:** Location **display and discovery** on dashboards/lists is owned by Aditya (see Section 16).

---

## 4. Phase 12 — In-App Notifications (A47–A54)

| Task | Description | Status | Implementation |
|---|---|---|---|
| A47 | Notification schema and recipient model | Complete | `BlanketRun-Notifications` config in `backend/db.mjs`; PK `recipientKey`, SK `sortKey` (`${createdAt}#${id}`) |
| A48 | Generate notifications for key business events | Complete | `NEED_CREATED`, `NEED_CLOSED`, `CLAIM_CREATED`, `CLAIM_CANCELLED`, `CLAIM_PICKED_UP`, `CLAIM_DELIVERED` |
| A49 | Notification retrieval endpoint | Complete | `GET /notifications?recipientKey=...&limit=...&cursor=...&unreadOnly=...` |
| A50 | Unread notification count | Complete | Parallel paginated `Select: "COUNT"` query in `routes/notifications.mjs` (`LastEvaluatedKey` loop added during final review) |
| A51 | Mark-as-read functionality (idempotent) | Complete | `PATCH /notifications/{id}` with `{ recipientKey, createdAt, isRead: true }`; conditional update preserves original `readAt` |
| A52 | Bounded cursor pagination | Complete | `DEFAULT_NOTIFICATION_LIMIT = 25`, `MAX_NOTIFICATION_LIMIT = 100`, `MAX_NOTIFICATION_QUERY_PAGES = 10`, cursor pins `recipientKey` |
| A53 | Duplicate prevention | Complete | Deterministic SHA-256 ID `notif-${sha256(eventId:recipientKey).slice(0,24)}` + conditional `attribute_not_exists(#recipientKey) AND attribute_not_exists(#sortKey)` |
| A54 | Frontend API helpers (no notification UI) | Complete | `getNotifications` and `markNotificationRead` added to `frontend/src/services/api.js` |

**Feature flag:** Notification writes are gated behind `process.env.NOTIFICATIONS_ENABLED === "true"` so deploying code before creating `BlanketRun-Notifications` causes zero errors or warnings.

**Dependency:** In-app notification UI is owned by Aditya (see Section 16). AWS SNS external notifications are deferred to Phase 16.

---

## 5. Phase 13 — Intelligent Need-Stock Matching (A55.1–A55.10)

| Task | Description | Status | Implementation |
|---|---|---|---|
| A55.1 | Define matching eligibility rules | Complete | Reuses `isNeedClaimable()` and `getRemainingDemand()` from `backend/utils/inventoryIntelligence.mjs` |
| A55.2 | Match needs and stock by exact item code | Complete | `s.item === need.item` |
| A55.3 | Exclude closed and fulfilled needs | Complete | Handled by `isNeedClaimable()` (`!isClosed`, not `FULFILLED`, `remainingDemand > 0`) |
| A55.4 | Exclude unavailable stock | Complete | `availableQuantity > 0` filter |
| A55.5 | Calculate maximum feasible claim quantities | Complete | `Math.min(remainingToFill, virtualAvail)` |
| A55.6 | Rank compatible collection points | Complete | Full single-source coverage first, then largest virtual available pool, then `collectionPoint` name, then `stock.id` |
| A55.7 | Multi-source partial fulfillment without double-counting | Complete | Virtual pool (`Map`) decremented as recommendations are allocated across needs |
| A55.8 | Read-only recommendation API | Complete | `GET /recommendations/matches` supporting optional `needId` and `item` filters |
| A55.9 | Dedicated recommendation UI component | Complete | Standalone `MatchRecommendations.jsx` + `.css` (awaiting `Volunteer.jsx` mount) |
| A55.10 | Human-readable match explanations | Complete | Explains single-pickup full coverage vs. multi-pool combination |

---

## 6. Phase 14 — Intelligent Delivery Recommendations (A56.1–A56.10)

| Task | Description | Status | Implementation |
|---|---|---|---|
| A56.1 | Define delivery prioritisation criteria | Complete | `DELIVERY_SCORE_WEIGHTS` in `backend/utils/deliveryRecommendations.mjs` |
| A56.2 | Incorporate shelter urgency | Complete | `urgency` weight 35 (`HIGH=1.0`, `MEDIUM=0.6`, `LOW=0.25`) |
| A56.3 | Incorporate unmet demand | Complete | `unmetDemand` weight 20 (`remainingDemand / quantity`) |
| A56.4 | Incorporate available compatible stock coverage | Complete | `coverage` weight 15 (`suggestedQuantity / remainingDemand`) |
| A56.5 | Incorporate straight-line distance when valid | Complete | `proximity` weight 20 via Haversine (`STRAIGHT_LINE_HAVERSINE`), never fabricated |
| A56.6 | Incorporate need age | Complete | `age` weight 10 (linearly capped at 168 hours / 7 days) |
| A56.7 | Explainable priority-scoring algorithm | Complete | Normalized 0–100 score + `scoreBreakdown` + `reasons[]` |
| A56.8 | Read-only ranked recommendation API | Complete | `GET /recommendations/deliveries` supporting `item`, `lat`, `lng`, `limit` (1–50, default 10) |
| A56.9 | Dedicated recommendation UI component | Complete | Standalone `DeliveryRecommendations.jsx` + `.css` (awaiting `Volunteer.jsx` mount) |
| A56.10 | Graceful handling of missing coordinates | Complete | `distanceKm: null`, `proximity: null`, proportional weight redistribution across the remaining 80 points |

---

## 7. Files Created

### Backend (Phases 11–14)
- `backend/utils/location.mjs`
- `backend/utils/notifications.mjs`
- `backend/utils/matchingEngine.mjs`
- `backend/utils/deliveryRecommendations.mjs`
- `backend/routes/notifications.mjs`
- `backend/routes/recommendations.mjs`
- `backend/tests/location.test.mjs`
- `backend/tests/notifications.test.mjs`
- `backend/tests/recommendations.test.mjs`

### Frontend (Phases 11–14)
- `frontend/src/components/location/LocationFields.jsx`
- `frontend/src/components/location/LocationFields.css`
- `frontend/src/components/location/locationFormUtils.js`
- `frontend/src/components/recommendations/MatchRecommendations.jsx`
- `frontend/src/components/recommendations/MatchRecommendations.css`
- `frontend/src/components/recommendations/DeliveryRecommendations.jsx`
- `frontend/src/components/recommendations/DeliveryRecommendations.css`

### Docs
- `docs/reports/PHASE_11_14_REPORT.md` (this report)

*(Pre-existing uncommitted Phase 10 files also in working tree: `backend/utils/activity.mjs`, `backend/routes/activity.mjs`, `backend/tests/activity.test.mjs`, `docs/reports/PHASE_10_REPORT.md`.)*

---

## 8. Files Modified

*(Note: `git diff` reflects both uncommitted Phase 10 edits and Phases 11–14 edits.)*

- `backend/db.mjs` — Added `TABLES.NOTIFICATIONS` (Phase 12; Phase 10 added `TABLES.ACTIVITY`).
- `backend/index.mjs` — Registered `GET /notifications`, `PATCH /notifications/:id`, `GET /recommendations/matches`, `GET /recommendations/deliveries` (CORS `OPTIONS` preserved).
- `backend/routes/needs.mjs` — Optional `location` validation, create persistence, update/clear (`REMOVE #location`), no-op comparison (Phase 11); post-commit `emitNotificationsForActivityEvent` on `NEED_CREATED` and `NEED_CLOSED` (Phase 12).
- `backend/routes/stock.mjs` — Optional `location` validation, create persistence, update/clear (`REMOVE #location`), no-op comparison (Phase 11).
- `backend/routes/claims.mjs` — Post-commit `emitNotificationsForActivityEvent` on `CLAIM_CREATED`, `CLAIM_PICKED_UP`, `CLAIM_DELIVERED`, `CLAIM_CANCELLED` (Phase 12).
- `backend/tests/router.test.mjs` — Updated `TABLES` assertion to include `ACTIVITY` and `NOTIFICATIONS`.
- `frontend/src/components/needs/NeedEditDialog.jsx` — Integrated `LocationFields` (Phase 11).
- `frontend/src/components/stock/EditStockDialog.jsx` — Integrated `LocationFields` (Phase 11).
- `frontend/src/pages/Shelter.jsx` — Integrated `LocationFields` in create form (Phase 11).
- `frontend/src/pages/Collection.jsx` — Integrated `LocationFields` in create form (Phase 11).
- `frontend/src/services/api.js` — Added `getNotifications`, `markNotificationRead`, `getMatchRecommendations`, `getDeliveryRecommendations` (Phases 12–14).
- `frontend/tests/api.test.mjs` — Added URL/method/body assertions for all 4 new API helpers.

*(Also modified earlier by uncommitted Phase 10: `backend/tests/claims.test.mjs`, `backend/tests/needs.test.mjs`, `backend/tests/stock.test.mjs`.)*

---

## 9. Complete New and Modified API Contracts

### Modified: `POST /needs`, `PATCH /needs/{id}`, `POST /stock`, `PATCH /stock/{id}` (Phase 11)
Optional `location` object (or `null` on `PATCH` to remove existing location):
```json
{
  "location": {
    "address": "Community Hall, Civil Lines",
    "city": "Jaipur",
    "postalCode": "302006",
    "latitude": 26.9124,
    "longitude": 75.7873
  }
}
```
Validation errors (`400`): `INVALID_LOCATION`, `INVALID_LOCATION_FIELD`, `INCOMPLETE_COORDINATES`, `INVALID_COORDINATES`, `EMPTY_LOCATION`.

### New: `GET /notifications` (Phase 12)
Query parameters:
- `recipientKey` (required): `ROLE:ALL_VOLUNTEERS`, `ROLE:<TYPE>:<slug>`, or `USER:<id>`
- `limit` (optional): integer `1..100` (default `25`)
- `cursor` (optional): opaque base64url cursor (pinned to query `recipientKey`)
- `unreadOnly` (optional): `'true'` or `'false'`

Response (`200`):
```json
{
  "notifications": [
    {
      "id": "notif-...",
      "eventId": "act-...",
      "eventType": "CLAIM_CREATED",
      "entityType": "CLAIM",
      "entityId": "claim-...",
      "title": "Supplies Claimed: BLANKETS",
      "message": "Alex claimed 10 BLANKETS from Community Centre for Hope Shelter.",
      "isRead": false,
      "identityVerified": false,
      "createdAt": "2026-12-19T12:00:00.000Z"
    }
  ],
  "unreadCount": 1,
  "nextCursor": null,
  "identityNote": "Demo-level notifications: recipientKey is not securely authenticated until Phase 15 Cognito."
}
```

### New: `PATCH /notifications/{id}` (Phase 12)
Body:
```json
{
  "recipientKey": "ROLE:SHELTER:hope-shelter",
  "createdAt": "2026-12-19T12:00:00.000Z",
  "isRead": true
}
```
Returns `200` with the updated notification (idempotent: repeated calls preserve original `readAt`), `400` on invalid input/fields, or `404 NOTIFICATION_NOT_FOUND`.

### New: `GET /recommendations/matches` (Phase 13)
Query parameters: optional `needId`, optional `item` (`BLANKETS` | `JACKETS` | `FOOD` | `MEDICINE`).  
Response (`200`):
```json
{
  "recommendations": [
    {
      "needId": "need-...",
      "shelterName": "Hope Shelter",
      "item": "BLANKETS",
      "urgency": "HIGH",
      "remainingDemand": 30,
      "recommendedTotal": 30,
      "unmatchedDemand": 0,
      "fullyCovered": true,
      "matches": [
        {
          "stockId": "stock-...",
          "collectionPoint": "Hub A",
          "item": "BLANKETS",
          "availableQuantity": 30,
          "poolRemainingBeforeMatch": 30,
          "recommendedQuantity": 30,
          "coversFullRemaining": true,
          "explanation": "Covers the full demand (30 BLANKETS) from Hub A in one pickup."
        }
      ]
    }
  ],
  "advisoryNote": "Recommendations are advisory only and do not reserve stock. Claims are validated atomically by POST /claims.",
  "generatedAt": "2026-12-19T12:00:00.000Z"
}
```

### New: `GET /recommendations/deliveries` (Phase 14)
Query parameters: optional `item`, optional `limit` (`1..50`, default `10`), optional `lat` & `lng` (must be supplied together, valid ranges).  
Response (`200`):
```json
{
  "recommendations": [
    {
      "needId": "need-...",
      "shelterName": "Hope Shelter",
      "stockId": "stock-...",
      "collectionPoint": "Near Hub",
      "item": "FOOD",
      "urgency": "HIGH",
      "remainingDemand": 20,
      "availableQuantity": 20,
      "suggestedQuantity": 20,
      "priorityScore": 78.4,
      "scoreBreakdown": {
        "urgency": 35,
        "unmetDemand": 20,
        "coverage": 15,
        "age": 0.12,
        "proximity": 8.28
      },
      "distanceKm": 14.2,
      "pickupLegKm": 5.1,
      "deliveryLegKm": 9.1,
      "distanceType": "STRAIGHT_LINE_HAVERSINE",
      "distanceScope": "VOLUNTEER_TO_STOCK_TO_SHELTER",
      "needAgeHours": 2,
      "needCreatedAt": "2026-12-19T10:00:00.000Z",
      "reasons": ["..."]
    }
  ],
  "totalCandidates": 2,
  "weights": { "urgency": 35, "unmetDemand": 20, "coverage": 15, "age": 10, "proximity": 20 },
  "distanceDisclaimer": "When provided, distanceKm is great-circle straight-line Haversine distance, NOT road travel distance or travel time.",
  "advisoryNote": "Recommendations are advisory only and do not create claims. Use POST /claims to reserve supplies atomically.",
  "generatedAt": "2026-12-19T12:00:00.000Z"
}
```

---

## 10. Database Schema Changes

### Existing tables (additive optional attribute only)
- `BlanketRun-Needs`: optional `location` map (`address?`, `city?`, `postalCode?`, `latitude?`, `longitude?`). No migration required.
- `BlanketRun-Stock`: optional `location` map (`address?`, `city?`, `postalCode?`, `latitude?`, `longitude?`). No migration required.
- `BlanketRun-Claims`: unchanged.

### New planned table (NOT yet created in AWS)
- **`BlanketRun-Notifications`**
  - Billing: On-demand (`PAY_PER_REQUEST`)
  - Partition key: `recipientKey` (String)
  - Sort key: `sortKey` (String, `${createdAt}#${id}`)
  - GSIs: None required for MVP
  - Attributes: `id`, `eventId`, `eventType`, `entityType`, `entityId`, `title`, `message`, `isRead`, `readAt?`, `identityVerified` (`false`), `createdAt`

---

## 11. Notification Architecture and Reliability Guarantees

- **Trigger source:** Reuses the `activityEvent` object already constructed for Phase 10 atomic activity writes.
- **Execution point:** `emitNotificationsForActivityEvent()` is called **strictly after** `TransactWriteCommand` commits (never inside a failed path, never before commit).
- **Idempotency:** Deterministic `id = notif-${sha256(eventId:recipientKey).slice(0,24)}` plus conditional `attribute_not_exists` prevents duplicate rows on retries.
- **Failure isolation:** Uses `Promise.allSettled`. `ConditionalCheckFailedException` is treated as a benign duplicate; other write failures emit `console.warn` and **never** fail the HTTP mutation response.
- **Reliability limitation:** Because writes are post-commit best-effort (not in the same DynamoDB transaction), a transient DynamoDB outage or Lambda timeout right after commit can drop a notification while the business mutation and activity event remain committed. This is acceptable for demo-level in-app notifications; an outbox/DynamoDB Streams consumer can be considered later if strict guaranteed delivery is needed.
- **Feature gate:** Disabled by default unless `NOTIFICATIONS_ENABLED === "true"`.

---

## 12. Matching Algorithm and Examples

1. Initialize a virtual available pool (`Map<stockId, availableQuantity>`) containing only stock with `availableQuantity > 0`.
2. Filter needs with `isNeedClaimable()` (excludes closed, fulfilled, and zero-remaining needs), then optional `needId` / `item` filters.
3. Sort eligible needs by `urgency` (`HIGH` → `MEDIUM` → `LOW`), then oldest `createdAt`, then `id`.
4. For each need, loop while `remainingToFill > 0`:
   - Gather compatible stock with `virtualAvail > 0`.
   - Prefer single-source full coverage (`virtualAvail >= remainingToFill`), then largest `virtualAvail`, then `collectionPoint` name, then `id`.
   - Assign `min(remainingToFill, virtualAvail)`, decrement the virtual pool, append match + explanation.
5. **Example (verified in unit tests):**
   - Needs: `Hope` (`HIGH`, 30 BLANKETS), `Care` (`LOW`, 25 BLANKETS).
   - Stock: `Hub A` (30), `Hub B` (12), `Hub C` (10).
   - Output: `Hope` gets 30 from `Hub A` (full single-pickup coverage). `Care` cannot reuse `Hub A`, so it receives `Hub B` (12) + `Hub C` (10), leaving `unmatchedDemand: 3`.

---

## 13. Delivery Recommendation Scoring Formula and Examples

- **Base weights (sum = 100):**
  - `urgency`: `35` (`HIGH = 1.0`, `MEDIUM = 0.6`, `LOW = 0.25`)
  - `unmetDemand`: `20` (`min(1, remainingDemand / quantity)`)
  - `coverage`: `15` (`min(1, suggestedQuantity / remainingDemand)`)
  - `age`: `10` (`min(1, needAgeHours / 168)`)
  - `proximity`: `20` (`1 / (1 + distanceKm / 10)`)
- **Missing coordinates:** When straight-line distance cannot be computed (`distanceKm: null`), `proximity` is `null` and the remaining 4 weights are scaled by `100 / 80` (`1.25×`). Missing locations are **never** treated as `0 km`.
- **Distance scope:**
  - `VOLUNTEER_TO_STOCK_TO_SHELTER` when volunteer, stock, and shelter all have valid coordinates.
  - `STOCK_TO_SHELTER` when only stock and shelter have valid coordinates.
  - `null` otherwise.
- **Tie-breaking (deterministic):** `priorityScore` desc → urgency rank asc → `suggestedQuantity` desc → `needCreatedAt` asc → `needId` asc → `stockId` asc.
- **Disclaimer:** All distances are explicitly labeled `STRAIGHT_LINE_HAVERSINE` — not road distance or travel time.
- **Example (verified in unit tests):** Given `Hope` (FOOD, Delhi), `Near Hub` (close to volunteer & shelter) ranks above `Far Hub` with higher `priorityScore` and lower `distanceKm`. Without coordinates, `Hope` (`HIGH`, older, 100% unallocated) ranks above `Calm` (`LOW`, newer, 25% unallocated) with `distanceKm: null` and `scoreBreakdown.proximity: null`.

---

## 14. Frontend Components and Integration Status

| Component | Path | Status | Notes |
|---|---|---|---|
| `LocationFields` | `frontend/src/components/location/LocationFields.jsx` (+ `.css`, `locationFormUtils.js`) | **Integrated** | Mounted in `Shelter.jsx`, `Collection.jsx`, `NeedEditDialog.jsx`, `EditStockDialog.jsx` |
| `MatchRecommendations` | `frontend/src/components/recommendations/MatchRecommendations.jsx` (+ `.css`) | **Standalone (awaiting integration)** | Accepts `{ needId, item, onSelectMatch }`; not mounted in `Volunteer.jsx` to avoid conflicts with Aditya |
| `DeliveryRecommendations` | `frontend/src/components/recommendations/DeliveryRecommendations.jsx` (+ `.css`) | **Standalone (awaiting integration)** | Accepts `{ onSelectRecommendation }`; not mounted in `Volunteer.jsx` to avoid conflicts with Aditya |
| API helpers | `frontend/src/services/api.js` | **Integrated** | Exports `getNotifications`, `markNotificationRead`, `getMatchRecommendations`, `getDeliveryRecommendations` |

---

## 15. Merge-Conflict Assessment

- **Zero edits** to `frontend/src/pages/Volunteer.jsx`, `frontend/src/App.jsx`, or `frontend/src/App.css`.
- All new UI uses dedicated scoped CSS classes (`location-fields-*`, `match-recs-*`, `delivery-recs-*`).
- Low-risk additions to `Shelter.jsx`, `Collection.jsx`, `NeedEditDialog.jsx`, `EditStockDialog.jsx` add only optional `LocationFields` state and payload fields.
- Shared backend router `backend/index.mjs` only appended 4 new route entries without altering existing routes or the `OPTIONS` CORS handler.

---

## 16. Aditya's Pending Integration Dependencies

1. **Location display & discovery (Phase 11):** Read optional `location` (`address`, `city`, `postalCode`, `latitude`, `longitude`) on need and stock records and render safely as plain text (no private addresses assumed).
2. **Notification UI (Phase 12):** Consume `GET /notifications` (`recipientKey`, `limit`, `cursor`, `unreadOnly`) and `PATCH /notifications/{id}` via `api.js`; display the demo-level unauthenticated notice until Phase 15.
3. **`Volunteer.jsx` closed-need filter (carried over from Phase 7):** Exclude explicitly closed needs (`isClosed === true`) from claimable results while keeping existing claims on closed needs visible and actionable.
4. **Mandatory mount of recommendation panels (Phases 13–14 — awaiting frontend integration):** Mount `<MatchRecommendations onSelectMatch={...} />` and `<DeliveryRecommendations onSelectRecommendation={...} />` in `Volunteer.jsx` (see exact contract in Section 26, R11–14.4).

---

## 17. Actual Verification Commands and Results

*(All tests run locally with mocked DynamoDB / fetch — no live AWS calls executed.)*

| Command | Exit | Result |
|---|---|---|
| `npm --prefix backend test` | `0` | **104/104 passed** across **23 suites** (`990.4981ms`) — includes new `location.test.mjs`, `notifications.test.mjs`, `recommendations.test.mjs`, and updated `router.test.mjs` |
| `node --test frontend/tests/api.test.mjs` | `0` | **6/6 passed** (`126.2533ms`) — includes new assertions for `getNotifications`, `markNotificationRead`, `getMatchRecommendations`, `getDeliveryRecommendations` |
| `npm --prefix frontend run lint` | `0` | **0 errors, 0 warnings** (`eslint .`) |
| `npm --prefix frontend run build` | `0` | **Built cleanly in `185ms`** (`dist/assets/index-B3mA0bro.css 13.10 kB`, `dist/assets/index-CVhC-6Vt.js 263.11 kB`) |

**Code fix made during verification:** Updated `unreadCountPromise` in `backend/routes/notifications.mjs` to loop on `LastEvaluatedKey` so unread counts remain accurate if a recipient's notifications span more than 1 MB of DynamoDB query evaluation.

**Verification scope distinction:**
- **Locally verified (mocked):** All 104 backend tests, 6 frontend API tests, ESLint, Vite production build.
- **Live AWS verified:** None (prohibited for this batch).
- **Manual browser testing:** Deferred to Phase 19.

---

## 18. Consolidated AWS Resource Requirements

| Resource | Type | Status in AWS | Schema / Key Notes |
|---|---|---|---|
| `BlanketRun-Needs` | DynamoDB (on-demand) | Existing | PK `id` (S); optional `location` map added in Phase 11 |
| `BlanketRun-Stock` | DynamoDB (on-demand) | Existing | PK `id` (S); optional `location` map added in Phase 11 |
| `BlanketRun-Claims` | DynamoDB (on-demand) | Existing | PK `id` (S) |
| **`BlanketRun-Activity`** | DynamoDB (on-demand) | **NOT created yet** | PK `scope` (S), SK `sortKey` (S); no GSIs (Phase 10) |
| **`BlanketRun-Notifications`** | DynamoDB (on-demand) | **NOT created yet** | PK `recipientKey` (S), SK `sortKey` (S); no GSIs (Phase 12) |
| `BlanketRun-API` | Lambda (Node.js 22.x) | Existing (needs later update) | Do not deploy until `BlanketRun-Activity` exists |
| `BlanketRun-HTTP-API` (`pj4phbsn33`) | API Gateway HTTP API | Existing | Uses catch-all/explicit routing + CORS |
| Amplify frontend | AWS Amplify Hosting | Existing | Tracks `mvp-integration`; no change yet |

---

## 19. IAM and Environment Variable Requirements

### Environment Variables (Lambda `BlanketRun-API`)
- `AWS_REGION` (default `ap-south-1`)
- `NEEDS_TABLE` (default `BlanketRun-Needs`)
- `STOCK_TABLE` (default `BlanketRun-Stock`)
- `CLAIMS_TABLE` (default `BlanketRun-Claims`)
- `ACTIVITY_TABLE` (default `BlanketRun-Activity`)
- `NOTIFICATIONS_TABLE` (default `BlanketRun-Notifications`)
- `LOW_STOCK_THRESHOLD` (default `10`)
- `NOTIFICATIONS_ENABLED` — keep unset/`"false"` until `BlanketRun-Notifications` + IAM are live; then set to `"true"`.

### Additional Least-Privilege IAM Permissions (deferred)
- On `BlanketRun-Activity`: `dynamodb:PutItem`, `dynamodb:Query`
- On `BlanketRun-Notifications`: `dynamodb:PutItem`, `dynamodb:GetItem`, `dynamodb:UpdateItem`, `dynamodb:Query`
- *(Existing tables already require `GetItem`, `PutItem`, `UpdateItem`, `Scan`.)*

---

## 20. Required Deployment Order

1. Create DynamoDB table `BlanketRun-Activity` (`scope` S PK, `sortKey` S SK, on-demand).
2. Create DynamoDB table `BlanketRun-Notifications` (`recipientKey` S PK, `sortKey` S SK, on-demand).
3. Attach least-privilege IAM permissions for both tables to the `BlanketRun-API` execution role.
4. Deploy updated `BlanketRun-API` Lambda code (Phase 10 atomic activity writes require `BlanketRun-Activity` to exist first).
5. Set `NOTIFICATIONS_ENABLED=true` on `BlanketRun-API` (optional until ready to enable writes).
6. Smoke-test `/health`, `/needs`, `/stock`, `/claims`, `/insights/shortages`, `/activity`, `/notifications`, `/recommendations/matches`, `/recommendations/deliveries`, and `OPTIONS` preflight.
7. Merge to `mvp-integration` only when Aditya's features are ready so Amplify redeploys the integrated frontend.

---

## 21. Security Limitations

- **Demo-level unauthenticated access:** Both `GLOBAL` activity events and `recipientKey`-scoped notifications are **not** securely isolated per user until Phase 15 (Amazon Cognito + API Gateway JWT authorization + backend ownership checks).
- **Untrusted display strings:** User-entered names, addresses, titles, and messages must be rendered as escaped plain text (never raw HTML / `dangerouslySetInnerHTML`).
- **Location privacy:** Users are warned not to enter private residential addresses; facility/locality locations are not copied into the `GLOBAL` activity feed.
- **No rate limiting / WAF** yet on recommendation endpoints (which perform full table scans on `Needs` and `Stock`).

---

## 22. Architectural Decisions and Assumptions

1. Reused `inventoryIntelligence.mjs` (`isNeedClaimable`, `getRemainingDemand`) across Phases 9, 13, and 14 for single-source-of-truth eligibility rules.
2. Kept `BlanketRun-Notifications` writes post-commit best-effort behind `NOTIFICATIONS_ENABLED` to guarantee zero impact on transactional integrity and safe phased deployment.
3. Used deterministic virtual stock pool allocation in Phase 13 so a single multi-need plan never double-recommends the same units.
4. Redistributed the 20-point proximity weight proportionally when coordinates are missing in Phase 14 so records without coordinates remain fairly ranked instead of receiving fabricated `0 km`.
5. Kept `Volunteer.jsx` untouched and delivered recommendation UIs as standalone callback-driven components to prevent merge conflicts with Aditya.
6. Local test runtime is Node.js `v24.12.0` (Lambda target is Node.js `22.x`; no Node 24-only APIs used).

---

## 23. Incomplete Tasks and Blockers

- **Standalone awaiting mount:** `MatchRecommendations.jsx` and `DeliveryRecommendations.jsx` await minimal integration into `Volunteer.jsx` once coordinated with Aditya.
- **Deferred to Aditya:** Location display/discovery UI, notification bell/panel UI, and `Volunteer.jsx` closed-need filter.
- **Deferred to deployment phase:** Creation of `BlanketRun-Activity` and `BlanketRun-Notifications`, IAM updates, and Lambda/Amplify deployment.
- **No blockers** for completing review of Phases 11–14.

---

## 24. Final Git Status

- **Branch:** `aric` (HEAD: `1c7e1f6`)
- **Modified tracked files (15):** `backend/db.mjs`, `backend/index.mjs`, `backend/routes/claims.mjs`, `backend/routes/needs.mjs`, `backend/routes/stock.mjs`, `backend/tests/claims.test.mjs`, `backend/tests/needs.test.mjs`, `backend/tests/router.test.mjs`, `backend/tests/stock.test.mjs`, `frontend/src/components/needs/NeedEditDialog.jsx`, `frontend/src/components/stock/EditStockDialog.jsx`, `frontend/src/pages/Collection.jsx`, `frontend/src/pages/Shelter.jsx`, `frontend/src/services/api.js`, `frontend/tests/api.test.mjs`.
- **Untracked new files/dirs:** `backend/routes/activity.mjs`, `backend/routes/notifications.mjs`, `backend/routes/recommendations.mjs`, `backend/tests/activity.test.mjs`, `backend/tests/location.test.mjs`, `backend/tests/notifications.test.mjs`, `backend/tests/recommendations.test.mjs`, `backend/utils/activity.mjs`, `backend/utils/deliveryRecommendations.mjs`, `backend/utils/location.mjs`, `backend/utils/matchingEngine.mjs`, `backend/utils/notifications.mjs`, `docs/reports/PHASE_10_REPORT.md`, `docs/reports/PHASE_11_14_REPORT.md`, `frontend/src/components/location/`, `frontend/src/components/recommendations/`.
- **Preserved untouched untracked artifacts:** `backend-deploy/`, `backend-deployment.zip`.
- **Staged files:** None. **Commits/pushes/deploys:** None.

---

## 25. Next Phase

**Phase 15 — Amazon Cognito Authentication and Authorization** (requires a **separate architectural review and explicit approval** before implementation, as it affects authentication, API Gateway JWT authorization, record ownership, migration of existing MVP records, and all dashboards).

---

**STOP: Do not commit, push, merge, deploy, create AWS resources, or start Phase 15 until ChatGPT reviews and explicitly approves these corrections.**

---

## 26. ChatGPT Review Findings and Corrections

*(Phase 10 approved. Phases 11–14 conditionally approved; this section documents the targeted correction pass for R11–14.1 through R11–14.5.)*

### R11–14.1 — Notification Feature Flag

- **Original issue:** `emitNotificationsForActivityEvent()` checked `process.env.NOTIFICATIONS_ENABLED === "true"`, but `GET /notifications` and `PATCH /notifications/{id}` did not, so calling them when notifications are disabled would hit an unprovisioned `BlanketRun-Notifications` table.
- **Exact correction:**
  - Exported `isNotificationsEnabled()` in `backend/utils/notifications.mjs` and reused it in `emitNotificationsForActivityEvent`, `listNotifications`, and `markNotificationRead`.
  - **`GET /notifications` when disabled** (zero DynamoDB calls): returns HTTP `200` with:
    ```json
    {
      "notifications": [],
      "unreadCount": 0,
      "unreadCountIsExact": true,
      "nextCursor": null,
      "notificationsEnabled": false,
      "disabledReason": "In-app notifications are currently disabled (NOTIFICATIONS_ENABLED is not 'true').",
      "identityNote": "Demo-level notifications: recipientKey is not securely authenticated until Phase 15 Cognito."
    }
    ```
  - **`GET /notifications` when enabled:** now also includes `"notificationsEnabled": true` so the frontend can reliably distinguish enabled empty state from disabled state.
  - **`PATCH /notifications/{id}` when disabled** (zero DynamoDB calls): returns HTTP `503` with `{ "error": { "code": "NOTIFICATIONS_DISABLED", "message": "In-app notifications are currently disabled (NOTIFICATIONS_ENABLED is not 'true')." } }` via `errorResponse(503, ...)`, allowing the frontend to distinguish disabled state from `404` or `500` infrastructure errors.
- **Files modified:** `backend/utils/notifications.mjs`, `backend/routes/notifications.mjs`, `backend/tests/notifications.test.mjs`.

### R11–14.2 — Bounded Unread Count

- **Original issue:** The `unreadCountPromise` `Select: "COUNT"` loop paginated on `LastEvaluatedKey` with no upper bound on DynamoDB query requests per HTTP call.
- **Exact correction:**
  - Bounded the unread-count loop in `backend/routes/notifications.mjs` to `MAX_NOTIFICATION_QUERY_PAGES` (`10` query requests per HTTP call).
  - Returned both `unreadCount` (integer counted within the bound) and `unreadCountIsExact` (`true` when `LastEvaluatedKey` is absent, `false` when capped).
  - **Contract for Aditya:** Display exact number when `unreadCountIsExact === true`; display `"${unreadCount}+"` (or a capped badge) when `unreadCountIsExact === false`.
  - No new DynamoDB table, GSI, or distributed counter was introduced.
- **Files modified:** `backend/routes/notifications.mjs`, `backend/tests/notifications.test.mjs`.

### R11–14.3 — Delivery Recommendation Scoring

- **Original issue:** Proportional rescaling of the 4 non-distance weights (`100 / 80 = 1.25×`) when coordinates were missing could inflate missing-coordinate candidates above identical candidates with real distances. Mixing `VOLUNTEER_TO_STOCK_TO_SHELTER` (2-leg) and `STOCK_TO_SHELTER` (1-leg) distances would also be non-comparable.
- **Exact correction:**
  - Removed the `NON_DISTANCE_WEIGHT_SUM` rescaling entirely.
  - Enforced **one comparable distance scope per response** (`comparisonScope`: `"VOLUNTEER_TO_STOCK_TO_SHELTER"` if any candidate has all 3 valid coordinates; else `"STOCK_TO_SHELTER"` if any candidate has stock + shelter coordinates; else `"NONE"`).
  - Candidates matching `comparisonScope` receive `proximitySource: "MEASURED_HAVERSINE"`, `distanceUsedInScore: true`, and `proximity = 20 * (1 / (1 + distanceKm / 10))`.
  - Candidates with missing coordinates or a non-comparable scope receive `distanceUsedInScore: false`, `proximitySource: "NEUTRAL_FALLBACK"`, and a fixed **neutral fallback of `10.0 / 20`** (`NEUTRAL_PROXIMITY_NORM = 0.5`, equivalent to the 10 km reference decay point) without altering `urgency`, `unmetDemand`, `coverage`, or `age` weights.
  - Added `comparisonScope` and `neutralProximityScore: 10` to the top-level API response. No distances are fabricated (`distanceKm` remains `null` when unavailable).
  - Added focused unit tests for neutral fallback, mixed `VOLUNTEER_TO_STOCK_TO_SHELTER` vs missing coordinates, and mixed `STOCK_TO_SHELTER` vs missing coordinates.
- **Files modified:** `backend/utils/deliveryRecommendations.mjs`, `backend/tests/recommendations.test.mjs`.

### R11–14.4 — Mandatory Recommendation Integration (`Volunteer.jsx`)

- **Status:** **Awaiting frontend integration** (`Volunteer.jsx` remains untouched until coordinated with Aditya).
- **Classification update:** Mounting `MatchRecommendations` and `DeliveryRecommendations` is a **mandatory integration task** (not optional).
- **Exact imports, props, callbacks, and claim-form wiring for `frontend/src/pages/Volunteer.jsx`:**
  ```jsx
  import DeliveryRecommendations from '../components/recommendations/DeliveryRecommendations'
  import MatchRecommendations from '../components/recommendations/MatchRecommendations'

  // Existing Volunteer.jsx state setters:
  // setSelectedNeedId, setSelectedStockId, setQuantity, showMessage
  function handleApplyRecommendation({ needId, stockId, quantity: suggestedQty }) {
    setSelectedNeedId(needId)
    setSelectedStockId(stockId)
    setQuantity(String(suggestedQty))
    showMessage('Recommendation loaded into the claim form. Review and submit to reserve atomically.', 'success')
  }

  // Render inside Volunteer dashboard (above or beside the claim form):
  <MatchRecommendations
    needId={selectedNeedId || undefined}
    onSelectMatch={handleApplyRecommendation}
  />
  <DeliveryRecommendations
    onSelectRecommendation={handleApplyRecommendation}
  />
  ```
- **Component contracts:**
  - `MatchRecommendations` (`frontend/src/components/recommendations/MatchRecommendations.jsx`): props `{ needId?: string, item?: string, onSelectMatch?: ({ needId, stockId, quantity }) => void }`.
  - `DeliveryRecommendations` (`frontend/src/components/recommendations/DeliveryRecommendations.jsx`): props `{ onSelectRecommendation?: ({ needId, stockId, quantity }) => void }`.
- **Remaining dependency in `Volunteer.jsx`:** Must also apply the carried-over Phase 7 closed-need filter (`need.isClosed !== true`) and confirm both recommendation panels pre-fill the claim form without bypassing backend validation.

### R11–14.5 — Privacy Review and Phase 15 Authorization Plan

- **Verified code state:**
  - `backend/utils/activity.mjs` `ALLOWED_METADATA_KEYS` contains **no** `location`, `address`, `city`, `postalCode`, `latitude`, or `longitude` keys; `location` cannot enter `BlanketRun-Activity`.
  - `backend/utils/notifications.mjs` `buildRecipientsAndCopy()` reads only `item`, `quantity`, `shelterName`, `collectionPoint`, `reportedActorName`, and `urgency`; `location` cannot enter `BlanketRun-Notifications`.
  - `LocationFields.jsx` explicitly instructs users to enter public facility/locality details only and not private residential addresses.
- **Explicit limitation acknowledged:** Character/length sanitization cannot guarantee that free-text user-entered labels (`shelterName`, `collectionPoint`, `reportedActorName`, `address`) contain no sensitive or personal information. Users could still type phone numbers or residential details into a text input.
- **Phase 15 (Cognito) authorization plan must account for:**
  1. **Location visibility:** Restrict full street-level `location.address` / exact coordinates to authenticated authorized roles (e.g., assigned volunteer after claim creation or verified facility roles); expose coarse locality (`city`) where appropriate for unauthenticated/discovery views.
  2. **Activity visibility:** Replace public `GLOBAL` feed access with authenticated role/ownership-scoped views (or redacted public summary without actor names).
  3. **Notification isolation:** Derive `recipientKey` server-side from verified Cognito `sub` / role claims (`USER:<sub>`, verified group membership) instead of trusting query/body `recipientKey`. Block cross-user reads and mark-as-read operations.

### Git Plan

- Phase 10 and Phases 11–14 modify overlapping files and remain uncommitted with an empty staging area.
- Per review instruction, **no attempt will be made to split them into separate commits**; a single combined commit will be created after final approval.
- No staging, commits, pushes, merges, or AWS deployments were performed.

### Verification Results (Post-Correction, Local Mocked Only)

| Command | Exit | Result |
|---|---|---|
| `npm --prefix backend test` | `0` | **107/107 passed** across **23 suites** (`1271.3566ms`) |
| `node --test frontend/tests/api.test.mjs` | `0` | **6/6 passed** (`210.8452ms`) |
| `npm --prefix frontend run lint` | `0` | **0 errors, 0 warnings** (`eslint .`) |
| `npm --prefix frontend run build` | `0` | **Built cleanly in `254ms`** (`dist/assets/index-B3mA0bro.css 13.10 kB`, `dist/assets/index-CVhC-6Vt.js 263.11 kB`) |

### Remaining Integration Dependencies

1. **Mandatory (`Volunteer.jsx`):** Mount `MatchRecommendations` and `DeliveryRecommendations` via `handleApplyRecommendation`, plus apply Phase 7 `isClosed !== true` filter on claimable needs.
2. **Aditya's assigned UIs:** Location display/discovery UI and notification bell/panel UI (respecting `notificationsEnabled` and `unreadCountIsExact`).
3. **Deferred AWS setup:** Create `BlanketRun-Activity` and `BlanketRun-Notifications`, attach IAM permissions, deploy Lambda, then enable `NOTIFICATIONS_ENABLED=true`.
4. **Next phase:** Phase 15 (Amazon Cognito Authentication and Authorization) — **not started**; requires separate architectural review.
