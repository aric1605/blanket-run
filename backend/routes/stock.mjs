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
import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  getStockLevelStatus,
} from "../utils/inventoryIntelligence.mjs";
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
} from "../utils/validation.mjs";

const ALLOWED_PATCH_FIELDS = new Set(["quantity", "location"]);

function isTransactionConflict(err) {
  return (
    err?.name === "TransactionCanceledException" ||
    err?.name === "TransactionConflictException"
  );
}

function sortStock(items) {
  return [...items].sort((a, b) => {
    const availDiff = (b.availableQuantity ?? 0) - (a.availableQuantity ?? 0);
    if (availDiff !== 0) {
      return availDiff;
    }
    const timeA = Date.parse(a.createdAt || "") || 0;
    const timeB = Date.parse(b.createdAt || "") || 0;
    return timeB - timeA;
  });
}

function generateStockId() {
  return `stock-${randomBytes(4).toString("hex")}`;
}

async function readStockAfterCommit(id, fallback) {
  try {
    const latestRes = await docClient.send(
      new GetCommand({
        TableName: TABLES.STOCK,
        Key: { id },
        ConsistentRead: true,
      })
    );
    if (latestRes.Item) {
      return { item: latestRes.Item, isEstimated: false };
    }
  } catch (err) {
    console.warn(`Post-commit read failed for stock '${id}':`, err?.name || err);
  }
  return { item: fallback, isEstimated: true };
}

function buildStockMutationResponse(readResult) {
  const payload = { ...readResult.item };
  if (readResult.isEstimated) {
    payload.isEstimated = true;
    payload.refreshRecommended = true;
  }
  return ok(payload);
}

function buildUpdateExpression(setParts, removeParts) {
  const clauses = [];
  if (setParts.length > 0) clauses.push(`SET ${setParts.join(", ")}`);
  if (removeParts.length > 0) clauses.push(`REMOVE ${removeParts.join(", ")}`);
  return clauses.join(" ");
}

export async function listStock({ auth } = {}) {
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
        TableName: TABLES.STOCK,
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    );
    if (Array.isArray(result.Items)) {
      items.push(...result.Items);
    }
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);

  let linkedStockIds = null;
  if (viewer && !isAdmin(viewer)) {
    const linked = await loadLinkedEntityIdsForVolunteer(viewer);
    linkedStockIds = linked.stockIds;
  }

  const formatted = sortStock(items).map((item) => {
    if (!viewer) return item;
    const redacted = applyLocationPrivacy(item, viewer, linkedStockIds);
    const safeItem = isAdmin(viewer) ? redacted : stripPrivateOwnershipFields(redacted);
    return {
      ...safeItem,
      canManage: canMutateOwnedRecord(viewer, item.ownerUserId),
    };
  });

  return ok({ stock: formatted });
}

export async function createStock({ event, auth }) {
  const authCheck = requireAuth(auth, ["COLLECTION", "ADMIN"]);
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

  const pointResult = validateNonEmptyString(body.collectionPoint, "collectionPoint");
  if (!pointResult.ok) {
    return badRequest(pointResult.error.code, pointResult.error.message);
  }

  const itemResult = validateItem(body.item);
  if (!itemResult.ok) {
    return badRequest(itemResult.error.code, itemResult.error.message);
  }

  const quantityResult = validateQuantity(body.quantity, "quantity");
  if (!quantityResult.ok) {
    return badRequest(quantityResult.error.code, quantityResult.error.message);
  }

  const locationResult = validateLocation(body.location);
  if (!locationResult.ok) {
    return badRequest(locationResult.error.code, locationResult.error.message);
  }

  const now = new Date().toISOString();
  const stockItem = {
    id: generateStockId(),
    collectionPoint: pointResult.value,
    item: itemResult.value,
    quantity: quantityResult.value,
    availableQuantity: quantityResult.value,
    ...(locationResult.value ? { location: locationResult.value } : {}),
    ...(actor ? { ownerUserId: actor.userId, ownerDisplayName: actor.displayName } : {}),
    createdAt: now,
    updatedAt: now,
  };

  const activityEvent = buildActivityEvent({
    eventType: "STOCK_ADDED",
    entityType: "STOCK",
    entityId: stockItem.id,
    createdAt: now,
    ownership: actor ? { ownerUserId: actor.userId } : {},
    metadata: {
      collectionPoint: stockItem.collectionPoint,
      item: stockItem.item,
      quantity: stockItem.quantity,
    },
  });

  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: TABLES.STOCK,
              Item: stockItem,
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
        return conflict("DUPLICATE_ID", "Stock ID conflict. Please retry.");
      }
      return conflict(
        "CONFLICT",
        "Stock could not be created due to a concurrent update. Please retry."
      );
    }
    throw err;
  }

  return created(stockItem);
}

