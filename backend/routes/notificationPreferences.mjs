import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
import { requireAuth } from "../utils/auth.mjs";
import {
  SNS_CATEGORIES,
  isSnsEnabled,
  maskEmail,
  reconcileSnsSubscription,
  resolveVerifiedEmailForSubscription,
  subscribeEmailToAlertsTopic,
  unsubscribeFromSnsTopic,
  updateSubscriptionFilterPolicy,
  validateEmail,
  validateSnsCategories,
} from "../utils/sns.mjs";
import { badRequest, errorResponse, ok } from "../utils/response.mjs";
import { parseJsonBody } from "../utils/validation.mjs";

const ALLOWED_PATCH_FIELDS = new Set(["emailEnabled", "categories", "consentGiven"]);
const ALLOWED_SUBSCRIBE_FIELDS = new Set(["email", "categories", "consentGiven"]);

function formatPreferencesResponse(record, { snsEnabled }) {
  return {
    snsEnabled,
    emailEnabled: Boolean(record?.emailEnabled),
    categories: Array.isArray(record?.categories) ? record.categories : [],
    subscriptionStatus: record?.subscriptionStatus || "NONE",
    maskedEmail: record?.email ? maskEmail(record.email) : null,
    consentGiven: Boolean(record?.consentGiven),
    ...(record?.consentAt ? { consentAt: record.consentAt } : {}),
    ...(record?.updatedAt ? { updatedAt: record.updatedAt } : {}),
    supportedCategories: SNS_CATEGORIES,
    personalDeliveryNote:
      "Only public alert categories (URGENT_NEED, STOCK_SHORTAGE) support shared SNS email delivery. Private claim updates are delivered exclusively through the in-app notification system.",
    filterPropagationNote:
      "SNS FilterPolicy updates may take a few seconds to propagate after saving preferences.",
  };
}

function requireAuthenticatedUserForPrefs(auth) {
  const authCheck = requireAuth(auth);
  if (!authCheck.ok) return authCheck;
  if (!authCheck.user) {
    return {
      ok: false,
      response: errorResponse(
        401,
        "AUTH_REQUIRED_FOR_SNS",
        "External notification preferences require authenticated identity (AUTH_MODE=REQUIRED)."
      ),
    };
  }
  return authCheck;
}

export async function getNotificationPreferences({ auth } = {}) {
  const authCheck = requireAuthenticatedUserForPrefs(auth);
  if (!authCheck.ok) return authCheck.response;
  const user = authCheck.user;
  const snsEnabled = isSnsEnabled();

  if (!snsEnabled) {
    return ok({
      ...formatPreferencesResponse(null, { snsEnabled: false }),
      disabledReason: "External SNS notifications are currently disabled (SNS_ENABLED is not 'true').",
    });
  }

  const res = await docClient.send(
    new GetCommand({
      TableName: TABLES.NOTIFICATION_PREFERENCES,
      Key: { userId: user.userId },
      ConsistentRead: true,
    })
  );
  let record = res.Item || null;

  if (record?.subscriptionStatus === "PENDING_CONFIRMATION") {
    const reconciled = await reconcileSnsSubscription({
      email: record.email,
      currentArn: record.subscriptionArn,
    });
    if (
      reconciled.subscriptionStatus !== record.subscriptionStatus ||
      (reconciled.subscriptionArn && reconciled.subscriptionArn !== record.subscriptionArn)
    ) {
      const now = new Date().toISOString();
      record = {
        ...record,
        subscriptionStatus: reconciled.subscriptionStatus,
        ...(reconciled.subscriptionArn ? { subscriptionArn: reconciled.subscriptionArn } : {}),
        updatedAt: now,
      };
      if (reconciled.subscriptionStatus === "UNSUBSCRIBED") {
        record.emailEnabled = false;
        delete record.subscriptionArn;
      }
      await docClient.send(
        new PutCommand({
          TableName: TABLES.NOTIFICATION_PREFERENCES,
          Item: record,
        })
      );
      if (reconciled.subscriptionStatus === "CONFIRMED" && record.subscriptionArn) {
        await updateSubscriptionFilterPolicy(record.subscriptionArn, {
          emailEnabled: Boolean(record.emailEnabled),
          categories: record.categories || [],
        });
      }
    }
  }

  return ok(formatPreferencesResponse(record, { snsEnabled: true }));
}

