import {
  GetCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
import {
  DEFAULT_NOTIFICATION_LIMIT,
  MAX_NOTIFICATION_LIMIT,
  MAX_NOTIFICATION_QUERY_PAGES,
  formatPublicNotification,
  isNotificationsEnabled,
  validateRecipientKey,
} from "../utils/notifications.mjs";
import { badRequest, errorResponse, notFound, ok } from "../utils/response.mjs";
import { parseJsonBody, validateId } from "../utils/validation.mjs";

const ALLOWED_PATCH_FIELDS = new Set(["recipientKey", "createdAt", "isRead"]);

function parseLimit(rawLimit) {
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") {
    return { ok: true, value: DEFAULT_NOTIFICATION_LIMIT };
  }
  if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit.trim())) {
    return {
      ok: false,
      error: {
        code: "INVALID_LIMIT",
        message: `limit must be an integer between 1 and ${MAX_NOTIFICATION_LIMIT}.`,
      },
    };
  }
  const value = Number(rawLimit.trim());
  if (!Number.isInteger(value) || value < 1 || value > MAX_NOTIFICATION_LIMIT) {
    return {
      ok: false,
      error: {
        code: "INVALID_LIMIT",
        message: `limit must be an integer between 1 and ${MAX_NOTIFICATION_LIMIT}.`,
      },
    };
  }
  return { ok: true, value };
}

function encodeCursor(lastKey) {
  if (!lastKey || typeof lastKey.sortKey !== "string") return null;
  return Buffer.from(JSON.stringify({ sortKey: lastKey.sortKey }), "utf8").toString("base64url");
}

function decodeCursor(rawCursor, recipientKey) {
  if (typeof rawCursor !== "string") {
    return { ok: false, error: { code: "INVALID_CURSOR", message: "cursor must be valid." } };
  }
  const trimmed = rawCursor.trim();
  if (!trimmed || trimmed.length > 512 || !/^[A-Za-z0-9\-_]+$/.test(trimmed)) {
    return { ok: false, error: { code: "INVALID_CURSOR", message: "cursor must be valid." } };
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(trimmed, "base64url").toString("utf8"));
  } catch {
    return { ok: false, error: { code: "INVALID_CURSOR", message: "cursor must be valid." } };
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.keys(parsed).length !== 1 ||
    typeof parsed.sortKey !== "string"
  ) {
    return { ok: false, error: { code: "INVALID_CURSOR", message: "cursor must be valid." } };
  }
  const parts = parsed.sortKey.split("#");
  if (parts.length !== 2 || Number.isNaN(Date.parse(parts[0])) || !parts[1]) {
    return { ok: false, error: { code: "INVALID_CURSOR", message: "cursor must be valid." } };
  }
  // Always pin recipientKey from query so a cursor cannot cross recipients.
  return { ok: true, value: { recipientKey, sortKey: parsed.sortKey } };
}

export async function listNotifications({ query = {} } = {}) {
  if (!isNotificationsEnabled()) {
    return ok({
      notifications: [],
      unreadCount: 0,
      unreadCountIsExact: true,
      nextCursor: null,
      notificationsEnabled: false,
      disabledReason:
        "In-app notifications are currently disabled (NOTIFICATIONS_ENABLED is not 'true').",
      identityNote:
        "Demo-level notifications: recipientKey is not securely authenticated until Phase 15 Cognito.",
    });
  }

  const recipientRes = validateRecipientKey(query.recipientKey);
  if (!recipientRes.ok) {
    return badRequest(recipientRes.error.code, recipientRes.error.message);
  }
  const recipientKey = recipientRes.value;

  const limitRes = parseLimit(query.limit);
  if (!limitRes.ok) {
    return badRequest(limitRes.error.code, limitRes.error.message);
  }
  const limit = limitRes.value;

  let startKey;
  if (query.cursor !== undefined && query.cursor !== "") {
    const cursorRes = decodeCursor(query.cursor, recipientKey);
    if (!cursorRes.ok) {
      return badRequest(cursorRes.error.code, cursorRes.error.message);
    }
    startKey = cursorRes.value;
  }

  let unreadOnly = false;
  if (query.unreadOnly !== undefined && query.unreadOnly !== "") {
    if (query.unreadOnly === "true") {
      unreadOnly = true;
    } else if (query.unreadOnly !== "false") {
      return badRequest("INVALID_INPUT", "unreadOnly must be 'true' or 'false'.");
    }
  }

  const matched = [];
  let exclusiveStartKey = startKey;
  let nextCursor = null;
  let pagesFetched = 0;

  const queryItemsPromise = (async () => {
    do {
      pagesFetched += 1;
      const remainingNeeded = limit - matched.length;
      const queryInput = {
        TableName: TABLES.NOTIFICATIONS,
        KeyConditionExpression: "#recipientKey = :recipientKey",
        ScanIndexForward: false,
        Limit: unreadOnly ? Math.max(remainingNeeded, 25) : remainingNeeded,
        ExpressionAttributeNames: {
          "#recipientKey": "recipientKey",
          ...(unreadOnly ? { "#isRead": "isRead" } : {}),
        },
        ExpressionAttributeValues: {
          ":recipientKey": recipientKey,
          ...(unreadOnly ? { ":false": false } : {}),
        },
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        ...(unreadOnly ? { FilterExpression: "#isRead = :false" } : {}),
      };

      const res = await docClient.send(new QueryCommand(queryInput));
      const pageItems = Array.isArray(res.Items) ? res.Items : [];

      for (const item of pageItems) {
        if (matched.length < limit) {
          matched.push(item);
        } else {
          nextCursor = encodeCursor(matched[matched.length - 1]);
          exclusiveStartKey = undefined;
          break;
        }
      }
      if (nextCursor) break;

      exclusiveStartKey = res.LastEvaluatedKey;
      if ((matched.length === limit || pagesFetched >= MAX_NOTIFICATION_QUERY_PAGES) && exclusiveStartKey) {
        nextCursor = encodeCursor(exclusiveStartKey);
        break;
      }
    } while (exclusiveStartKey);
  })();

  const unreadCountPromise = (async () => {
    let total = 0;
    let countStartKey;
    let countPages = 0;
    do {
      countPages += 1;
      const countRes = await docClient.send(
        new QueryCommand({
          TableName: TABLES.NOTIFICATIONS,
          KeyConditionExpression: "#recipientKey = :recipientKey",
          FilterExpression: "#isRead = :false",
          Select: "COUNT",
          ExpressionAttributeNames: {
            "#recipientKey": "recipientKey",
            "#isRead": "isRead",
          },
          ExpressionAttributeValues: {
            ":recipientKey": recipientKey,
            ":false": false,
          },
          ...(countStartKey ? { ExclusiveStartKey: countStartKey } : {}),
        })
      );
      total += countRes?.Count ?? 0;
      countStartKey = countRes?.LastEvaluatedKey;
    } while (countStartKey && countPages < MAX_NOTIFICATION_QUERY_PAGES);
    return {
      count: total,
      isExact: !countStartKey,
    };
  })();

  const [, unreadStats] = await Promise.all([queryItemsPromise, unreadCountPromise]);

  return ok({
    notifications: matched.map(formatPublicNotification),
    unreadCount: unreadStats.count,
    unreadCountIsExact: unreadStats.isExact,
    nextCursor,
    notificationsEnabled: true,
    identityNote:
      "Demo-level notifications: recipientKey is not securely authenticated until Phase 15 Cognito.",
  });
}

