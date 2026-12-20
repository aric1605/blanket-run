# Blanket Run — Hackathon Submission

## Project Title
**Blanket Run**

## One-Line Description
A winter-relief coordination platform connecting shelters, collection points, and volunteers with atomic inventory reservation, deterministic supply matching, and role-based AWS cloud security.

## Links
- **Live Application:** https://blanket-run-z33xul.amplify.app
- **GitHub Repository:** https://github.com/aric1605/blanket-run

---

## The Problem
During cold-weather emergencies, relief coordination between shelters, donation collection points, and volunteers often happens over fragmented spreadsheets and group chats. That leads to three recurring failures:
1. **Double-reservation and overselling:** Two volunteers head to pick up the same blankets because inventory isn't reserved atomically.
2. **Confusion between promised and delivered aid:** Pledged supplies are mistaken for delivered supplies, hiding real shortages.
3. **Wasted volunteer trips:** Volunteers lack clear visibility into urgent unmet needs and compatible available stock.

## Target Users
- **Shelters (`SHELTER`):** Request supplies (`BLANKETS`, `JACKETS`, `FOOD`, `MEDICINE`), set urgency, track reserved vs. delivered progress, and close needs no longer accepting claims.
- **Collection Points (`COLLECTION`):** Record available inventory, adjust quantities without disturbing existing reservations, and monitor low-stock alerts.
- **Volunteers (`VOLUNTEER`):** Discover eligible open needs, review deterministic matches and delivery priorities, claim supplies, record pickup and delivery, or cancel unclaimed pickups.
- **Administrators (`ADMIN`):** Manage legacy unowned records and inspect global activity and impact metrics.

## Our Solution & How It Works
Blanket Run replaces fragmented coordination with a single role-aware web platform backed by AWS serverless services:
1. A shelter creates a requirement with item, quantity, urgency, and optional facility location.
2. A collection point lists available stock.
3. A volunteer browses filtered open needs or opens the deterministic **Match Recommendations** and **Delivery Recommendations** panels.
4. Claiming supplies executes an atomic DynamoDB transaction that reserves stock, allocates the need, creates the claim, and records an activity event — all or nothing.
5. Volunteers mark `PICKED_UP` and then `DELIVERED` (atomically incrementing the shelter's delivered count), or `CANCELLED` before pickup (atomically restoring stock and unallocating the need).
6. In-app notifications keep involved parties informed, opt-in SNS email alerts broadcast public urgent-need and shortage notices, and **Impact Analytics** tracks real delivered units without unverified "people helped" estimates.

## Key Innovations & Technical Achievements
- **Atomic inventory reservation & safe cancellation:** Multi-item DynamoDB `TransactWriteCommand` transactions prevent concurrent overselling, block claims on concurrently closed needs, prevent double-delivery increments, and restore stock atomically on cancellation.
- **Honest accounting semantics:** Explicitly separates `reserved` (`CLAIMED` + `PICKED_UP`), `delivered` (`DELIVERED`), `cancelled`, and `closed-unfulfilled` states — and keeps item categories distinct.
- **Deterministic supply-demand matching:** A virtual stock pool allocates compatible inventory across multiple needs without double-recommending units, preferring single-source full coverage before multi-source partial fills. *(Pure deterministic algorithms — no ML or generative AI.)*
- **Explainable delivery prioritisation:** Normalized `0–100` scoring across urgency, unmet demand, stock coverage, need age, and straight-line Haversine distance (when valid and authorized), using a fixed neutral fallback when coordinates are unavailable so missing locations are never fabricated as `0 km`.
- **Role-based authorization & privacy:** Cognito Managed Login with PKCE `S256`, fail-closed JWT verification, conditional DynamoDB ownership guards, pre-redacted anti-oracle recommendations, per-user broadcast notification read receipts, and Cognito-verified SNS email subscriptions.

## AWS Services Used
- **AWS Amplify Hosting:** Static React/Vite SPA deployment from `mvp-integration`.
- **Amazon Cognito:** User Pool, Managed Login, OAuth PKCE `S256`, groups, and UserInfo verified email lookup.
- **Amazon API Gateway (HTTP API v2.0):** Routing, CORS, and JWT Authorizer enforcement on protected routes.
- **AWS Lambda (Node.js 22.x):** `BlanketRun-API` backend (21 REST routes) and `BlanketRun-PostConfirmation` sign-up trigger (`VOLUNTEER` role only).
- **Amazon DynamoDB:** Six on-demand tables with transactional writes across needs, stock, claims, activity, notifications, and preferences.
- **Amazon SNS:** Opt-in public email alerts (`URGENT_NEED`, `STOCK_SHORTAGE`) controlled by per-subscription `FilterPolicy`.

## Technical Challenges Solved
- **Race conditions during simultaneous claims:** Solved via conditional DynamoDB transactions rather than independent read-then-write updates.
- **Independent broadcast read states without extra tables:** Solved by storing per-user `READ#<id>` receipts under `USER:<sub>` and filtering personal queries with `#sortKey < "READ"`.
- **Coordinate inference prevention:** Solved by pre-redacting unauthorized locations *before* running Haversine distance calculations in recommendation endpoints.
- **Browser OAuth refresh concurrency:** Solved with single-flight `inFlightRefresh` deduplication and a monotonic `sessionEpoch` guard against delayed post-logout restores.
- **Safe branch integration:** Merged two developers' parallel work (`aric` Phases 6–17 and `aditya` Sprints 1–7) while resolving shared UI/API conflicts and preserving all invariants.

## What We Learned
- Transactional conditional expressions eliminate whole classes of concurrency bugs that frontend validation can never catch.
- Keeping feature flags (`AUTH_MODE`, `NOTIFICATIONS_ENABLED`, `SNS_ENABLED`) explicit makes incremental cloud cutover safe and predictable.
- Clear accounting terminology (`Need Fulfillment Rate`, `Stock Utilisation (Reserved + Delivered)`, no invented people-helped numbers) builds real trust with relief coordinators.

## Verification Status
- **Automated (mocked, local):** `129/129` backend tests and `11/11` frontend tests passed, `0` ESLint errors/warnings, and a clean Vite production build.
- **Live AWS verification (Aric & Aditya):** Both developers have completed manual live end-to-end testing on the deployed application, confirming authentication, shelter management, inventory management, volunteer workflows, recommendations, impact analytics, in-app notifications, and SNS email notifications. See [TESTING.md](TESTING.md) for details.

## Current Limitations
- Browser ad blockers may block `/analytics/impact` due to the `/analytics` URL path segment; disabling the blocker for Blanket Run resolves the observed issue.
- List/analytics/recommendation endpoints use DynamoDB scans suited for hackathon scale rather than GSIs/rollups.
- Personal claim emails are intentionally deferred from the shared SNS topic for privacy; claim notifications remain available in-app.
- Hackathon prototype — not formally security-audited or load-tested.

## Future Scope
- DynamoDB GSIs and pre-aggregated analytics rollups for larger datasets.
- Dedicated per-recipient email delivery (e.g., Amazon SES) for personal claim updates.
- Rename `/analytics/impact` (or offer an alias) to avoid ad-blocker false positives.
- Optional AWS WAF rate limiting and automated end-to-end Playwright CI tests.

## Contributors
- **Aric** — Backend architecture, DynamoDB transactions, Cognito auth/RBAC, privacy controls, SNS integration, recommendations, impact analytics, and integration/deployment.
- **Aditya** — Frontend dashboards, search/filtering/sorting, dashboard statistics, claim timeline, low-stock UI, activity history UI, notification bell UI, and live end-to-end testing.
