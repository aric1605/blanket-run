# Blanket Run Deployment Guide

All AWS infrastructure is deployed in **`ap-south-1` (Mumbai)**. Replace placeholder values (`<ACCOUNT_ID>`, `<USER_POOL_ID>`, `<APP_CLIENT_ID>`, `<COGNITO_DOMAIN>`, `<API_ID>`, `<AMPLIFY_URL>`) with your own AWS resource identifiers.

> Never commit credentials, passwords, client secrets, or raw access tokens to Git or embed them in frontend code.

---

## 1. DynamoDB Tables (On-Demand / `PAY_PER_REQUEST`)

Create six tables in `ap-south-1`:

| Table | Partition Key | Sort Key |
|---|---|---|
| `BlanketRun-Needs` | `id` (String) | — |
| `BlanketRun-Stock` | `id` (String) | — |
| `BlanketRun-Claims` | `id` (String) | — |
| `BlanketRun-Activity` | `scope` (String) | `sortKey` (String) |
| `BlanketRun-Notifications` | `recipientKey` (String) | `sortKey` (String) |
| `BlanketRun-NotificationPreferences` | `userId` (String) | — |

---

## 2. Amazon Cognito Configuration

1. **User Pool (`BlanketRun-Users`):**
   - Sign-in identifier: verified Email.
   - Self-registration: enabled.
   - Password policy: min 8 chars, upper, lower, number, symbol.
   - Managed Login domain: `https://<COGNITO_DOMAIN_PREFIX>.auth.ap-south-1.amazoncognito.com`.
2. **Public SPA App Client (`BlanketRun-WebClient`):**
   - Client secret: **none** (public SPA).
   - OAuth 2.0 grant: **Authorization Code Grant** only (PKCE `S256` enforced by frontend).
   - Scopes: `openid`, `email`, `profile`.
   - Callback & sign-out URLs: `http://localhost:5173` and `<AMPLIFY_URL>`.
   - Token validity: Access/ID = 60 min; Refresh = 7 days.
3. **User Pool Groups:** `VOLUNTEER`, `SHELTER`, `COLLECTION`, `ADMIN`.
   - Assign `SHELTER`, `COLLECTION`, and `ADMIN` **only** via trusted administrative action.
4. **Post-Confirmation Lambda Trigger (`BlanketRun-PostConfirmation`):**
   - Assigns newly confirmed users (`PostConfirmation_ConfirmSignUp`) strictly to the `VOLUNTEER` group using `cognito-idp:AdminAddUserToGroup`.

---

## 3. Amazon SNS Topic

- Create standard SNS topic `BlanketRun-Alerts` in `ap-south-1` (`arn:aws:sns:ap-south-1:<ACCOUNT_ID>:BlanketRun-Alerts`).
- Used exclusively for public, non-sensitive email alerts (`URGENT_NEED`, `STOCK_SHORTAGE`). SMS is not enabled.

---

## 4. Lambda Packaging (`BlanketRun-API`)

- **Runtime:** `Node.js 22.x`
- **Handler:** `index.handler`
- **Production dependencies (`backend/package.json`):** `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-sns`.

Reproducible PowerShell packaging script (builds a clean zip with `index.mjs` at the archive root):

```powershell
$stage = ".\backend-release-stage"
$zip = ".\backend-release.zip"
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
if (Test-Path $zip) { Remove-Item -Force $zip }
New-Item -ItemType Directory -Path $stage | Out-Null
Copy-Item backend\index.mjs, backend\db.mjs, backend\package.json, backend\package-lock.json $stage\
Copy-Item -Recurse backend\routes, backend\utils $stage\
Push-Location $stage
npm ci --omit=dev
Pop-Location
Compress-Archive -Path "$stage\*" -DestinationPath $zip -Force
```

Upload `backend-release.zip` to `BlanketRun-API` and publish a versioned snapshot for safe rollback.

---

## 5. Least-Privilege IAM Permissions

### `BlanketRun-API` Execution Role
- `BlanketRun-Needs`, `BlanketRun-Stock`, `BlanketRun-Claims`: `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem`, `dynamodb:Scan`
- `BlanketRun-Activity`: `dynamodb:PutItem`, `dynamodb:Query`
- `BlanketRun-Notifications`: `dynamodb:PutItem`, `dynamodb:GetItem`, `dynamodb:UpdateItem`, `dynamodb:Query`
- `BlanketRun-NotificationPreferences`: `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem`
- `BlanketRun-Alerts` SNS topic: `sns:Publish`, `sns:Subscribe`, `sns:ListSubscriptionsByTopic`, `sns:GetSubscriptionAttributes`, `sns:SetSubscriptionAttributes`, `sns:Unsubscribe`
- CloudWatch Logs: `logs:CreateLogGroup`, `logs:CreateLogStream`, `logs:PutLogEvents`

