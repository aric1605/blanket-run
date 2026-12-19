import {
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
import { isAdmin, requireAuth } from "../utils/auth.mjs";
import {
  ALL_VOLUNTEERS_RECIPIENT,
  DEFAULT_NOTIFICATION_LIMIT,
  MAX_NOTIFICATION_LIMIT,
  MAX_NOTIFICATION_QUERY_PAGES,
  buildBroadcastReadReceipt,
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

async function queryPartitionBounded(
  recipientKey,
  { filterUnread = false, limit = MAX_NOTIFICATION_LIMIT, sortKeyPrefix = null, sortKeyLessThan = null } = {}
) {
  const items = [];
  let startKey;
  let pages = 0;

  do {
    pages += 1;
    const exprNames = { "#recipientKey": "recipientKey" };
    const exprValues = { ":recipientKey": recipientKey };
    let keyCondition = "#recipientKey = :recipientKey";
    if (sortKeyPrefix) {
      keyCondition += " AND begins_with(#sortKey, :skPrefix)";
      exprNames["#sortKey"] = "sortKey";
      exprValues[":skPrefix"] = sortKeyPrefix;
    } else if (sortKeyLessThan) {
      keyCondition += " AND #sortKey < :skUpper";
      exprNames["#sortKey"] = "sortKey";
      exprValues[":skUpper"] = sortKeyLessThan;
    }

    const input = {
      TableName: TABLES.NOTIFICATIONS,
      KeyConditionExpression: keyCondition,
      ScanIndexForward: false,
      Limit: limit,
      ExpressionAttributeNames: exprNames,
      ExpressionAttributeValues: exprValues,
      ...(startKey ? { ExclusiveStartKey: startKey } : {}),
    };
    if (filterUnread) {
      input.FilterExpression = "#isRead = :false";
      exprNames["#isRead"] = "isRead";
      exprValues[":false"] = false;
    }

    const res = await docClient.send(new QueryCommand(input));
    if (Array.isArray(res.Items)) {
      items.push(...res.Items);
    }
    startKey = res.LastEvaluatedKey;
  } while (startKey && pages < MAX_NOTIFICATION_QUERY_PAGES && items.length < limit);

  return { items, hasMore: Boolean(startKey) };
}

export async function listNotifications({ query = {}, auth } = {}) {
  const authCheck = requireAuth(auth);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const viewer = authCheck.user;

  if (!isNotificationsEnabled()) {
    return ok({
      notifications: [],
      unreadCount: 0,
      unreadCountIsExact: true,
      nextCursor: null,
      notificationsEnabled: false,
      disabledReason:
        "In-app notifications are currently disabled (NOTIFICATIONS_ENABLED is not 'true').",
      identityNote: viewer
        ? "Notifications are isolated to your authenticated identity."
        : "Demo-level notifications: recipientKey is not securely authenticated until Phase 15 Cognito.",
    });
  }

  const limitRes = parseLimit(query.limit);
  if (!limitRes.ok) {
    return badRequest(limitRes.error.code, limitRes.error.message);
  }
  const limit = limitRes.value;

  let unreadOnly = false;
  if (query.unreadOnly !== undefined && query.unreadOnly !== "") {
    if (query.unreadOnly === "true") {
      unreadOnly = true;
    } else if (query.unreadOnly !== "false") {
      return badRequest("INVALID_INPUT", "unreadOnly must be 'true' or 'false'.");
    }
  }

  // In REQUIRED auth mode, non-admins NEVER control recipientKey; identity comes strictly from JWT sub.
  if (viewer && !(isAdmin(viewer) && query.recipientKey)) {
    const personalKey = `USER:${viewer.userId}`;
    const wantsBroadcast = viewer.roles.includes("VOLUNTEER") || isAdmin(viewer);

    const [personalRes, broadcastRes, receiptsRes] = await Promise.all([
      // Exclude "READ#..." receipts at the KeyCondition level ("2026..." < "READ") so receipts
      // never consume the personal notification limit under ScanIndexForward: false.
      queryPartitionBounded(personalKey, {
        sortKeyLessThan: "READ",
        limit: MAX_NOTIFICATION_LIMIT,
      }),
      wantsBroadcast
        ? queryPartitionBounded(ALL_VOLUNTEERS_RECIPIENT, { limit: MAX_NOTIFICATION_LIMIT })
        : Promise.resolve({ items: [], hasMore: false }),
      wantsBroadcast
        ? queryPartitionBounded(personalKey, { sortKeyPrefix: "READ#", limit: MAX_NOTIFICATION_LIMIT })
        : Promise.resolve({ items: [], hasMore: false }),
    ]);

    const readReceipts = new Map();
    for (const receipt of receiptsRes.items) {
      if (receipt.recordType === "BROADCAST_READ" && receipt.notificationId) {
        readReceipts.set(receipt.notificationId, receipt.readAt);
      }
    }

    const personalNotifications = personalRes.items
      .filter((item) => item.recordType !== "BROADCAST_READ")
      .map((item) => ({ ...item, identityVerified: true }));

    const broadcastNotifications = broadcastRes.items.map((item) => {
      const readAt = readReceipts.get(item.id);
      return {
        ...item,
        isRead: Boolean(readAt),
        ...(readAt ? { readAt } : {}),
        identityVerified: true,
      };
    });

    const combined = [...personalNotifications, ...broadcastNotifications].sort((a, b) => {
      const timeDiff = (Date.parse(b.createdAt || "") || 0) - (Date.parse(a.createdAt || "") || 0);
      if (timeDiff !== 0) return timeDiff;
      return String(b.id).localeCompare(String(a.id));
    });

    const unreadCount = combined.filter((item) => !item.isRead).length;
    const filtered = unreadOnly ? combined.filter((item) => !item.isRead) : combined;
    const sliceTruncated = filtered.length > limit;
    const isTruncated = Boolean(
      personalRes.hasMore || broadcastRes.hasMore || receiptsRes.hasMore || sliceTruncated
    );
    const unreadCountIsExact = !personalRes.hasMore && !broadcastRes.hasMore && !receiptsRes.hasMore;

    return ok({
      notifications: filtered.slice(0, limit).map(formatPublicNotification),
      unreadCount,
      unreadCountIsExact,
      isTruncated,
      hasMore: isTruncated,
      personalTruncated: personalRes.hasMore,
      broadcastTruncated: broadcastRes.hasMore,
      receiptsTruncated: receiptsRes.hasMore,
      nextCursor: null,
      paginationNote:
        "Authenticated notifications currently merge up to 100 personal and 100 broadcast items per request. Unified cross-partition cursor pagination is not yet implemented.",
      notificationsEnabled: true,
      identityNote: "Notifications are isolated to your authenticated identity.",
    });
  }

  const recipientRes = validateRecipientKey(query.recipientKey);
  if (!recipientRes.ok) {
    return badRequest(recipientRes.error.code, recipientRes.error.message);
  }
  const recipientKey = recipientRes.value;

  let startKey;
  if (query.cursor !== undefined && query.cursor !== "") {
    const cursorRes = decodeCursor(query.cursor, recipientKey);
    if (!cursorRes.ok) {
      return badRequest(cursorRes.error.code, cursorRes.error.message);
    }
    startKey = cursorRes.value;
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

export async function markNotificationRead({ event, params, auth }) {
  const authCheck = requireAuth(auth);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const viewer = authCheck.user;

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

  if (typeof body.createdAt !== "string" || Number.isNaN(Date.parse(body.createdAt))) {
    return badRequest("INVALID_INPUT", "createdAt must be a valid ISO timestamp string.");
  }

  if (body.isRead !== true) {
    return badRequest("INVALID_INPUT", "isRead must be true.");
  }

  const sortKey = `${body.createdAt}#${id}`;
  const now = new Date().toISOString();

  // In REQUIRED auth mode, non-admins can ONLY mark their own personal notifications or write a per-user broadcast receipt.
  if (viewer && !isAdmin(viewer)) {
    const personalKey = `USER:${viewer.userId}`;
    try {
      const updated = await docClient.send(
        new UpdateCommand({
          TableName: TABLES.NOTIFICATIONS,
          Key: { recipientKey: personalKey, sortKey },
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
      return ok(formatPublicNotification({ ...updated.Attributes, identityVerified: true }));
    } catch (err) {
      if (err?.name !== "ConditionalCheckFailedException") {
        throw err;
      }

      const personalLatest = await docClient.send(
        new GetCommand({
          TableName: TABLES.NOTIFICATIONS,
          Key: { recipientKey: personalKey, sortKey },
          ConsistentRead: true,
        })
      );
      if (personalLatest.Item) {
        return ok(formatPublicNotification({ ...personalLatest.Item, identityVerified: true }));
      }
    }

    // Check whether this ID refers to a VOLUNTEER broadcast notification and store a per-user read receipt.
    if (viewer.roles.includes("VOLUNTEER")) {
      const broadcastRes = await docClient.send(
        new GetCommand({
          TableName: TABLES.NOTIFICATIONS,
          Key: { recipientKey: ALL_VOLUNTEERS_RECIPIENT, sortKey },
          ConsistentRead: true,
        })
      );
      if (broadcastRes.Item) {
        const receipt = buildBroadcastReadReceipt(viewer.userId, id, now);
        let finalReadAt = now;
        try {
          await docClient.send(
            new PutCommand({
              TableName: TABLES.NOTIFICATIONS,
              Item: receipt,
              ConditionExpression:
                "attribute_not_exists(#recipientKey) AND attribute_not_exists(#sortKey)",
              ExpressionAttributeNames: {
                "#recipientKey": "recipientKey",
                "#sortKey": "sortKey",
              },
            })
          );
        } catch (err) {
          if (err?.name !== "ConditionalCheckFailedException") {
            throw err;
          }
          const existingReceipt = await docClient.send(
            new GetCommand({
              TableName: TABLES.NOTIFICATIONS,
              Key: { recipientKey: receipt.recipientKey, sortKey: receipt.sortKey },
              ConsistentRead: true,
            })
          );
          if (existingReceipt.Item?.readAt) {
            finalReadAt = existingReceipt.Item.readAt;
          }
        }
        return ok(
          formatPublicNotification({
            ...broadcastRes.Item,
            isRead: true,
            readAt: finalReadAt,
            identityVerified: true,
          })
        );
      }
    }

    return notFound("NOTIFICATION_NOT_FOUND", `Notification '${id}' was not found.`);
  }

  const recipientRes = validateRecipientKey(body.recipientKey);
  if (!recipientRes.ok) {
    return badRequest(recipientRes.error.code, recipientRes.error.message);
  }
  const recipientKey = recipientRes.value;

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