export async function markNotificationRead({ event, params }) {
  if (!isNotificationsEnabled()) {
    return errorResponse(
      503,
      "NOTIFICATIONS_DISABLED",
      "In-app notifications are currently disabled (NOTIFICATIONS_ENABLED is not 'true')."
    );
  }

  const idRes = validateId(params?.id, "id");
  if (!idRes.ok) {
    return badRequest(idRes.error.code, idRes.error.message);
  }
  const id = idRes.value;

  const bodyRes = parseJsonBody(event);
  if (!bodyRes.ok) {
    return badRequest(bodyRes.error.code, bodyRes.error.message);
  }
  const body = bodyRes.value;

  const disallowed = Object.keys(body).find((key) => !ALLOWED_PATCH_FIELDS.has(key));
  if (disallowed) {
    return badRequest(
      "INVALID_FIELD",
      `Field '${disallowed}' cannot be updated. Allowed fields: recipientKey, createdAt, isRead.`
    );
  }

  const recipientRes = validateRecipientKey(body.recipientKey);
  if (!recipientRes.ok) {
    return badRequest(recipientRes.error.code, recipientRes.error.message);
  }
  const recipientKey = recipientRes.value;

  if (typeof body.createdAt !== "string" || Number.isNaN(Date.parse(body.createdAt))) {
    return badRequest("INVALID_INPUT", "createdAt must be a valid ISO timestamp string.");
  }

  if (body.isRead !== true) {
    return badRequest("INVALID_INPUT", "isRead must be true.");
  }

  const sortKey = `${body.createdAt}#${id}`;
  const now = new Date().toISOString();

  try {
    const updated = await docClient.send(
      new UpdateCommand({
        TableName: TABLES.NOTIFICATIONS,
        Key: { recipientKey, sortKey },
        UpdateExpression: "SET #isRead = :true, #readAt = :now",
        ConditionExpression:
          "attribute_exists(#recipientKey) AND attribute_exists(#sortKey) AND #isRead = :false",
        ExpressionAttributeNames: {
          "#recipientKey": "recipientKey",
          "#sortKey": "sortKey",
          "#isRead": "isRead",
          "#readAt": "readAt",
        },
        ExpressionAttributeValues: {
          ":true": true,
          ":false": false,
          ":now": now,
        },
        ReturnValues: "ALL_NEW",
      })
    );
    return ok(formatPublicNotification(updated.Attributes));
  } catch (err) {
    if (err?.name !== "ConditionalCheckFailedException") {
      throw err;
    }

    const latestRes = await docClient.send(
      new GetCommand({
        TableName: TABLES.NOTIFICATIONS,
        Key: { recipientKey, sortKey },
        ConsistentRead: true,
      })
    );
    if (!latestRes.Item) {
      return notFound("NOTIFICATION_NOT_FOUND", `Notification '${id}' was not found.`);
    }
    // Idempotent mark-as-read: preserve original readAt.
    return ok(formatPublicNotification(latestRes.Item));
  }
}