export async function updateNotificationPreferences({ event, auth } = {}) {
  const authCheck = requireAuthenticatedUserForPrefs(auth);
  if (!authCheck.ok) return authCheck.response;
  const user = authCheck.user;

  if (!isSnsEnabled()) {
    return errorResponse(
      503,
      "SNS_DISABLED",
      "External SNS notifications are currently disabled (SNS_ENABLED is not 'true')."
    );
  }

  const bodyRes = parseJsonBody(event);
  if (!bodyRes.ok) return badRequest(bodyRes.error.code, bodyRes.error.message);
  const body = bodyRes.value;

  const disallowed = Object.keys(body).find((key) => !ALLOWED_PATCH_FIELDS.has(key));
  if (disallowed) {
    return badRequest(
      "INVALID_FIELD",
      `Field '${disallowed}' cannot be updated. Allowed fields: emailEnabled, categories, consentGiven.`
    );
  }

  if (typeof body.emailEnabled !== "boolean") {
    return badRequest("INVALID_INPUT", "emailEnabled must be a boolean.");
  }

  const categoriesRes = validateSnsCategories(body.categories);
  if (!categoriesRes.ok) {
    return badRequest(categoriesRes.error.code, categoriesRes.error.message);
  }

  if (body.emailEnabled && body.consentGiven !== true) {
    return badRequest(
      "CONSENT_REQUIRED",
      "Explicit consent (consentGiven: true) is required to enable email notifications."
    );
  }

  const existingRes = await docClient.send(
    new GetCommand({
      TableName: TABLES.NOTIFICATION_PREFERENCES,
      Key: { userId: user.userId },
      ConsistentRead: true,
    })
  );
  const existing = existingRes.Item || {};
  const now = new Date().toISOString();

  // Push real SNS FilterPolicy so disabling email or unchecking categories actually stops delivery.
  if (existing.subscriptionStatus === "CONFIRMED" && existing.subscriptionArn) {
    await updateSubscriptionFilterPolicy(existing.subscriptionArn, {
      emailEnabled: body.emailEnabled,
      categories: categoriesRes.value,
    });
  }

  const updated = {
    ...existing,
    userId: user.userId,
    emailEnabled: body.emailEnabled,
    categories: categoriesRes.value,
    consentGiven: body.emailEnabled ? true : Boolean(existing.consentGiven),
    ...(body.emailEnabled && !existing.consentAt ? { consentAt: now } : {}),
    subscriptionStatus: existing.subscriptionStatus || "NONE",
    updatedAt: now,
  };

  await docClient.send(
    new PutCommand({
      TableName: TABLES.NOTIFICATION_PREFERENCES,
      Item: updated,
    })
  );

  return ok(formatPreferencesResponse(updated, { snsEnabled: true }));
}

