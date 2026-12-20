# Blanket Run — 3-Minute Demo Script

**Target Duration:** `2:45` (under the 3-minute limit, with a 15-second buffer)  
**Narrative:** One complete winter-relief delivery — from an urgent shelter request through deterministic matching, atomic reservation, pickup, delivery, alerts, and impact analytics.

> [!CAUTION]
> Before recording or presenting, **never expose** demo passwords, OAuth codes, access tokens, AWS account IDs, or private inbox addresses on screen. Close any AWS Console tabs or developer tools showing network authorization headers.

---

## Preparation Checklist

- [ ] Open the live app (`https://blanket-run-z33xul.amplify.app`) in a clean browser window.
- [ ] **Disable browser ad blockers / privacy extensions** for the app domain so the `/analytics/impact` request is not blocked.
- [ ] Prepare three separate browser profiles (or incognito windows) already signed in via Amazon Cognito Managed Login:
  - **Window 1 — `SHELTER` account** (e.g., *Hope Shelter*).
  - **Window 2 — `COLLECTION` account** (e.g., *Community Centre*).
  - **Window 3 — `VOLUNTEER` account** (for claiming, pickup, and delivery).
- [ ] *(Optional backup)* Pre-create one extra `BLANKETS` stock record at *North Relief Hub* (`20` blankets) so multi-source recommendations look rich on screen.
- [ ] Confirm one volunteer/public email inbox is subscribed and confirmed on the `BlanketRun-Alerts` SNS topic (with `NEED_URGENT` enabled) and keep that inbox tab ready off-screen.
- [ ] Keep [`docs/assets/architecture.svg`](assets/architecture.svg) open in a final tab for the brief closing architecture flash.
- [ ] Keep zoom at 100%–110% and clear unrelated browser bookmarks/tabs.

---

## Timed Walkthrough (`0:00 – 2:45`)

### `0:00 – 0:20` · Opening & Problem
- **Screen:** Start on the Blanket Run landing / signed-in dashboard view (`Window 1 — SHELTER`).
- **Narration:**
  > "During winter relief drives, shelters run short of essentials like blankets while nearby collection points have surplus sitting uncoordinated. Spreadsheets and group chats cause double-claiming, stale inventory, and deliveries that aren't tracked. Blanket Run connects shelters, collection points, and volunteers on AWS — ensuring every unit is reserved atomically and tracked from request to verified delivery."
- **Transition:** Navigate directly to the Shelter dashboard form.

### `0:20 – 0:45` · Step 1: Shelter Creates an Urgent Need
- **Screen:** `Window 1 — SHELTER`.
- **Actions:**
  1. Create a new need: `Shelter: Hope Shelter`, `Item: BLANKETS`, `Quantity: 40`, `Urgency: HIGH`.
  2. Add city/locality (optional coordinates) and submit.
  3. Point out the initial derived status: `OPEN`, `Allocated: 0`, `Remaining: 40`, `Delivered: 0`.
- **Narration:**
  > "Hope Shelter posts an urgent request for 40 blankets. Behind the scenes, Cognito verifies the shelter role, DynamoDB records the need alongside an atomic activity event, and — because this is high urgency — publishes a public alert to Amazon SNS."
- **Transition:** Switch to `Window 2 — COLLECTION`.

### `0:45 – 1:05` · Step 2: Collection Point Adds Stock
- **Screen:** `Window 2 — COLLECTION`.
- **Actions:**
  1. Add stock: `Collection Point: Community Centre`, `Item: BLANKETS`, `Quantity: 30`.
  2. Show the newly added inventory card showing `Available: 30`, `Reserved: 0`, and low-stock status badge.
- **Narration:**
  > "Community Centre logs 30 blankets available. Notice we keep exact facility details restricted to authorized roles — volunteers browsing public views see city-level context rather than exposing sensitive street addresses."
- **Transition:** Switch to `Window 3 — VOLUNTEER`.

