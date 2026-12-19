import { createHash } from "node:crypto";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";

export const ALL_VOLUNTEERS_RECIPIENT = "ROLE:ALL_VOLUNTEERS";
export const MAX_NOTIFICATION_QUERY_PAGES = 10;
export const DEFAULT_NOTIFICATION_LIMIT = 25;
export const MAX_NOTIFICATION_LIMIT = 100;

const MAX_RECIPIENT_LENGTH = 140;
const RECIPIENT_KEY_PATTERN = /^(ROLE:[A-Z_]+(?::[a-z0-9._-]+)?|USER:[A-Za-z0-9._-]+)$/;

export function normalizeRecipientSegment(name) {
  if (typeof name !== "string") return "";
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 80);
}

export function makeRoleRecipient(role, name) {
  const normalizedRole = String(role || "").toUpperCase();
  if (normalizedRole === "ALL_VOLUNTEERS") {
    return ALL_VOLUNTEERS_RECIPIENT;
  }
  const segment = normalizeRecipientSegment(name);
  if (!segment) return null;
  return `ROLE:${normalizedRole}:${segment}`;
}

export function validateRecipientKey(rawKey) {
  if (typeof rawKey !== "string") {
    return {
      ok: false,
      error: {
        code: "INVALID_RECIPIENT",
        message: "recipientKey is required and must be a valid string.",
      },
    };
  }
  const trimmed = rawKey.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_RECIPIENT_LENGTH ||
    !RECIPIENT_KEY_PATTERN.test(trimmed)
  ) {
    return {
      ok: false,
      error: {
        code: "INVALID_RECIPIENT",
        message:
          "recipientKey must match ROLE:<TYPE>:<slug>, ROLE:ALL_VOLUNTEERS, or USER:<id>.",
      },
    };
  }
  return { ok: true, value: trimmed };
}

export function deriveNotificationId(activityEventId, recipientKey) {
  const digest = createHash("sha256")
    .update(`${activityEventId}:${recipientKey}`)
    .digest("hex")
    .slice(0, 24);
  return `notif-${digest}`;
}

function buildRecipientsAndCopy(activityEvent) {
  const meta = activityEvent?.metadata || {};
  const item = meta.item || "supplies";
  const qty = meta.quantity;
  const shelter = meta.shelterName || "Shelter";
  const point = meta.collectionPoint || "Collection Point";
  const volunteer = meta.reportedActorName || "A volunteer";

  // Prefer verified Cognito sub recipients when present on authenticated events.
  const shelterRecipient =
    (activityEvent?.needOwnerUserId && `USER:${activityEvent.needOwnerUserId}`) ||
    (activityEvent?.entityType === "NEED" && activityEvent?.ownerUserId && `USER:${activityEvent.ownerUserId}`) ||
    makeRoleRecipient("SHELTER", meta.shelterName);
  const collectionRecipient =
    (activityEvent?.stockOwnerUserId && `USER:${activityEvent.stockOwnerUserId}`) ||
    (activityEvent?.entityType === "STOCK" && activityEvent?.ownerUserId && `USER:${activityEvent.ownerUserId}`) ||
    makeRoleRecipient("COLLECTION", meta.collectionPoint);
  const volunteerRecipient =
    (activityEvent?.volunteerUserId && `USER:${activityEvent.volunteerUserId}`) ||
    makeRoleRecipient("VOLUNTEER", meta.reportedActorName);

  switch (activityEvent?.eventType) {
    case "NEED_CREATED":
      return [
        {
          recipientKey: ALL_VOLUNTEERS_RECIPIENT,
          title: `New ${meta.urgency || ""} Need: ${item}`.replace(/\s+/g, " ").trim(),
          message: `${shelter} requested ${qty} ${item}.`,
        },
      ];
    case "NEED_CLOSED":
      return shelterRecipient
        ? [
            {
              recipientKey: shelterRecipient,
              title: `Need Closed: ${item}`,
              message: `Requirement for ${item} at ${shelter} is now closed to new claims.`,
            },
          ]
        : [];
    case "CLAIM_CREATED":
      return [
        shelterRecipient && {
          recipientKey: shelterRecipient,
          title: `Supplies Claimed: ${item}`,
          message: `${volunteer} claimed ${qty} ${item} from ${point} for ${shelter}.`,
        },
        collectionRecipient && {
          recipientKey: collectionRecipient,
          title: `Pickup Scheduled: ${item}`,
          message: `${volunteer} claimed ${qty} ${item} from ${point} for ${shelter}.`,
        },
      ].filter(Boolean);
    case "CLAIM_CANCELLED":
      return [
        shelterRecipient && {
          recipientKey: shelterRecipient,
          title: `Claim Cancelled: ${item}`,
          message: `${volunteer} cancelled a claim for ${qty} ${item} for ${shelter}.`,
        },
        collectionRecipient && {
          recipientKey: collectionRecipient,
          title: `Stock Restored: ${item}`,
          message: `${volunteer} cancelled a claim; ${qty} ${item} restored at ${point}.`,
        },
      ].filter(Boolean);
    case "CLAIM_PICKED_UP":
      return [
        shelterRecipient && {
          recipientKey: shelterRecipient,
          title: `Supplies Picked Up: ${item}`,
          message: `${volunteer} picked up ${qty} ${item} from ${point}.`,
        },
        collectionRecipient && {
          recipientKey: collectionRecipient,
          title: `Pickup Completed: ${item}`,
          message: `${volunteer} picked up ${qty} ${item} from ${point}.`,
        },
      ].filter(Boolean);
    case "CLAIM_DELIVERED":
      return [
        shelterRecipient && {
          recipientKey: shelterRecipient,
          title: `Supplies Delivered: ${item}`,
          message: `${volunteer} delivered ${qty} ${item} to ${shelter}.`,
        },
        volunteerRecipient && {
          recipientKey: volunteerRecipient,
          title: `Delivery Recorded: ${item}`,
          message: `Your delivery of ${qty} ${item} to ${shelter} has been recorded.`,
        },
      ].filter(Boolean);
    default:
      return [];
  }
}