export async function subscribeExternalNotifications({ event, auth } = {}) {
  const authCheck = requireAuthenticatedUserForPrefs(auth);
  if (!authCheck.ok) return authCheck.response;
  const user = authCheck.user;

  if (!isSnsEnabled()) {
    return errorResponse(
      503,
      "SNS_DISABLED",
      "External SNS notifications are currently disabled (SNS_ENABLED is not 'true')."
    );
  }

  const bodyRes = parseJsonBody(event);
  if (!bodyRes.ok) return badRequest(bodyRes.error.code, bodyRes.error.message);
  const body = bodyRes.value;

  const disallowed = Object.keys(body).find((key) => !ALLOWED_SUBSCRIBE_FIELDS.has(key));
  if (disallowed) {
    return badRequest(
      "INVALID_FIELD",
      `Field '${disallowed}' cannot be supplied. Allowed fields: email, categories, consentGiven.`
    );
  }

  if (body.consentGiven !== true) {
    return badRequest(
      "CONSENT_REQUIRED",
      "Explicit consent (consentGiven: true) is required before subscribing an email address."
    );
  }

  const categoriesRes =
    body.categories !== undefined
      ? validateSnsCategories(body.categories)
      : { ok: true, value: [...SNS_CATEGORIES] };
  if (!categoriesRes.ok) {
    return badRequest(categoriesRes.error.code, categoriesRes.error.message);
  }

  // Strictly require a Cognito-verified email (claim or UserInfo) — never trust arbitrary client email.
  const verifiedRes = await resolveVerifiedEmailForSubscription({ event, user });
  if (!verifiedRes.ok) {
    return errorResponse(verifiedRes.status, verifiedRes.code, verifiedRes.message);
  }
  const verifiedEmail = verifiedRes.email;

  if (body.email !== undefined && body.email !== null && String(body.email).trim() !== "") {
    const clientEmailRes = validateEmail(body.email);
    if (!clientEmailRes.ok) return badRequest(clientEmailRes.error.code, clientEmailRes.error.message);
    if (clientEmailRes.value !== verifiedEmail) {
      return errorResponse(
        403,
        "EMAIL_MISMATCH",
        "You can only subscribe your verified Cognito email address."
      );
    }
  }

  const existingRes = await docClient.send(
    new GetCommand({
      TableName: TABLES.NOTIFICATION_PREFERENCES,
      Key: { userId: user.userId },
      ConsistentRead: true,
    })
  );
  const existing = existingRes.Item;
  const now = new Date().toISOString();

  // Idempotent resubscribe when already confirmed for the same verified email.
  if (
    existing?.subscriptionStatus === "CONFIRMED" &&
    existing.email === verifiedEmail &&
    existing.subscriptionArn
  ) {
    await updateSubscriptionFilterPolicy(existing.subscriptionArn, {
      emailEnabled: true,
      categories: categoriesRes.value,
    });
    const updated = {
      ...existing,
      emailEnabled: true,
      categories: categoriesRes.value,
      consentGiven: true,
      consentAt: existing.consentAt || now,
      updatedAt: now,
    };
    await docClient.send(
      new PutCommand({ TableName: TABLES.NOTIFICATION_PREFERENCES, Item: updated })
    );
    return ok({
      ...formatPreferencesResponse(updated, { snsEnabled: true }),
      message: "Existing confirmed email subscription updated.",
    });
  }

  const subResult = await subscribeEmailToAlertsTopic(verifiedEmail, {
    emailEnabled: true,
    categories: categoriesRes.value,
  });

  const record = {
    userId: user.userId,
    email: verifiedEmail,
    emailVerifiedSource: verifiedRes.source,
    emailEnabled: true,
    categories: categoriesRes.value,
    consentGiven: true,
    consentAt: now,
    subscriptionArn: subResult.subscriptionArn,
    subscriptionStatus: subResult.subscriptionStatus,
    updatedAt: now,
  };

  await docClient.send(
    new PutCommand({
      TableName: TABLES.NOTIFICATION_PREFERENCES,
      Item: record,
    })
  );

  return ok({
    ...formatPreferencesResponse(record, { snsEnabled: true }),
    message:
      subResult.subscriptionStatus === "PENDING_CONFIRMATION"
        ? "Subscription created. Please check your inbox and confirm the AWS SNS email to start receiving alerts."
        : "Email subscription is confirmed.",
  });
}

export async function unsubscribeExternalNotifications({ auth } = {}) {
  const authCheck = requireAuthenticatedUserForPrefs(auth);
  if (!authCheck.ok) return authCheck.response;
  const user = authCheck.user;

  if (!isSnsEnabled()) {
    return errorResponse(
      503,
      "SNS_DISABLED",
      "External SNS notifications are currently disabled (SNS_ENABLED is not 'true')."
    );
  }

  const existingRes = await docClient.send(
    new GetCommand({
      TableName: TABLES.NOTIFICATION_PREFERENCES,
      Key: { userId: user.userId },
      ConsistentRead: true,
    })
  );
  const existing = existingRes.Item;
  if (!existing) {
    return ok(formatPreferencesResponse(null, { snsEnabled: true }));
  }

  if (existing.subscriptionStatus !== "UNSUBSCRIBED") {
    try {
      await unsubscribeFromSnsTopic({
        email: existing.email,
        subscriptionArn: existing.subscriptionArn,
      });
    } catch (err) {
      console.warn("SNS unsubscribe failed:", err?.name || err);
    }
  }

  const now = new Date().toISOString();
  const updated = {
    ...existing,
    emailEnabled: false,
    subscriptionStatus: "UNSUBSCRIBED",
    updatedAt: now,
  };
  delete updated.subscriptionArn;

  await docClient.send(
    new PutCommand({
      TableName: TABLES.NOTIFICATION_PREFERENCES,
      Item: updated,
    })
  );

  return ok(formatPreferencesResponse(updated, { snsEnabled: true }));
}