export async function updateStock({ event, params, auth }) {
  const authCheck = requireAuth(auth, ["COLLECTION", "ADMIN"]);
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
    return badRequest("NO_UPDATES", "At least one of quantity or location must be provided.");
  }

  const disallowedKey = keys.find((key) => !ALLOWED_PATCH_FIELDS.has(key));
  if (disallowedKey) {
    return badRequest(
      "INVALID_FIELD",
      `Field '${disallowedKey}' cannot be updated. Allowed fields: quantity, location.`
    );
  }

  const hasQuantity = body.quantity !== undefined;
  const hasLocation = body.location !== undefined;

  if (!hasQuantity && !hasLocation) {
    return badRequest("NO_UPDATES", "At least one of quantity or location must be provided.");
  }

  let newQuantity;
  if (hasQuantity) {
    const quantityResult = validateQuantity(body.quantity, "quantity");
    if (!quantityResult.ok) {
      return badRequest(quantityResult.error.code, quantityResult.error.message);
    }
    newQuantity = quantityResult.value;
  }

  let newLocation;
  if (hasLocation) {
    const locationResult = validateLocation(body.location);
    if (!locationResult.ok) {
      return badRequest(locationResult.error.code, locationResult.error.message);
    }
    newLocation = locationResult.value;
  }

  const existingResult = await docClient.send(
    new GetCommand({
      TableName: TABLES.STOCK,
      Key: { id },
    })
  );

  const existing = existingResult.Item;
  if (!existing) {
    return notFound("STOCK_NOT_FOUND", `Stock '${id}' was not found.`);
  }
  if (actor && !canMutateOwnedRecord(actor, existing.ownerUserId)) {
    return forbidden("You do not have permission to update this stock record.");
  }

  if (existing.availableQuantity < 0 || existing.availableQuantity > existing.quantity) {
    return conflict(
      "INVALID_QUANTITY_INVARIANT",
      "Cannot edit stock because availableQuantity is out of bounds."
    );
  }

  const allocatedOrDelivered = existing.quantity - existing.availableQuantity;
  if (hasQuantity && newQuantity < allocatedOrDelivered) {
    return conflict(
      "INVALID_QUANTITY_REDUCTION",
      `Cannot reduce quantity below allocated/delivered quantity (${allocatedOrDelivered}).`
    );
  }

  const delta = hasQuantity ? newQuantity - existing.quantity : 0;
  const locationChanged = hasLocation && !locationsEqual(existing.location, newLocation);

  if (delta === 0 && !locationChanged) {
    return ok(existing);
  }

  const now = new Date().toISOString();
  const setParts = ["#updatedAt = :updatedAt"];
  const removeParts = [];
  const conditionParts = [
    "attribute_exists(#id)",
    "#quantity = :expectedQuantity",
  ];
  const exprNames = {
    "#id": "id",
    "#quantity": "quantity",
    "#updatedAt": "updatedAt",
  };
  const exprValues = {
    ":expectedQuantity": existing.quantity,
    ":updatedAt": now,
  };
  if (requireOwnershipCondition) {
    conditionParts.push("#ownerUserId = :actorUserId");
    exprNames["#ownerUserId"] = "ownerUserId";
    exprValues[":actorUserId"] = actor.userId;
  }

  if (locationChanged) {
    exprNames["#location"] = "location";
    if (newLocation === null) {
      removeParts.push("#location");
    } else {
      setParts.push("#location = :location");
      exprValues[":location"] = newLocation;
    }
  }

  if (delta > 0) {
    setParts.push(
      "#quantity = :newQuantity",
      "#availableQuantity = #availableQuantity + :delta"
    );
    conditionParts.push("#availableQuantity >= :zero");
    exprNames["#availableQuantity"] = "availableQuantity";
    exprValues[":newQuantity"] = newQuantity;
    exprValues[":delta"] = delta;
    exprValues[":zero"] = 0;
  } else if (delta < 0) {
    const decrease = -delta;
    setParts.push(
      "#quantity = :newQuantity",
      "#availableQuantity = #availableQuantity - :decrease"
    );
    conditionParts.push("#availableQuantity >= :decrease");
    exprNames["#availableQuantity"] = "availableQuantity";
    exprValues[":newQuantity"] = newQuantity;
    exprValues[":decrease"] = decrease;
  }

  const activityEvent = buildActivityEvent({
    eventType: "STOCK_UPDATED",
    entityType: "STOCK",
    entityId: id,
    createdAt: now,
    ownership: existing.ownerUserId ? { ownerUserId: existing.ownerUserId } : {},
    metadata: {
      collectionPoint: existing.collectionPoint,
      item: existing.item,
      ...(delta !== 0
        ? { previousQuantity: existing.quantity, quantity: newQuantity, delta }
        : {}),
    },
  });

  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: TABLES.STOCK,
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
        TableName: TABLES.STOCK,
        Key: { id },
        ConsistentRead: true,
      })
    );
    const latest = latestResult.Item;
    if (!latest) {
      return notFound("STOCK_NOT_FOUND", `Stock '${id}' was not found.`);
    }
    if (actor && !canMutateOwnedRecord(actor, latest.ownerUserId)) {
      return forbidden("You do not have permission to update this stock record.");
    }
    const latestAllocatedOrDelivered = latest.quantity - latest.availableQuantity;
    if (hasQuantity && newQuantity < latestAllocatedOrDelivered) {
      return conflict(
        "INVALID_QUANTITY_REDUCTION",
        `Cannot reduce quantity below allocated/delivered quantity (${latestAllocatedOrDelivered}).`
      );
    }
    return conflict(
      "CONFLICT",
      "Stock was modified concurrently. Please retry."
    );
  }

  const fallbackUpdated = {
    ...existing,
    quantity: hasQuantity ? newQuantity : existing.quantity,
    availableQuantity: existing.availableQuantity + delta,
    updatedAt: now,
  };
  if (locationChanged) {
    if (newLocation === null) {
      delete fallbackUpdated.location;
    } else {
      fallbackUpdated.location = newLocation;
    }
  }
  const readResult = await readStockAfterCommit(id, fallbackUpdated);
  if (delta < 0) {
    const updatedAvail = Math.max(0, Number(readResult.item.availableQuantity) || 0);
    const prevStatus = getStockLevelStatus(existing.availableQuantity, DEFAULT_LOW_STOCK_THRESHOLD);
    const nextStatus = getStockLevelStatus(updatedAvail, DEFAULT_LOW_STOCK_THRESHOLD);
    if (nextStatus !== "SUFFICIENT" && nextStatus !== prevStatus) {
      await publishExternalNotificationForEvent({
        category: "STOCK_SHORTAGE",
        eventId: activityEvent.id,
        event: {
          metadata: {
            item: existing.item,
            availableQuantity: updatedAvail,
            status: nextStatus,
          },
        },
      });
    }
  }
  return buildStockMutationResponse(readResult);
}