export function buildNotificationsFromActivityEvent(activityEvent) {
  if (!activityEvent || !activityEvent.id || !activityEvent.createdAt) {
    return [];
  }
  const targets = buildRecipientsAndCopy(activityEvent);
  return targets.map((target) => {
    const id = deriveNotificationId(activityEvent.id, target.recipientKey);
    return {
      recipientKey: target.recipientKey,
      sortKey: `${activityEvent.createdAt}#${id}`,
      id,
      eventId: activityEvent.id,
      eventType: activityEvent.eventType,
      entityType: activityEvent.entityType,
      entityId: activityEvent.entityId,
      title: target.title,
      message: target.message,
      isRead: false,
      identityVerified: false,
      createdAt: activityEvent.createdAt,
    };
  });
}

export function formatPublicNotification(record) {
  return {
    id: record.id,
    eventId: record.eventId,
    eventType: record.eventType,
    entityType: record.entityType,
    entityId: record.entityId,
    title: record.title,
    message: record.message,
    isRead: Boolean(record.isRead),
    ...(record.readAt ? { readAt: record.readAt } : {}),
    isBroadcast: record.recipientKey === ALL_VOLUNTEERS_RECIPIENT,
    identityVerified: Boolean(record.identityVerified),
    createdAt: record.createdAt,
  };
}

export function buildBroadcastReadReceipt(userId, notificationId, readAt) {
  return {
    recipientKey: `USER:${userId}`,
    sortKey: `READ#${notificationId}`,
    recordType: "BROADCAST_READ",
    notificationId,
    readAt,
  };
}

export function isNotificationsEnabled() {
  return process.env.NOTIFICATIONS_ENABLED === "true";
}

/**
 * Best-effort post-commit notification writer.
 * MUST be called only AFTER the corresponding business transaction commits.
 * Failures are logged and never fail the business mutation.
 */
export async function emitNotificationsForActivityEvent(activityEvent) {
  if (!isNotificationsEnabled()) {
    return { emitted: 0, skipped: true };
  }

  const notifications = buildNotificationsFromActivityEvent(activityEvent);
  if (notifications.length === 0) {
    return { emitted: 0, skipped: false };
  }

  const results = await Promise.allSettled(
    notifications.map((item) =>
      docClient.send(
        new PutCommand({
          TableName: TABLES.NOTIFICATIONS,
          Item: item,
          ConditionExpression:
            "attribute_not_exists(#recipientKey) AND attribute_not_exists(#sortKey)",
          ExpressionAttributeNames: {
            "#recipientKey": "recipientKey",
            "#sortKey": "sortKey",
          },
        })
      )
    )
  );

  let emitted = 0;
  for (const res of results) {
    if (res.status === "fulfilled") {
      emitted += 1;
    } else if (res.reason?.name !== "ConditionalCheckFailedException") {
      console.warn(
        `Notification write failed for activity '${activityEvent?.id}':`,
        res.reason?.name || res.reason
      );
    }
  }
  return { emitted, skipped: false };
}
