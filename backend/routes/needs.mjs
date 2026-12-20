import { randomBytes } from "node:crypto";
import {
  GetCommand,
  ScanCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
import {
  buildActivityEvent,
  buildActivityPutTransactItem,
} from "../utils/activity.mjs";
import {
  canMutateOwnedRecord,
  findDisallowedOwnershipField,
  forbidden,
  isAdmin,
  requireAuth,
} from "../utils/auth.mjs";
import { emitNotificationsForActivityEvent } from "../utils/notifications.mjs";
import { publishExternalNotificationForEvent } from "../utils/sns.mjs";
import { locationsEqual, validateLocation } from "../utils/location.mjs";
import {
  applyLocationPrivacy,
  loadLinkedEntityIdsForVolunteer,
  stripPrivateOwnershipFields,
} from "../utils/privacy.mjs";
import {
  badRequest,
  conflict,
  created,
  notFound,
  ok,
} from "../utils/response.mjs";
import {
  parseJsonBody,
  validateId,
  validateItem,
  validateNonEmptyString,
  validateQuantity,
  validateUrgency,
} from "../utils/validation.mjs";

const URGENCY_RANK = Object.freeze({
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
});

const ALLOWED_PATCH_FIELDS = new Set(["quantity", "urgency", "isClosed", "location"]);

function isTransactionConflict(err) {
  return (
    err?.name === "TransactionCanceledException" ||
    err?.name === "TransactionConflictException"
  );
}

export function deriveNeedStatus(need) {
  if (need.deliveredQuantity === need.quantity) {
    return "FULFILLED";
  }
  if (need.isClosed === true) {
    return "CLOSED";
  }
  if (need.allocatedQuantity === need.quantity) {
    return "FULLY_RESERVED";
  }
  if (need.allocatedQuantity > 0) {
    return "PARTIALLY_RESERVED";
  }
  return "OPEN";
}

function withDerivedStatus(need) {
  return {
    ...need,
    status: deriveNeedStatus(need),
  };
}

function sortNeeds(needs) {
  return [...needs].sort((a, b) => {
    const rankA = URGENCY_RANK[a.urgency] ?? 99;
    const rankB = URGENCY_RANK[b.urgency] ?? 99;
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    const timeA = Date.parse(a.createdAt || "") || 0;
    const timeB = Date.parse(b.createdAt || "") || 0;
    return timeB - timeA;
  });
}

function generateNeedId() {
  return `need-${randomBytes(4).toString("hex")}`;
}

async function readNeedAfterCommit(id, fallback) {
  try {
    const latestRes = await docClient.send(
      new GetCommand({
        TableName: TABLES.NEEDS,
        Key: { id },
        ConsistentRead: true,
      })
    );
    if (latestRes.Item) {
      return { item: latestRes.Item, isEstimated: false };
    }
  } catch (err) {
    console.warn(`Post-commit read failed for need '${id}':`, err?.name || err);
  }
  return { item: fallback, isEstimated: true };
}

function buildNeedMutationResponse(readResult) {
  const payload = withDerivedStatus(readResult.item);
  if (readResult.isEstimated) {
    payload.isEstimated = true;
    payload.refreshRecommended = true;
  }
  return ok(payload);
}

function appendLocationExpression(setParts, removeParts, exprNames, exprValues, locationValue) {
  exprNames["#location"] = "location";
  if (locationValue === null) {
    removeParts.push("#location");
  } else {
    setParts.push("#location = :location");
    exprValues[":location"] = locationValue;
  }
}

function buildUpdateExpression(setParts, removeParts) {
  const clauses = [];
  if (setParts.length > 0) clauses.push(`SET ${setParts.join(", ")}`);
  if (removeParts.length > 0) clauses.push(`REMOVE ${removeParts.join(", ")}`);
  return clauses.join(" ");
}

export async function listNeeds({ auth } = {}) {
  const authCheck = requireAuth(auth);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const viewer = authCheck.user;

  const items = [];
  let exclusiveStartKey;

  do {
    const result = await docClient.send(
      new ScanCommand({
        TableName: TABLES.NEEDS,
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    );
    if (Array.isArray(result.Items)) {
      items.push(...result.Items);
    }
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);

  let linkedNeedIds = null;
  if (viewer && !isAdmin(viewer)) {
    const linked = await loadLinkedEntityIdsForVolunteer(viewer);
    linkedNeedIds = linked.needIds;
  }

  const formatted = sortNeeds(items).map((item) => {
    const withStatus = withDerivedStatus(item);
    if (!viewer) return withStatus;
    const redacted = applyLocationPrivacy(withStatus, viewer, linkedNeedIds);
    const canManage = canMutateOwnedRecord(viewer, item.ownerUserId);
    const safeItem = isAdmin(viewer) ? redacted : stripPrivateOwnershipFields(redacted);
    return {
      ...safeItem,
      canEdit: canManage && item.isClosed !== true,
      canClose: canManage && item.isClosed !== true,
    };
  });

  return ok({ needs: formatted });
}

export async function createNeed({ event, auth }) {
  const authCheck = requireAuth(auth, ["SHELTER", "ADMIN"]);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const actor = authCheck.user;

  const bodyResult = parseJsonBody(event);
  if (!bodyResult.ok) {
    return badRequest(bodyResult.error.code, bodyResult.error.message);
  }
  const body = bodyResult.value;

  const disallowedOwnerField = findDisallowedOwnershipField(body);
  if (disallowedOwnerField) {
    return badRequest(
      "INVALID_FIELD",
      `Field '${disallowedOwnerField}' cannot be supplied by the client.`
    );
  }

  const shelterResult = validateNonEmptyString(body.shelterName, "shelterName");
  if (!shelterResult.ok) {
    return badRequest(shelterResult.error.code, shelterResult.error.message);
  }

  const itemResult = validateItem(body.item);
  if (!itemResult.ok) {
    return badRequest(itemResult.error.code, itemResult.error.message);
  }

  const quantityResult = validateQuantity(body.quantity, "quantity");
  if (!quantityResult.ok) {
    return badRequest(quantityResult.error.code, quantityResult.error.message);
  }

  const urgencyResult = validateUrgency(body.urgency);
  if (!urgencyResult.ok) {
    return badRequest(urgencyResult.error.code, urgencyResult.error.message);
  }

  const locationResult = validateLocation(body.location);
  if (!locationResult.ok) {
    return badRequest(locationResult.error.code, locationResult.error.message);
  }

  const now = new Date().toISOString();
  const need = {
    id: generateNeedId(),
    shelterName: shelterResult.value,
    item: itemResult.value,
    quantity: quantityResult.value,
    allocatedQuantity: 0,
    remainingQuantity: quantityResult.value,
    deliveredQuantity: 0,
    urgency: urgencyResult.value,
    ...(locationResult.value ? { location: locationResult.value } : {}),
    ...(actor ? { ownerUserId: actor.userId, ownerDisplayName: actor.displayName } : {}),
    createdAt: now,
    updatedAt: now,
  };

  const activityEvent = buildActivityEvent({
    eventType: "NEED_CREATED",
    entityType: "NEED",
    entityId: need.id,
    createdAt: now,
    ownership: actor ? { ownerUserId: actor.userId } : {},
    metadata: {
      shelterName: need.shelterName,
      item: need.item,
      quantity: need.quantity,
      urgency: need.urgency,
    },
  });

  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: TABLES.NEEDS,
              Item: need,
              ConditionExpression: "attribute_not_exists(#id)",
              ExpressionAttributeNames: { "#id": "id" },
            },
          },
          buildActivityPutTransactItem(activityEvent),
        ],
      })
    );
  } catch (err) {
    if (isTransactionConflict(err)) {
      const reasons = err.CancellationReasons || [];
      if (reasons[1]?.Code === "ConditionalCheckFailed") {
        return conflict(
          "ACTIVITY_CONFLICT",
          "Activity event could not be recorded due to a conflict. Please retry."
        );
      }
      if (reasons[0]?.Code === "ConditionalCheckFailed") {
        return conflict("DUPLICATE_ID", "Need ID conflict. Please retry.");
      }
      return conflict(
        "CONFLICT",
        "Need could not be created due to a concurrent update. Please retry."
      );
    }
    throw err;
  }

  await emitNotificationsForActivityEvent(activityEvent);
  if (need.urgency === "HIGH") {
    await publishExternalNotificationForEvent({
      category: "URGENT_NEED",
      eventId: activityEvent.id,
      event: activityEvent,
    });
  }
  return created(withDerivedStatus(need));
}

