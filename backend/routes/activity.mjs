import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
import {
  ACTIVITY_SCOPE_GLOBAL,
  MAX_ACTIVITY_QUERY_PAGES,
  decodeActivityCursor,
  encodeActivityCursor,
  formatPublicActivityEvent,
  parseActivityLimit,
  validateEntityId,
  validateEntityType,
  validateEventType,
} from "../utils/activity.mjs";
import { isAdmin, requireAuth } from "../utils/auth.mjs";
import { badRequest, ok } from "../utils/response.mjs";

export async function listActivity({ query = {}, auth } = {}) {
  const authCheck = requireAuth(auth);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const viewer = authCheck.user;
  const scopedNonAdmin = Boolean(viewer && !isAdmin(viewer));

  const limitResult = parseActivityLimit(query.limit);
  if (!limitResult.ok) {
    return badRequest(limitResult.error.code, limitResult.error.message);
  }
  const limit = limitResult.value;

  let startKey;
  if (query.cursor !== undefined && query.cursor !== "") {
    const cursorResult = decodeActivityCursor(query.cursor);
    if (!cursorResult.ok) {
      return badRequest(cursorResult.error.code, cursorResult.error.message);
    }
    startKey = cursorResult.value;
  }

  const filterParts = [];
  const exprNames = { "#scope": "scope" };
  const exprValues = { ":scope": ACTIVITY_SCOPE_GLOBAL };

  if (query.eventType !== undefined && query.eventType !== "") {
    const result = validateEventType(query.eventType);
    if (!result.ok) {
      return badRequest(result.error.code, result.error.message);
    }
    filterParts.push("#eventType = :eventType");
    exprNames["#eventType"] = "eventType";
    exprValues[":eventType"] = result.value;
  }

  if (query.entityType !== undefined && query.entityType !== "") {
    const result = validateEntityType(query.entityType);
    if (!result.ok) {
      return badRequest(result.error.code, result.error.message);
    }
    filterParts.push("#entityType = :entityType");
    exprNames["#entityType"] = "entityType";
    exprValues[":entityType"] = result.value;
  }

  if (query.entityId !== undefined && query.entityId !== "") {
    const result = validateEntityId(query.entityId);
    if (!result.ok) {
      return badRequest(result.error.code, result.error.message);
    }
    filterParts.push("#entityId = :entityId");
    exprNames["#entityId"] = "entityId";
    exprValues[":entityId"] = result.value;
  }

  if (scopedNonAdmin) {
    filterParts.push(
      "(#ownerUserId = :viewerId OR #needOwnerUserId = :viewerId OR #stockOwnerUserId = :viewerId OR #volunteerUserId = :viewerId)"
    );
    exprNames["#ownerUserId"] = "ownerUserId";
    exprNames["#needOwnerUserId"] = "needOwnerUserId";
    exprNames["#stockOwnerUserId"] = "stockOwnerUserId";
    exprNames["#volunteerUserId"] = "volunteerUserId";
    exprValues[":viewerId"] = viewer.userId;
  }

  const hasFilter = filterParts.length > 0;
  const matched = [];
  let exclusiveStartKey = startKey;
  let nextCursor = null;
  let pagesFetched = 0;

  do {
    pagesFetched += 1;
    const remainingNeeded = limit - matched.length;
    const queryInput = {
      TableName: TABLES.ACTIVITY,
      KeyConditionExpression: "#scope = :scope",
      ScanIndexForward: false,
      Limit: hasFilter ? Math.max(remainingNeeded, 25) : remainingNeeded,
      ExpressionAttributeNames: exprNames,
      ExpressionAttributeValues: exprValues,
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      ...(hasFilter ? { FilterExpression: filterParts.join(" AND ") } : {}),
    };

    const result = await docClient.send(new QueryCommand(queryInput));
    const pageItems = Array.isArray(result.Items) ? result.Items : [];

    for (const item of pageItems) {
      if (matched.length < limit) {
        matched.push(item);
      } else {
        // More matching records exist beyond this page; resume after the last returned item.
        const lastReturned = matched[matched.length - 1];
        nextCursor = encodeActivityCursor(lastReturned);
        exclusiveStartKey = undefined;
        break;
      }
    }

    if (nextCursor) {
      break;
    }

    exclusiveStartKey = result.LastEvaluatedKey;
    if ((matched.length === limit || pagesFetched >= MAX_ACTIVITY_QUERY_PAGES) && exclusiveStartKey) {
      nextCursor = encodeActivityCursor(exclusiveStartKey);
      break;
    }
  } while (exclusiveStartKey);

  return ok({
    events: matched.map((item) => formatPublicActivityEvent(item, { viewer })),
    nextCursor,
  });
}
