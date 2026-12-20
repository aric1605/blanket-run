# Blanket Run Security Overview

This document describes the security controls implemented in Blanket Run and explicitly states remaining limitations. Blanket Run is a hackathon project and should **not** be treated as a fully security-audited production system.

---

## 1. Authentication (Amazon Cognito + PKCE)

- Uses **Amazon Cognito Managed Login** with **OAuth 2.0 Authorization Code Grant** and **PKCE (`S256`)** via a public SPA app client (no client secret).
- Cryptographically random `state` and PKCE verifier are stored in `sessionStorage` and consumed **one-time** on callback; mismatched or replayed callbacks are rejected.
- OAuth query parameters (`code`, `state`, `error`) are stripped from the browser URL after processing.
- Concurrent API requests near expiry share a single in-flight refresh promise (`inFlightRefresh`), and logout increments `sessionEpoch` so delayed refreshes cannot restore a logged-out session.
- Passwords, client secrets, and AWS credentials are never stored in frontend code. Raw access tokens and `Authorization` headers are never logged.

---

## 2. Fail-Closed Auth Configuration & JWT Validation

- `backend/utils/auth.mjs` accepts **only** explicit `AUTH_MODE=DISABLED` or `AUTH_MODE=REQUIRED`. Any unset, empty, or unknown value (including `OPTIONAL`) fails closed with HTTP `500 INVALID_AUTH_CONFIG`.
- In `REQUIRED` mode, `COGNITO_ISSUER` (valid `https://` URL) and `COGNITO_APP_CLIENT_ID` are mandatory.
- API Gateway validates the JWT signature against Cognito's JWKS before invoking Lambda. Lambda then verifies `requestContext.authorizer.jwt.claims`:
  - `token_use === "access"` (rejects ID tokens with `401 INVALID_TOKEN_TYPE`)
  - `iss === COGNITO_ISSUER` (`401 INVALID_ISSUER`)
  - `client_id === COGNITO_APP_CLIENT_ID` (`401 INVALID_CLIENT`)
  - Future integer `exp` (`401 TOKEN_EXPIRED`)
  - Valid bounded `sub` (`401 UNAUTHORIZED`)
  - Well-formed `cognito:groups` (`401 INVALID_GROUPS_CLAIM`)

---

## 3. Safe Role Assignment & Backend RBAC

- Four allowlisted Cognito groups: `VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN`.
- Frontend role selection and `localStorage` names are treated strictly as display labels, **never** as authorization proof.
- Self-registration triggers `BlanketRun-PostConfirmation`, which assigns newly confirmed accounts to `VOLUNTEER` only. Privileged roles (`SHELTER`, `COLLECTION`, `ADMIN`) can only be assigned out-of-band by an administrator.
- Every protected route enforces `requireAuth(auth, allowedRoles)` on the backend, returning `401` when unauthenticated and `403` when unauthorized.

---

## 4. Resource Ownership & Legacy Records

- Client-submitted `ownerUserId`, `ownerDisplayName`, `volunteerUserId`, `needOwnerUserId`, and `stockOwnerUserId` are rejected with `400 INVALID_FIELD`.
- `POST /claims` derives `volunteerUserId` from verified `claims.sub` and denormalizes `needOwnerUserId`/`stockOwnerUserId` from trusted DynamoDB reads.
- DynamoDB `ConditionExpression` guards enforce `#ownerUserId = :actorUserId` (needs/stock) and `#volunteerUserId = :actorUserId` (claims) for non-admins.
- Backend strips private ownership IDs from non-admin responses and returns safe boolean capability flags (`canEdit`, `canClose`, `canManage`) for UI controls.
- **Legacy unowned records** (created before Phase 15) remain preserved without fabricated ownership. They are readable (coarse location only), open legacy needs remain claimable by authenticated volunteers, and mutations/closure require `ADMIN`.

---

## 5. Privacy Controls

- **Location privacy:** `redactLocation()` strips `address`, `postalCode`, `latitude`, and `longitude` for non-owners without a linked active claim, exposing coarse `{ city }` only.
- **Anti-oracle recommendations:** `GET /recommendations/matches` and `GET /recommendations/deliveries` **pre-redact** records **before** running matching or Haversine scoring so repeated requests with different volunteer coordinates cannot infer protected facility coordinates.
- **Activity scoping:** Non-admins querying `GET /activity` see only events tied to their own/claimed entities, with unrelated `reportedActorName` stripped. `location` and `address` are never written into `BlanketRun-Activity`.
- **Analytics scoping:** `GET /analytics/impact` never returns PII, street addresses, exact coordinates, or raw claim lists; non-admins receive clearly labeled role/owner-scoped metrics.

---

## 6. Notification Isolation & SNS Security

- **In-app notifications (`REQUIRED` mode):** Client-supplied `recipientKey` is ignored for non-admins. Personal notifications live under `USER:<sub>`. Broadcast `ROLE:ALL_VOLUNTEERS` notifications use per-user `READ#<id>` receipts under `USER:<sub>` so one volunteer reading a broadcast never alters another volunteer's read status. Legacy demo keys (`ROLE:SHELTER:<slug>`, etc.) are never exposed to unrelated authenticated users.
- **Verified email ownership:** `POST /notifications/subscriptions` never trusts arbitrary client emails; it requires either a verified `email` + `email_verified` claim or a live call to Cognito's `/oauth2/userInfo` endpoint verifying `sub === user.userId` and `email_verified === true`.
- **Explicit consent & double opt-in:** Users must pass `consentGiven: true` and click the AWS SNS confirmation email before receiving alerts.
- **Shared topic safety:** Only public non-sensitive `URGENT_NEED` and `STOCK_SHORTAGE` alerts (item and quantity/status — no addresses or private names) are published to `BlanketRun-Alerts`. Personal `CLAIM_*` alerts are blocked from shared topics and remain in-app only. Raw `subscriptionArn` and topic ARNs are never returned by API endpoints.

---

## 7. Secure Rollback Requirement

Once authenticated private records exist in production DynamoDB, rollback must **never** disable authentication (`AUTH_MODE=DISABLED`) or detach the API Gateway JWT authorizer. Use a previously verified `AUTH_MODE=REQUIRED` Lambda version or serve temporary maintenance responses (`503`).

---

## 8. Known Security Limitations

1. **Refresh token storage:** Stored in `sessionStorage` for tab reload continuity (zero-dependency SPA PKCE client). An HttpOnly cookie BFF pattern or managed library (`oidc-client-ts` / `aws-amplify`) would harden XSS exposure further.
2. **Untrusted free-text labels:** Character/length sanitization cannot prevent users from manually typing personal details into `shelterName`, `collectionPoint`, `volunteerName`, or `address`.
3. **No AWS WAF / rate limiting:** API Gateway endpoints (including scan-based recommendations and analytics) rely on default API Gateway limits rather than custom WAF or per-user throttling.
4. **In-memory SNS deduplication:** Bounded to 500 keys per warm Lambda container; concurrent containers or cold starts could occasionally send duplicate alerts.
5. **Independent cross-table scans:** Shortage insights, recommendations, and analytics do not provide atomic point-in-time cross-table snapshots.
6. **External security audit:** No formal penetration test or independent security audit has been conducted.