### `BlanketRun-PostConfirmation` Execution Role
- `cognito-idp:AdminAddUserToGroup` scoped to `arn:aws:cognito-idp:ap-south-1:<ACCOUNT_ID>:userpool/<USER_POOL_ID>`
- CloudWatch Logs scoped to `/aws/lambda/BlanketRun-PostConfirmation:*`

---

## 6. Lambda Environment Variables

> Do **not** manually set `AWS_REGION`; Lambda supplies it automatically.  
> Always set `AUTH_MODE` explicitly — unset values fail closed (`500 INVALID_AUTH_CONFIG`).

```env
AUTH_MODE=REQUIRED
COGNITO_ISSUER=https://cognito-idp.ap-south-1.amazonaws.com/<USER_POOL_ID>
COGNITO_APP_CLIENT_ID=<APP_CLIENT_ID>
COGNITO_DOMAIN=https://<COGNITO_DOMAIN_PREFIX>.auth.ap-south-1.amazoncognito.com
NEEDS_TABLE=BlanketRun-Needs
STOCK_TABLE=BlanketRun-Stock
CLAIMS_TABLE=BlanketRun-Claims
ACTIVITY_TABLE=BlanketRun-Activity
NOTIFICATIONS_TABLE=BlanketRun-Notifications
NOTIFICATION_PREFERENCES_TABLE=BlanketRun-NotificationPreferences
NOTIFICATIONS_ENABLED=true
SNS_ENABLED=true
SNS_ALERTS_TOPIC_ARN=arn:aws:sns:ap-south-1:<ACCOUNT_ID>:BlanketRun-Alerts
LOW_STOCK_THRESHOLD=10
```

---

## 7. API Gateway HTTP API & CORS

- **API type:** HTTP API (payload format `2.0`, `$default` stage with auto-deploy).
- **JWT Authorizer (`BlanketRun-Cognito-Authorizer`):**
  - Issuer: `https://cognito-idp.ap-south-1.amazonaws.com/<USER_POOL_ID>`
  - Audience: `<APP_CLIENT_ID>`
  - Identity source: `$request.header.Authorization`
- **Route protection:**
  - `GET /health` → **Public** (no authorizer).
  - `OPTIONS /{proxy+}` → **Public** (no authorizer).
  - `ANY /{proxy+}` → **Protected** (`BlanketRun-Cognito-Authorizer`).
- **CORS:**
  - Origins: `<AMPLIFY_URL>`, `http://localhost:5173`
  - Methods: `GET`, `POST`, `PATCH`, `DELETE`, `OPTIONS`
  - Headers: `Content-Type`, `Authorization`
- Lambda `OPTIONS` handler in `backend/index.mjs` also explicitly returns HTTP `200` with CORS headers to ensure browser preflight compatibility.

---

## 8. AWS Amplify Hosting

- **Branch:** `mvp-integration`
- **Root directory:** `frontend`
- **Install command:** `npm ci`
- **Build command:** `npm run build`
- **Output directory:** `dist`

### Amplify Environment Variables
```env
VITE_API_BASE_URL=https://<API_ID>.execute-api.ap-south-1.amazonaws.com
VITE_AUTH_MODE=REQUIRED
VITE_COGNITO_DOMAIN=https://<COGNITO_DOMAIN_PREFIX>.auth.ap-south-1.amazoncognito.com
VITE_COGNITO_CLIENT_ID=<APP_CLIENT_ID>
VITE_COGNITO_REDIRECT_URI=<AMPLIFY_URL>
VITE_COGNITO_LOGOUT_URI=<AMPLIFY_URL>
```

---

## 9. Deployment Order

1. Create all six DynamoDB tables.
2. Create Cognito User Pool, public SPA App Client, Managed Login domain, groups, and Post-Confirmation trigger.
3. Create SNS topic `BlanketRun-Alerts`.
4. Attach least-privilege IAM policies to `BlanketRun-API` and `BlanketRun-PostConfirmation`.
5. Package and upload `BlanketRun-API` (`Node.js 22.x`, `index.handler`) and publish a version.
6. Set Lambda environment variables (explicit `AUTH_MODE=REQUIRED`).
7. Configure API Gateway CORS and attach JWT Authorizer to `ANY /{proxy+}` (leaving `GET /health` and `OPTIONS /{proxy+}` public).
8. Set Amplify environment variables and deploy `mvp-integration`.
9. Run live smoke tests (`GET /health`, `OPTIONS` preflight, unauthenticated `401` check, sign-up/sign-in, role enforcement, notifications, SNS confirmation).

---

## 10. Safe Rollback Procedure

- **After authenticated private records exist:** **Never** roll back by setting `AUTH_MODE=DISABLED` or detaching the API Gateway JWT authorizer — doing so would expose private user data.
- Instead:
  1. Point the API/Lambda alias back to the **previous verified `AUTH_MODE=REQUIRED` Lambda version**, **or**
  2. Temporarily return `503 MAINTENANCE` on protected routes while keeping `GET /health` and `OPTIONS` live.
- Reverting to `AUTH_MODE=DISABLED` is safe **only** in isolated development environments with zero private user records.
