import {
  GetSubscriptionAttributesCommand,
  ListSubscriptionsByTopicCommand,
  PublishCommand,
  SNSClient,
  SetSubscriptionAttributesCommand,
  SubscribeCommand,
  UnsubscribeCommand,
} from "@aws-sdk/client-sns";
import { AWS_REGION } from "../db.mjs";

// Only public broadcast categories are supported for the shared SNS topic.
// Personal CLAIM_* updates remain in the isolated in-app notification system.
export const SNS_CATEGORIES = Object.freeze(["URGENT_NEED", "STOCK_SHORTAGE"]);

const BROADCAST_CATEGORY_SET = new Set(SNS_CATEGORIES);
const DISABLED_FILTER_SENTINEL = "__DISABLED__";
const MAX_LIST_SUBSCRIPTION_PAGES = 10;
const MAX_DEDUPE_ENTRIES = 500;
const recentPublishedKeys = new Set();

let cachedClient = null;
let injectedClient = null;
let userInfoFetchImpl = (...args) => fetch(...args);

export function isSnsEnabled() {
  return process.env.SNS_ENABLED === "true";
}

export function getAlertsTopicArn() {
  return String(process.env.SNS_ALERTS_TOPIC_ARN || "").trim();
}

export function setSnsClientForTesting(client, fetchOverride) {
  injectedClient = client || null;
  if (fetchOverride) {
    userInfoFetchImpl = fetchOverride;
  }
}

export function resetSnsStateForTesting() {
  injectedClient = null;
  cachedClient = null;
  recentPublishedKeys.clear();
  userInfoFetchImpl = (...args) => fetch(...args);
}

function getSnsClient() {
  if (injectedClient) return injectedClient;
  if (!cachedClient) {
    cachedClient = new SNSClient({ region: AWS_REGION });
  }
  return cachedClient;
}

function isUsableSubscriptionArn(arn) {
  return (
    typeof arn === "string" &&
    arn.startsWith("arn:aws:sns:") &&
    !arn.toLowerCase().includes("pending")
  );
}

function rememberDedupeKey(key) {
  if (recentPublishedKeys.has(key)) return false;
  if (recentPublishedKeys.size >= MAX_DEDUPE_ENTRIES) {
    const oldest = recentPublishedKeys.values().next().value;
    recentPublishedKeys.delete(oldest);
  }
  recentPublishedKeys.add(key);
  return true;
}

export function buildFilterPolicy({ emailEnabled, categories }) {
  if (!emailEnabled || !Array.isArray(categories) || categories.length === 0) {
    return { category: [DISABLED_FILTER_SENTINEL] };
  }
  const allowed = categories.filter((c) => BROADCAST_CATEGORY_SET.has(c));
  if (allowed.length === 0) {
    return { category: [DISABLED_FILTER_SENTINEL] };
  }
  return { category: allowed };
}