export async function updateNeed({ event, params, auth }) {
  const authCheck = requireAuth(auth, ["SHELTER", "ADMIN"]);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const actor = authCheck.user;
  const requireOwnershipCondition = Boolean(actor && !isAdmin(actor));

  const idResult = validateId(params?.id, "id");
  if (!idResult.ok) {
    return badRequest(idResult.error.code, idResult.error.message);
  }
  const id = idResult.value;

  const bodyResult = parseJsonBody(event);
  if (!bodyResult.ok) {
    return badRequest(bodyResult.error.code, bodyResult.error.message);
  }
  const body = bodyResult.value;

  const keys = Object.keys(body);
  if (keys.length === 0) {
    return badRequest(
      "NO_UPDATES",
      "At least one of quantity, urgency, isClosed, or location must be provided."
    );
  }

  const disallowedKey = keys.find((key) => !ALLOWED_PATCH_FIELDS.has(key));
  if (disallowedKey) {
    return badRequest(
      "INVALID_FIELD",
      `Field '${disallowedKey}' cannot be updated. Allowed fields: quantity, urgency, isClosed, location.`
    );
  }

  const hasQuantity = body.quantity !== undefined;
  const hasUrgency = body.urgency !== undefined;
  const hasIsClosed = body.isClosed !== undefined;
  const hasLocation = body.location !== undefined;

  if (!hasQuantity && !hasUrgency && !hasIsClosed && !hasLocation) {
    return badRequest(
      "NO_UPDATES",
      "At least one of quantity, urgency, isClosed, or location must be provided."
    );
  }

  const now = new Date().toISOString();

  // Need closure is an explicit, single-purpose idempotent update.
  if (hasIsClosed) {
    if (hasQuantity || hasUrgency || hasLocation) {
      return badRequest(
        "INVALID_FIELD",
        "isClosed must be updated in a separate request without quantity, urgency, or location."
      );
    }
    if (body.isClosed !== true) {
      return badRequest(
        "INVALID_INPUT",
        "isClosed must be true. Reopening closed needs is not supported."
      );
    }

    const existingResult = await docClient.send(
      new GetCommand({
        TableName: TABLES.NEEDS,
        Key: { id },
        ConsistentRead: true,
      })
    );
    const existing = existingResult.Item;
    if (!existing) {
      return notFound("NEED_NOT_FOUND", `Need '${id}' was not found.`);
    }
    if (actor && !canMutateOwnedRecord(actor, existing.ownerUserId)) {
      return forbidden("You do not have permission to close this need.");
    }
    if (existing.isClosed === true) {
      return ok(withDerivedStatus(existing));
    }

    const activityEvent = buildActivityEvent({
      eventType: "NEED_CLOSED",
      entityType: "NEED",
      entityId: id,
      createdAt: now,
      ownership: existing.ownerUserId ? { ownerUserId: existing.ownerUserId } : {},
      metadata: {
        shelterName: existing.shelterName,
        item: existing.item,
        quantity: existing.quantity,
        allocatedQuantity: existing.allocatedQuantity,
        deliveredQuantity: existing.deliveredQuantity,
      },
    });

    try {
      await docClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: TABLES.NEEDS,
                Key: { id },
                UpdateExpression:
                  "SET #isClosed = :isClosed, #closedAt = :now, #updatedAt = :now",
                ConditionExpression: requireOwnershipCondition
                  ? "attribute_exists(#id) AND #ownerUserId = :actorUserId AND (attribute_not_exists(#isClosed) OR #isClosed = :false)"
                  : "attribute_exists(#id) AND (attribute_not_exists(#isClosed) OR #isClosed = :false)",
                ExpressionAttributeNames: {
                  "#id": "id",
                  ...(requireOwnershipCondition ? { "#ownerUserId": "ownerUserId" } : {}),
                  "#isClosed": "isClosed",
                  "#closedAt": "closedAt",
                  "#updatedAt": "updatedAt",
                },
                ExpressionAttributeValues: {
                  ...(requireOwnershipCondition ? { ":actorUserId": actor.userId } : {}),
                  ":isClosed": true,
                  ":false": false,
                  ":now": now,
                },
              },
            },
            buildActivityPutTransactItem(activityEvent),
          ],
        })
      );
    } catch (err) {
      if (!isTransactionConflict(err)) {
        throw err;
      }

      const reasons = err.CancellationReasons || [];
      if (reasons[1]?.Code === "ConditionalCheckFailed") {
        return conflict(
          "ACTIVITY_CONFLICT",
          "Activity event could not be recorded due to a conflict. Please retry."
        );
      }
      if (reasons[0]?.Code === "ConditionalCheckFailed" || reasons.length === 0) {
        const latestResult = await docClient.send(
          new GetCommand({
            TableName: TABLES.NEEDS,
            Key: { id },
            ConsistentRead: true,
          })
        );
        if (!latestResult.Item) {
          return notFound("NEED_NOT_FOUND", `Need '${id}' was not found.`);
        }
        if (latestResult.Item.isClosed === true) {
          return ok(withDerivedStatus(latestResult.Item));
        }
      }
      return conflict(
        "CONFLICT",
        "Need was modified concurrently. Please retry."
      );
    }

    const fallbackClosed = {
      ...existing,
      isClosed: true,
      closedAt: now,
      updatedAt: now,
    };
    await emitNotificationsForActivityEvent(activityEvent);
    return buildNeedMutationResponse(await readNeedAfterCommit(id, fallbackClosed));
  }

  let newQuantity;
  if (hasQuantity) {
    const quantityResult = validateQuantity(body.quantity, "quantity");
    if (!quantityResult.ok) {
      return badRequest(quantityResult.error.code, quantityResult.error.message);
    }
    newQuantity = quantityResult.value;
  }

  let newUrgency;
  if (hasUrgency) {
    const urgencyResult = validateUrgency(body.urgency);
    if (!urgencyResult.ok) {
      return badRequest(urgencyResult.error.code, urgencyResult.error.message);
    }
    newUrgency = urgencyResult.value;
  }

  let newLocation;
  if (hasLocation) {
    const locationResult = validateLocation(body.location);
    if (!locationResult.ok) {
      return badRequest(locationResult.error.code, locationResult.error.message);
    }
    newLocation = locationResult.value;
  }

  // Non-quantity update (urgency and/or location).
  if (!hasQuantity) {
    const existingResult = await docClient.send(
      new GetCommand({
        TableName: TABLES.NEEDS,
        Key: { id },
        ConsistentRead: true,
      })
    );
    const existing = existingResult.Item;
    if (!existing) {
      return notFound("NEED_NOT_FOUND", `Need '${id}' was not found.`);
    }
    if (actor && !canMutateOwnedRecord(actor, existing.ownerUserId)) {
      return forbidden("You do not have permission to update this need.");
    }
    if (existing.isClosed === true) {
      return conflict("NEED_CLOSED", `Cannot update closed need '${id}'.`);
    }

    const urgencyChanged = hasUrgency && existing.urgency !== newUrgency;
    const locationChanged = hasLocation && !locationsEqual(existing.location, newLocation);
    if (!urgencyChanged && !locationChanged) {
      return ok(withDerivedStatus(existing));
    }

    const setParts = ["#updatedAt = :updatedAt"];
    const removeParts = [];
    const conditionParts = [
      "attribute_exists(#id)",
      "(attribute_not_exists(#isClosed) OR #isClosed = :false)",
    ];
    const exprNames = {
      "#id": "id",
      "#isClosed": "isClosed",
      "#updatedAt": "updatedAt",
    };
    const exprValues = {
      ":false": false,
      ":updatedAt": now,
    };
    if (requireOwnershipCondition) {
      conditionParts.push("#ownerUserId = :actorUserId");
      exprNames["#ownerUserId"] = "ownerUserId";
      exprValues[":actorUserId"] = actor.userId;
    }

    if (urgencyChanged) {
      setParts.push("#urgency = :urgency");
      conditionParts.push("#urgency = :expectedUrgency");
      exprNames["#urgency"] = "urgency";
      exprValues[":urgency"] = newUrgency;
      exprValues[":expectedUrgency"] = existing.urgency;
    }
    if (locationChanged) {
      appendLocationExpression(setParts, removeParts, exprNames, exprValues, newLocation);
    }

    const activityEvent = buildActivityEvent({
      eventType: "NEED_UPDATED",
      entityType: "NEED",
      entityId: id,
      createdAt: now,
      ownership: existing.ownerUserId ? { ownerUserId: existing.ownerUserId } : {},
      metadata: {
        shelterName: existing.shelterName,
        item: existing.item,
        ...(urgencyChanged
          ? { previousUrgency: existing.urgency, urgency: newUrgency }
          : {}),
      },
    });

    try {
      await docClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: TABLES.NEEDS,
                Key: { id },
                UpdateExpression: buildUpdateExpression(setParts, removeParts),
                ConditionExpression: conditionParts.join(" AND "),
                ExpressionAttributeNames: exprNames,
                ExpressionAttributeValues: exprValues,
              },
            },
            buildActivityPutTransactItem(activityEvent),
          ],
        })
      );
    } catch (err) {
      if (!isTransactionConflict(err)) {
        throw err;
      }

      const reasons = err.CancellationReasons || [];
      if (reasons[1]?.Code === "ConditionalCheckFailed") {
        return conflict(
          "ACTIVITY_CONFLICT",
          "Activity event could not be recorded due to a conflict. Please retry."
        );
      }

      const latestResult = await docClient.send(
        new GetCommand({
          TableName: TABLES.NEEDS,
          Key: { id },
          ConsistentRead: true,
        })
      );
      if (!latestResult.Item) {
        return notFound("NEED_NOT_FOUND", `Need '${id}' was not found.`);
      }
      if (latestResult.Item.isClosed === true) {
        return conflict("NEED_CLOSED", `Cannot update closed need '${id}'.`);
      }
      return conflict(
        "CONFLICT",
        "Need was modified concurrently. Please retry."
      );
    }

    const fallbackUpdated = {
      ...existing,
      ...(urgencyChanged ? { urgency: newUrgency } : {}),
      updatedAt: now,
    };
    if (locationChanged) {
      if (newLocation === null) {
        delete fallbackUpdated.location;
      } else {
        fallbackUpdated.location = newLocation;
      }
    }
    return buildNeedMutationResponse(await readNeedAfterCommit(id, fallbackUpdated));
  }

  // Quantity update (with optional urgency and/or location).
  const existingResult = await docClient.send(
    new GetCommand({
      TableName: TABLES.NEEDS,
      Key: { id },
    })
  );

  const existing = existingResult.Item;
  if (!existing) {
    return notFound("NEED_NOT_FOUND", `Need '${id}' was not found.`);
  }
  if (actor && !canMutateOwnedRecord(actor, existing.ownerUserId)) {
    return forbidden("You do not have permission to update this need.");
  }
  if (existing.isClosed === true) {
    return conflict("NEED_CLOSED", `Cannot update closed need '${id}'.`);
  }
  if (existing.allocatedQuantity < existing.deliveredQuantity) {
    return conflict(
      "INVALID_QUANTITY_INVARIANT",
      "Cannot edit need because allocatedQuantity is less than deliveredQuantity."
    );
  }
  if (newQuantity < existing.allocatedQuantity) {
    return conflict(
      "INVALID_QUANTITY_REDUCTION",
      `Cannot reduce quantity below allocatedQuantity (${existing.allocatedQuantity}).`
    );
  }

  const delta = newQuantity - existing.quantity;
  const urgencyChanged = hasUrgency && newUrgency !== existing.urgency;
  const locationChanged = hasLocation && !locationsEqual(existing.location, newLocation);

  if (delta === 0 && !urgencyChanged && !locationChanged) {
    return ok(withDerivedStatus(existing));
  }

  const setParts = ["#updatedAt = :updatedAt"];
  const removeParts = [];
  const conditionParts = [
    "attribute_exists(#id)",
    "#quantity = :expectedQuantity",
    "#allocatedQuantity <= :newQuantity",
    "#deliveredQuantity <= :newQuantity",
    "(attribute_not_exists(#isClosed) OR #isClosed = :false)",
  ];
  const exprNames = {
    "#id": "id",
    "#quantity": "quantity",
    "#allocatedQuantity": "allocatedQuantity",
    "#deliveredQuantity": "deliveredQuantity",
    "#isClosed": "isClosed",
    "#updatedAt": "updatedAt",
  };
  const exprValues = {
    ":expectedQuantity": existing.quantity,
    ":newQuantity": newQuantity,
    ":false": false,
    ":updatedAt": now,
  };
  if (requireOwnershipCondition) {
    conditionParts.push("#ownerUserId = :actorUserId");
    exprNames["#ownerUserId"] = "ownerUserId";
    exprValues[":actorUserId"] = actor.userId;
  }

  if (urgencyChanged) {
    setParts.push("#urgency = :urgency");
    conditionParts.push("#urgency = :expectedUrgency");
    exprNames["#urgency"] = "urgency";
    exprValues[":urgency"] = newUrgency;
    exprValues[":expectedUrgency"] = existing.urgency;
  }

  if (locationChanged) {
    appendLocationExpression(setParts, removeParts, exprNames, exprValues, newLocation);
  }

  if (delta > 0) {
    setParts.push(
      "#quantity = :newQuantity",
      "#remainingQuantity = #remainingQuantity + :delta"
    );
    exprNames["#remainingQuantity"] = "remainingQuantity";
    exprValues[":delta"] = delta;
  } else if (delta < 0) {
    const decrease = -delta;
    setParts.push(
      "#quantity = :newQuantity",
      "#remainingQuantity = #remainingQuantity - :decrease"
    );
    conditionParts.push("#remainingQuantity >= :decrease");
    exprNames["#remainingQuantity"] = "remainingQuantity";
    exprValues[":decrease"] = decrease;
  }

  const activityEvent = buildActivityEvent({
    eventType: "NEED_UPDATED",
    entityType: "NEED",
    entityId: id,
    createdAt: now,
    ownership: existing.ownerUserId ? { ownerUserId: existing.ownerUserId } : {},
    metadata: {
      shelterName: existing.shelterName,
      item: existing.item,
      ...(delta !== 0
        ? { previousQuantity: existing.quantity, quantity: newQuantity, delta }
        : {}),
      ...(urgencyChanged
        ? { previousUrgency: existing.urgency, urgency: newUrgency }
        : {}),
    },
  });

  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: TABLES.NEEDS,
              Key: { id },
              UpdateExpression: buildUpdateExpression(setParts, removeParts),
              ConditionExpression: conditionParts.join(" AND "),
              ExpressionAttributeNames: exprNames,
              ExpressionAttributeValues: exprValues,
            },
          },
          buildActivityPutTransactItem(activityEvent),
        ],
      })
    );
  } catch (err) {
    if (!isTransactionConflict(err)) {
      throw err;
    }

    const reasons = err.CancellationReasons || [];
    if (reasons[1]?.Code === "ConditionalCheckFailed") {
      return conflict(
        "ACTIVITY_CONFLICT",
        "Activity event could not be recorded due to a conflict. Please retry."
      );
    }

    const latestResult = await docClient.send(
      new GetCommand({
        TableName: TABLES.NEEDS,
        Key: { id },
        ConsistentRead: true,
      })
    );
    const latest = latestResult.Item;
    if (!latest) {
      return notFound("NEED_NOT_FOUND", `Need '${id}' was not found.`);
    }
    if (latest.isClosed === true) {
      return conflict("NEED_CLOSED", `Cannot update closed need '${id}'.`);
    }
    if (newQuantity < latest.allocatedQuantity) {
      return conflict(
        "INVALID_QUANTITY_REDUCTION",
        `Cannot reduce quantity below allocatedQuantity (${latest.allocatedQuantity}).`
      );
    }
    return conflict(
      "CONFLICT",
      "Need was modified concurrently. Please retry."
    );
  }

  const fallbackUpdated = {
    ...existing,
    quantity: newQuantity,
    remainingQuantity: (existing.remainingQuantity ?? existing.quantity - existing.allocatedQuantity) + delta,
    ...(urgencyChanged ? { urgency: newUrgency } : {}),
    updatedAt: now,
  };
  if (locationChanged) {
    if (newLocation === null) {
      delete fallbackUpdated.location;
    } else {
      fallbackUpdated.location = newLocation;
    }
  }
  return buildNeedMutationResponse(await readNeedAfterCommit(id, fallbackUpdated));
}