### `1:05 – 1:30` · Step 3: Deterministic Matching & Atomic Claim
- **Screen:** `Window 3 — VOLUNTEER`.
- **Actions:**
  1. Point briefly to **Match Recommendations** and **Delivery Recommendations** showing *Hope Shelter* (`HIGH` urgency) matched with *Community Centre* (and *North Relief Hub* if pre-seeded).
  2. Highlight the explainable score breakdown (urgency, unmet demand, stock coverage, need age — deterministic rules, no black-box ML).
  3. Apply a match or open the claim form for `10` blankets from *Community Centre* → *Hope Shelter*.
  4. Submit the claim.
- **Narration:**
  > "Volunteers don't have to guess where to drive. Our deterministic matching engine ranks compatible stock — no ML guesswork, every score is explained. When I claim 10 blankets, a single DynamoDB transaction atomically reserves stock, allocates the shelter need, creates the claim, and writes an activity event. Two volunteers can never oversell the same blanket."
- **Transition:** Point to the newly created `CLAIMED` item in the volunteer's claim timeline.

### `1:30 – 1:55` · Step 4: Pickup & Delivery Lifecycle
- **Screen:** `Window 3 — VOLUNTEER`.
- **Actions:**
  1. Click **Mark Picked Up** (`CLAIMED` → `PICKED_UP`).
  2. Briefly note that while `CLAIMED`, a volunteer can also cancel to atomically restore stock and need allocation; once picked up, the next step is delivery.
  3. Click **Mark Delivered** (`PICKED_UP` → `DELIVERED`).
- **Narration:**
  > "Every claim moves through strict conditional transitions: Claimed, Picked Up, Delivered — or Cancelled to restore stock atomically. Marking Delivered atomically updates the claim and increments the shelter's delivered count, preventing accidental double-delivery."
- **Transition:** Switch back to `Window 1 — SHELTER` (briefly refresh if needed).

### `1:55 – 2:15` · Step 5: Updated Counts, Notifications & Activity
- **Screen:** `Window 1 — SHELTER` → Bell icon → Activity History → Impact Analytics.
- **Actions:**
  1. Show *Hope Shelter*: `Allocated: 10`, `Remaining: 30`, `Delivered: 10`, status `PARTIALLY_RESERVED` (not yet `FULFILLED` until all 40 are delivered!).
  2. Open the **Notification Bell** to show per-user in-app notifications.
  3. Flash the **Activity History** timeline and **Impact Analytics** dashboard (showing reserved vs delivered separated clearly, no fabricated "people helped" counts).
  4. *(Optional 3-second flash)* Briefly show the confirmed SNS email alert in the inbox tab if it arrived in time.
- **Narration:**
  > "Back on Hope Shelter's dashboard, 10 of 40 blankets are verified delivered — reserved and delivered stay strictly separated. In-app notifications, the immutable-style activity trail, SNS email alerts, and Impact Analytics all stay aligned with actual database state."
- **Transition:** Switch to the tab showing `docs/assets/architecture.svg`.

### `2:15 – 2:45` · Closing: AWS Architecture & Value
- **Screen:** [`docs/assets/architecture.svg`](assets/architecture.svg).
- **Narration:**
  > "Everything runs serverlessly on AWS in Mumbai: React and Vite on Amplify Hosting, Cognito Managed Login with PKCE and role-based groups, API Gateway HTTP API with a JWT authorizer, Lambda on Node.js 22, six on-demand DynamoDB tables with transactional consistency, and Amazon SNS for opt-in email alerts. Simple, auditable, low-cost winter-relief coordination built to prevent waste and double-allocation. Thank you!"

---

## Recovery Tips During Live Demo

| Situation | Quick Recovery |
|---|---|
| SNS email hasn't arrived yet | Mention email delivery is asynchronous and non-blocking (mutations never fail if SNS is delayed), and move straight to `ImpactAnalytics`. |
| `/analytics/impact` shows a request error | Confirm your ad blocker / privacy shield is disabled for `https://blanket-run-z33xul.amplify.app` and refresh. |
| Want to demonstrate cancellation without breaking the story | Either mention it verbally at `1:35`, or claim a separate 2-blanket test item and cancel it during Q&A. |