export function maskEmail(rawEmail) {
  if (typeof rawEmail !== "string" || !rawEmail.includes("@")) return null;
  const [local, domain] = rawEmail.trim().split("@");
  if (!local || !domain) return null;
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}${"*".repeat(Math.max(1, Math.min(4, local.length - 1)))}@${domain}`;
}

export function validateEmail(rawEmail) {
  if (typeof rawEmail !== "string") {
    return { ok: false, error: { code: "INVALID_EMAIL", message: "A valid email address is required." } };
  }
  const normalized = rawEmail.trim().toLowerCase();
  if (normalized.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized)) {
    return { ok: false, error: { code: "INVALID_EMAIL", message: "A valid email address is required." } };
  }
  return { ok: true, value: normalized };
}

export function validateSnsCategories(rawCategories) {
  if (!Array.isArray(rawCategories)) {
    return {
      ok: false,
      error: {
        code: "INVALID_CATEGORIES",
        message: `categories must be an array of: ${SNS_CATEGORIES.join(", ")}.`,
      },
    };
  }
  const unique = [];
  for (const item of rawCategories) {
    if (typeof item !== "string" || !BROADCAST_CATEGORY_SET.has(item)) {
      return {
        ok: false,
        error: {
          code: "INVALID_CATEGORIES",
          message: `Unsupported external SNS category '${item}'. Allowed public alert categories: ${SNS_CATEGORIES.join(", ")}. Personal claim alerts are delivered in-app only.`,
        },
      };
    }
    if (!unique.includes(item)) unique.push(item);
  }
  return { ok: true, value: unique };
}

function extractBearerToken(event) {
  const headers = event?.headers;
  if (!headers || typeof headers !== "object") return null;
  const authHeader = headers.authorization || headers.Authorization;
  if (typeof authHeader !== "string") return null;
  const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function normalizeCognitoDomain(rawDomain) {
  if (typeof rawDomain !== "string") return null;
  const trimmed = rawDomain.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  const withScheme = trimmed.startsWith("https://") ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "https:" || !parsed.hostname) return null;
    return withScheme;
  } catch {
    return null;
  }
}

/**
 * Resolves the caller's VERIFIED email address strictly from trusted Cognito identity:
 * 1. Verified email + email_verified claim on the authorizer context, OR
 * 2. Cognito UserInfo endpoint (/oauth2/userInfo) called with the caller's access token,
 *    asserting returned `sub === user.userId` and `email_verified === true`.
 * Never accepts arbitrary unverified client-supplied email addresses and never logs tokens/emails.
 */
export async function resolveVerifiedEmailForSubscription({ event, user }) {
  if (user?.email && user?.emailVerified === true) {
    const emailRes = validateEmail(user.email);
    if (emailRes.ok) {
      return { ok: true, email: emailRes.value, source: "VERIFIED_CLAIM" };
    }
  }

  const domain = normalizeCognitoDomain(process.env.COGNITO_DOMAIN);
  const accessToken = extractBearerToken(event);
  if (!domain || !accessToken) {
    return {
      ok: false,
      status: 403,
      code: "VERIFIED_EMAIL_REQUIRED",
      message:
        "A verified email address from Cognito is required before subscribing to external alerts.",
    };
  }

  try {
    const res = await userInfoFetchImpl(`${domain}/oauth2/userInfo`, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      return {
        ok: false,
        status: 403,
        code: "VERIFIED_EMAIL_REQUIRED",
        message: "Unable to verify your email address with Cognito.",
      };
    }

    const info = await res.json();
    if (!info || info.sub !== user?.userId) {
      return {
        ok: false,
        status: 403,
        code: "VERIFIED_EMAIL_REQUIRED",
        message: "Verified identity mismatch while retrieving email from Cognito.",
      };
    }

    const isVerified = info.email_verified === true || info.email_verified === "true";
    if (!isVerified) {
      return {
        ok: false,
        status: 403,
        code: "EMAIL_NOT_VERIFIED",
        message: "Please verify your email address in Cognito before subscribing.",
      };
    }

    const emailRes = validateEmail(info.email);
    if (!emailRes.ok) {
      return {
        ok: false,
        status: 403,
        code: "VERIFIED_EMAIL_REQUIRED",
        message: "No valid verified email address was returned by Cognito.",
      };
    }

    return { ok: true, email: emailRes.value, source: "COGNITO_USERINFO" };
  } catch {
    return {
      ok: false,
      status: 502,
      code: "USERINFO_UNAVAILABLE",
      message: "Unable to verify email address with Cognito right now. Please retry.",
    };
  }
}

function buildBroadcastMessage(category, event) {
  const meta = event?.metadata || {};
  const item = meta.item || "SUPPLIES";

  if (category === "URGENT_NEED") {
    const qty = meta.quantity ?? "an unspecified number of";
    return {
      subject: `Blanket Run Alert: Urgent ${item} Need`,
      message: `An urgent shelter request for ${qty} ${item} has been posted on Blanket Run. Sign in to view details and claim pickup.`,
    };
  }

  if (category === "STOCK_SHORTAGE") {
    const available = meta.availableQuantity ?? 0;
    const status = meta.status || "LOW_STOCK";
    return {
      subject: `Blanket Run Alert: ${item} ${status}`,
      message: `Inventory alert for ${item}: status is ${status} (${available} unit(s) currently available across monitored stock). Sign in to coordinate replenishment.`,
    };
  }

  return null;
}

/**
 * Best-effort post-commit SNS event publisher.
 * Publishes ONLY public non-sensitive URGENT_NEED / STOCK_SHORTAGE alerts with
 * MessageAttributes.category so subscriber FilterPolicies actually govern delivery.
 */
export async function publishExternalNotificationForEvent({ category, eventId, event }) {
  if (!isSnsEnabled()) {
    return { published: false, skipped: true, reason: "SNS_DISABLED" };
  }

  if (!BROADCAST_CATEGORY_SET.has(category)) {
    return { published: false, skipped: true, reason: "UNSUPPORTED_OR_PERSONAL_CATEGORY" };
  }

  const topicArn = getAlertsTopicArn();
  if (!topicArn) {
    console.warn("SNS_ENABLED is true but SNS_ALERTS_TOPIC_ARN is not configured.");
    return { published: false, skipped: true, reason: "MISSING_TOPIC_ARN" };
  }

  const dedupeKey = `${eventId || "no-id"}:${category}`;
  if (!rememberDedupeKey(dedupeKey)) {
    return { published: false, skipped: true, reason: "DUPLICATE_EVENT" };
  }

  const content = buildBroadcastMessage(category, event);
  if (!content) {
    return { published: false, skipped: true, reason: "NO_MESSAGE_CONTENT" };
  }

  try {
    await getSnsClient().send(
      new PublishCommand({
        TopicArn: topicArn,
        Subject: content.subject,
        Message: content.message,
        MessageAttributes: {
          category: { DataType: "String", StringValue: category },
        },
      })
    );
    return { published: true, skipped: false, category };
  } catch (err) {
    console.warn(`SNS publish failed for '${category}' (${eventId || "unknown"}):`, err?.name || err);
    return { published: false, skipped: false, reason: "PUBLISH_FAILED" };
  }
}

export async function subscribeEmailToAlertsTopic(email, { emailEnabled = true, categories = SNS_CATEGORIES } = {}) {
  const topicArn = getAlertsTopicArn();
  if (!topicArn) {
    const err = new Error("SNS alerts topic is not configured.");
    err.code = "SNS_TOPIC_NOT_CONFIGURED";
    throw err;
  }

  const filterPolicy = buildFilterPolicy({ emailEnabled, categories });
  const res = await getSnsClient().send(
    new SubscribeCommand({
      TopicArn: topicArn,
      Protocol: "email",
      Endpoint: email,
      ReturnSubscriptionArn: true,
      Attributes: {
        FilterPolicy: JSON.stringify(filterPolicy),
      },
    })
  );

  const arn = res?.SubscriptionArn || "pending confirmation";
  const confirmed = isUsableSubscriptionArn(arn);
  return {
    subscriptionArn: confirmed ? arn : "pending confirmation",
    subscriptionStatus: confirmed ? "CONFIRMED" : "PENDING_CONFIRMATION",
  };
}

export async function updateSubscriptionFilterPolicy(subscriptionArn, { emailEnabled, categories }) {
  if (!isUsableSubscriptionArn(subscriptionArn)) {
    return { updated: false, reason: "PENDING_OR_MISSING_ARN" };
  }
  const filterPolicy = buildFilterPolicy({ emailEnabled, categories });
  await getSnsClient().send(
    new SetSubscriptionAttributesCommand({
      SubscriptionArn: subscriptionArn,
      AttributeName: "FilterPolicy",
      AttributeValue: JSON.stringify(filterPolicy),
    })
  );
  return { updated: true, filterPolicy };
}

/**
 * Reconciles pending SNS subscriptions, including the common AWS case where
 * SubscribeCommand returned "pending confirmation" without a usable ARN.
 */
export async function reconcileSnsSubscription({ email, currentArn }) {
  if (isUsableSubscriptionArn(currentArn)) {
    try {
      const res = await getSnsClient().send(
        new GetSubscriptionAttributesCommand({ SubscriptionArn: currentArn })
      );
      const pending = res?.Attributes?.PendingConfirmation;
      return {
        subscriptionStatus: pending === "true" ? "PENDING_CONFIRMATION" : "CONFIRMED",
        subscriptionArn: currentArn,
      };
    } catch (err) {
      if (err?.name === "NotFoundException") {
        return { subscriptionStatus: "UNSUBSCRIBED", subscriptionArn: null };
      }
      console.warn("SNS subscription attribute check failed:", err?.name || err);
      return { subscriptionStatus: "PENDING_CONFIRMATION", subscriptionArn: currentArn };
    }
  }

  const topicArn = getAlertsTopicArn();
  if (!topicArn || !email) {
    return { subscriptionStatus: "PENDING_CONFIRMATION", subscriptionArn: currentArn || null };
  }

  let nextToken;
  let pages = 0;
  try {
    do {
      pages += 1;
      const res = await getSnsClient().send(
        new ListSubscriptionsByTopicCommand({
          TopicArn: topicArn,
          ...(nextToken ? { NextToken: nextToken } : {}),
        })
      );
      const match = (res?.Subscriptions || []).find(
        (sub) =>
          sub.Protocol === "email" &&
          typeof sub.Endpoint === "string" &&
          sub.Endpoint.toLowerCase() === email.toLowerCase() &&
          isUsableSubscriptionArn(sub.SubscriptionArn)
      );
      if (match) {
        return {
          subscriptionStatus: "CONFIRMED",
          subscriptionArn: match.SubscriptionArn,
        };
      }
      nextToken = res?.NextToken;
    } while (nextToken && pages < MAX_LIST_SUBSCRIPTION_PAGES);
  } catch (err) {
    console.warn("SNS subscription reconciliation failed:", err?.name || err);
  }

  return { subscriptionStatus: "PENDING_CONFIRMATION", subscriptionArn: currentArn || null };
}

export async function unsubscribeFromSnsTopic({ email, subscriptionArn }) {
  let targetArn = subscriptionArn;
  if (!isUsableSubscriptionArn(targetArn) && email) {
    const reconciled = await reconcileSnsSubscription({ email, currentArn: targetArn });
    targetArn = reconciled.subscriptionArn;
  }

  if (!isUsableSubscriptionArn(targetArn)) {
    return { unsubscribed: true, pendingRemoved: true };
  }

  try {
    await getSnsClient().send(new UnsubscribeCommand({ SubscriptionArn: targetArn }));
    return { unsubscribed: true, pendingRemoved: false };
  } catch (err) {
    if (err?.name === "NotFoundException") {
      return { unsubscribed: true, alreadyRemoved: true };
    }
    throw err;
  }
}
