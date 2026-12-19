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
import { stripPrivateOwnershipFields } from "../utils/privacy.mjs";
import {
  badRequest,
  conflict,
  created,
  notFound,
  ok,
} from "../utils/response.mjs";
import {
  CLAIM_STATUSES,
  parseJsonBody,
  validateId,
  validateNonEmptyString,
  validateQuantity,
} from "../utils/validation.mjs";

const ALLOWED_PATCH_FIELDS = new Set(["status"]);
const SUPPORTED_TRANSITIONS = new Set(["PICKED_UP", "DELIVERED", "CANCELLED"]);

function generateClaimId() {
  return `claim-${randomBytes(4).toString("hex")}`;
}

function sortClaimsNewestFirst(claims) {
  return [...claims].sort((a, b) => {
    const timeA = Date.parse(a.createdAt || "") || 0;
    const timeB = Date.parse(b.createdAt || "") || 0;
    return timeB - timeA;
  });
}

function isTransactionConflict(err) {
  return (
    err?.name === "TransactionCanceledException" ||
    err?.name === "TransactionConflictException"
  );
}

export async function listClaims({ query = {}, auth } = {}) {
  const authCheck = requireAuth(auth);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const viewer = authCheck.user;
  const scopedNonAdmin = Boolean(viewer && !isAdmin(viewer));

  let volunteerFilter;
  if (!scopedNonAdmin && query.volunteerName !== undefined) {
    const nameResult = validateNonEmptyString(query.volunteerName, "volunteerName");
    if (!nameResult.ok) {
      return badRequest(nameResult.error.code, nameResult.error.message);
    }
    volunteerFilter = nameResult.value;
  }

  const items = [];
  let exclusiveStartKey;

  do {
    const scanInput = {
      TableName: TABLES.CLAIMS,
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    };
    const filterParts = [];
    const exprNames = {};
    const exprValues = {};

    if (scopedNonAdmin) {
      const ownerClauses = [];
      if (viewer.roles.includes("VOLUNTEER")) {
        ownerClauses.push("#volunteerUserId = :viewerId");
        exprNames["#volunteerUserId"] = "volunteerUserId";
      }
      if (viewer.roles.includes("SHELTER")) {
        ownerClauses.push("#needOwnerUserId = :viewerId");
        exprNames["#needOwnerUserId"] = "needOwnerUserId";
      }
      if (viewer.roles.includes("COLLECTION")) {
        ownerClauses.push("#stockOwnerUserId = :viewerId");
        exprNames["#stockOwnerUserId"] = "stockOwnerUserId";
      }
      if (ownerClauses.length === 0) {
        return ok({ claims: [] });
      }
      filterParts.push(`(${ownerClauses.join(" OR ")})`);
      exprValues[":viewerId"] = viewer.userId;
    } else if (volunteerFilter) {
      filterParts.push("#volunteerName = :volunteerName");
      exprNames["#volunteerName"] = "volunteerName";
      exprValues[":volunteerName"] = volunteerFilter;
    }

    if (filterParts.length > 0) {
      scanInput.FilterExpression = filterParts.join(" AND ");
      scanInput.ExpressionAttributeNames = exprNames;
      scanInput.ExpressionAttributeValues = exprValues;
    }

    const result = await docClient.send(new ScanCommand(scanInput));
    if (Array.isArray(result.Items)) {
      items.push(...result.Items);
    }
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);

  const formatted = sortClaimsNewestFirst(items).map((claim) =>
    scopedNonAdmin ? stripPrivateOwnershipFields(claim) : claim
  );

  return ok({ claims: formatted });
}

export async function createClaim({ event, auth }) {
  const authCheck = requireAuth(auth, ["VOLUNTEER", "ADMIN"]);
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

  const needIdResult = validateId(body.needId, "needId");
  if (!needIdResult.ok) {
    return badRequest(needIdResult.error.code, needIdResult.error.message);
  }
  const stockIdResult = validateId(body.stockId, "stockId");
  if (!stockIdResult.ok) {
    return badRequest(stockIdResult.error.code, stockIdResult.error.message);
  }
  let volunteerName;
  if (actor) {
    // Verified identity comes from JWT sub; display name is label-only.
    volunteerName =
      typeof body.volunteerName === "string" && body.volunteerName.trim()
        ? body.volunteerName.trim().slice(0, 100)
        : actor.displayName;
  } else {
    const volunteerResult = validateNonEmptyString(body.volunteerName, "volunteerName");
    if (!volunteerResult.ok) {
      return badRequest(volunteerResult.error.code, volunteerResult.error.message);
    }
    volunteerName = volunteerResult.value;
  }
  const quantityResult = validateQuantity(body.quantity, "quantity");
  if (!quantityResult.ok) {
    return badRequest(quantityResult.error.code, quantityResult.error.message);
  }

  const needId = needIdResult.value;
  const stockId = stockIdResult.value;
  const claimQuantity = quantityResult.value;

  // Pre-flight reads provide clear error messages; the transaction conditions remain authoritative.
  const [needRes, stockRes] = await Promise.all([
    docClient.send(new GetCommand({ TableName: TABLES.NEEDS, Key: { id: needId } })),
    docClient.send(new GetCommand({ TableName: TABLES.STOCK, Key: { id: stockId } })),
  ]);

  const need = needRes.Item;
  if (!need) {
    return notFound("NEED_NOT_FOUND", `Need '${needId}' was not found.`);
  }
  if (need.isClosed === true) {
    return conflict("NEED_CLOSED", "Cannot claim supplies for a closed need.");
  }

  const stock = stockRes.Item;
  if (!stock) {
    return notFound("STOCK_NOT_FOUND", `Stock '${stockId}' was not found.`);
  }

  if (need.item !== stock.item) {
    return badRequest(
      "ITEM_MISMATCH",
      `Need item '${need.item}' does not match stock item '${stock.item}'.`
    );
  }

  if (stock.availableQuantity < claimQuantity) {
    return conflict("INSUFFICIENT_STOCK", "Not enough stock available.");
  }

  if (need.remainingQuantity < claimQuantity) {
    return conflict(
      "INSUFFICIENT_REMAINING_NEED",
      "Claim quantity exceeds remaining need quantity."
    );
  }

  const requestedItem = need.item;
  const now = new Date().toISOString();
  const claim = {
    id: generateClaimId(),
    needId,
    stockId,
    shelterName: need.shelterName,
    collectionPoint: stock.collectionPoint,
    volunteerName,
    ...(actor
      ? {
          volunteerUserId: actor.userId,
          ...(need.ownerUserId ? { needOwnerUserId: need.ownerUserId } : {}),
          ...(stock.ownerUserId ? { stockOwnerUserId: stock.ownerUserId } : {}),
        }
      : {}),
    item: requestedItem,
    quantity: claimQuantity,
    status: "CLAIMED",
    createdAt: now,
    updatedAt: now,
  };

  const activityEvent = buildActivityEvent({
    eventType: "CLAIM_CREATED",
    entityType: "CLAIM",
    entityId: claim.id,
    createdAt: now,
    ownership: actor
      ? {
          volunteerUserId: actor.userId,
          needOwnerUserId: need.ownerUserId,
          stockOwnerUserId: stock.ownerUserId,
        }
      : {},
    metadata: {
      shelterName: claim.shelterName,
      collectionPoint: claim.collectionPoint,
      item: claim.item,
      quantity: claim.quantity,
      reportedActorName: claim.volunteerName,
      needId,
      stockId,
    },
  });

  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: TABLES.STOCK,
              Key: { id: stockId },
              UpdateExpression:
                "SET #availableQuantity = #availableQuantity - :qty, #updatedAt = :updatedAt",
              ConditionExpression:
                "attribute_exists(#id) AND #availableQuantity >= :qty AND #item = :item",
              ExpressionAttributeNames: {
                "#id": "id",
                "#availableQuantity": "availableQuantity",
                "#item": "item",
                "#updatedAt": "updatedAt",
              },
              ExpressionAttributeValues: {
                ":qty": claimQuantity,
                ":item": requestedItem,
                ":updatedAt": now,
              },
            },
          },
          {
            Update: {
              TableName: TABLES.NEEDS,
              Key: { id: needId },
              UpdateExpression:
                "SET #allocatedQuantity = #allocatedQuantity + :qty, #remainingQuantity = #remainingQuantity - :qty, #updatedAt = :updatedAt",
              ConditionExpression:
                "attribute_exists(#id) AND #remainingQuantity >= :qty AND #item = :item AND (attribute_not_exists(#isClosed) OR #isClosed = :false)",
              ExpressionAttributeNames: {
                "#id": "id",
                "#allocatedQuantity": "allocatedQuantity",
                "#remainingQuantity": "remainingQuantity",
                "#item": "item",
                "#isClosed": "isClosed",
                "#updatedAt": "updatedAt",
              },
              ExpressionAttributeValues: {
                ":qty": claimQuantity,
                ":item": requestedItem,
                ":false": false,
                ":updatedAt": now,
              },
            },
          },
          {
            Put: {
              TableName: TABLES.CLAIMS,
              Item: claim,
              ConditionExpression: "attribute_not_exists(#id)",
              ExpressionAttributeNames: {
                "#id": "id",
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
    if (reasons[0]?.Code === "ConditionalCheckFailed") {
      return conflict(
        "INSUFFICIENT_STOCK",
        "Not enough stock available or stock item changed."
      );
    }
    if (reasons[1]?.Code === "ConditionalCheckFailed") {
      const latestNeedRes = await docClient.send(
        new GetCommand({ TableName: TABLES.NEEDS, Key: { id: needId } })
      );
      if (latestNeedRes.Item?.isClosed === true) {
        return conflict(
          "NEED_CLOSED",
          "Cannot claim supplies for a closed need."
        );
      }
      return conflict(
        "INSUFFICIENT_REMAINING_NEED",
        "Claim quantity exceeds remaining need quantity or need item changed."
      );
    }
    if (reasons[2]?.Code === "ConditionalCheckFailed") {
      return conflict("DUPLICATE_ID", "Claim ID conflict. Please retry.");
    }
    if (reasons[3]?.Code === "ConditionalCheckFailed") {
      return conflict(
        "ACTIVITY_CONFLICT",
        "Activity event could not be recorded due to a conflict. Please retry."
      );
    }
    return conflict(
      "CONFLICT",
      "Claim could not be completed due to a concurrent update. Please retry."
    );
  }

  await emitNotificationsForActivityEvent(activityEvent);
  return created(claim);
}

export async function updateClaim({ event, params, auth }) {
  const authCheck = requireAuth(auth, ["VOLUNTEER", "ADMIN"]);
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
    return badRequest("NO_UPDATES", "status must be provided.");
  }

  const disallowedKey = keys.find((key) => !ALLOWED_PATCH_FIELDS.has(key));
  if (disallowedKey) {
    return badRequest(
      "INVALID_FIELD",
      `Field '${disallowedKey}' cannot be updated. Allowed fields: status.`
    );
  }

  const nextStatus = body.status;
  if (typeof nextStatus !== "string" || !CLAIM_STATUSES.includes(nextStatus)) {
    return badRequest(
      "INVALID_STATUS",
      `status must be one of: ${CLAIM_STATUSES.join(", ")}.`
    );
  }

  if (!SUPPORTED_TRANSITIONS.has(nextStatus)) {
    return badRequest(
      "INVALID_STATUS_TRANSITION",
      `Transition to '${nextStatus}' is not supported. Supported transitions: PICKED_UP, DELIVERED, CANCELLED.`
    );
  }

  const now = new Date().toISOString();

  if (nextStatus === "PICKED_UP") {
    const existingRes = await docClient.send(
      new GetCommand({
        TableName: TABLES.CLAIMS,
        Key: { id },
        ConsistentRead: true,
      })
    );
    const existing = existingRes.Item;
    if (!existing) {
      return notFound("CLAIM_NOT_FOUND", `Claim '${id}' was not found.`);
    }
    if (actor && !canMutateOwnedRecord(actor, existing.volunteerUserId)) {
      return forbidden("You do not have permission to update this claim.");
    }
    if (existing.status !== "CLAIMED") {
      return conflict(
        "INVALID_STATUS_TRANSITION",
        `Cannot mark claim as PICKED_UP from status '${existing.status}'.`
      );
    }

    const activityEvent = buildActivityEvent({
      eventType: "CLAIM_PICKED_UP",
      entityType: "CLAIM",
      entityId: id,
      createdAt: now,
      ownership: {
        volunteerUserId: existing.volunteerUserId,
        needOwnerUserId: existing.needOwnerUserId,
        stockOwnerUserId: existing.stockOwnerUserId,
      },
      metadata: {
        shelterName: existing.shelterName,
        collectionPoint: existing.collectionPoint,
        item: existing.item,
        quantity: existing.quantity,
        reportedActorName: existing.volunteerName,
        needId: existing.needId,
        stockId: existing.stockId,
      },
    });

    try {
      await docClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: TABLES.CLAIMS,
                Key: { id },
                UpdateExpression:
                  "SET #status = :nextStatus, #pickedUpAt = :now, #updatedAt = :now",
                ConditionExpression: requireOwnershipCondition
                  ? "attribute_exists(#id) AND #volunteerUserId = :actorUserId AND #status = :expectedStatus"
                  : "attribute_exists(#id) AND #status = :expectedStatus",
                ExpressionAttributeNames: {
                  "#id": "id",
                  ...(requireOwnershipCondition ? { "#volunteerUserId": "volunteerUserId" } : {}),
                  "#status": "status",
                  "#pickedUpAt": "pickedUpAt",
                  "#updatedAt": "updatedAt",
                },
                ExpressionAttributeValues: {
                  ...(requireOwnershipCondition ? { ":actorUserId": actor.userId } : {}),
                  ":nextStatus": "PICKED_UP",
                  ":expectedStatus": "CLAIMED",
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

      const latestRes = await docClient.send(
        new GetCommand({
          TableName: TABLES.CLAIMS,
          Key: { id },
          ConsistentRead: true,
        })
      );
      if (!latestRes.Item) {
        return notFound("CLAIM_NOT_FOUND", `Claim '${id}' was not found.`);
      }
      return conflict(
        "INVALID_STATUS_TRANSITION",
        `Cannot mark claim as PICKED_UP from status '${latestRes.Item.status}'.`
      );
    }

    await emitNotificationsForActivityEvent(activityEvent);
    return ok({
      ...existing,
      status: "PICKED_UP",
      pickedUpAt: now,
      updatedAt: now,
    });
  }

  if (nextStatus === "CANCELLED") {
    const existingRes = await docClient.send(
      new GetCommand({ TableName: TABLES.CLAIMS, Key: { id } })
    );
    const existing = existingRes.Item;
    if (!existing) {
      return notFound("CLAIM_NOT_FOUND", `Claim '${id}' was not found.`);
    }
    if (actor && !canMutateOwnedRecord(actor, existing.volunteerUserId)) {
      return forbidden("You do not have permission to cancel this claim.");
    }
    if (existing.status !== "CLAIMED") {
      return conflict(
        "INVALID_STATUS_TRANSITION",
        `Cannot cancel claim from status '${existing.status}'. Only CLAIMED claims can be cancelled.`
      );
    }

    const cancelActivity = buildActivityEvent({
      eventType: "CLAIM_CANCELLED",
      entityType: "CLAIM",
      entityId: id,
      createdAt: now,
      ownership: {
        volunteerUserId: existing.volunteerUserId,
        needOwnerUserId: existing.needOwnerUserId,
        stockOwnerUserId: existing.stockOwnerUserId,
      },
      metadata: {
        shelterName: existing.shelterName,
        collectionPoint: existing.collectionPoint,
        item: existing.item,
        quantity: existing.quantity,
        reportedActorName: existing.volunteerName,
        needId: existing.needId,
        stockId: existing.stockId,
      },
    });

    try {
      await docClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: TABLES.CLAIMS,
                Key: { id },
                UpdateExpression:
                  "SET #status = :nextStatus, #cancelledAt = :now, #updatedAt = :now",
                ConditionExpression: requireOwnershipCondition
                  ? "attribute_exists(#id) AND #volunteerUserId = :actorUserId AND #status = :expectedStatus"
                  : "attribute_exists(#id) AND #status = :expectedStatus",
                ExpressionAttributeNames: {
                  "#id": "id",
                  ...(requireOwnershipCondition ? { "#volunteerUserId": "volunteerUserId" } : {}),
                  "#status": "status",
                  "#cancelledAt": "cancelledAt",
                  "#updatedAt": "updatedAt",
                },
                ExpressionAttributeValues: {
                  ...(requireOwnershipCondition ? { ":actorUserId": actor.userId } : {}),
                  ":nextStatus": "CANCELLED",
                  ":expectedStatus": "CLAIMED",
                  ":now": now,
                },
              },
            },
            {
              Update: {
                TableName: TABLES.STOCK,
                Key: { id: existing.stockId },
                UpdateExpression:
                  "SET #availableQuantity = #availableQuantity + :qty, #updatedAt = :now",
                ConditionExpression:
                  "attribute_exists(#id) AND #item = :item AND #availableQuantity >= :zero",
                ExpressionAttributeNames: {
                  "#id": "id",
                  "#availableQuantity": "availableQuantity",
                  "#item": "item",
                  "#updatedAt": "updatedAt",
                },
                ExpressionAttributeValues: {
                  ":qty": existing.quantity,
                  ":zero": 0,
                  ":item": existing.item,
                  ":now": now,
                },
              },
            },
            {
              Update: {
                TableName: TABLES.NEEDS,
                Key: { id: existing.needId },
                UpdateExpression:
                  "SET #allocatedQuantity = #allocatedQuantity - :qty, #remainingQuantity = #remainingQuantity + :qty, #updatedAt = :now",
                ConditionExpression:
                  "attribute_exists(#id) AND #allocatedQuantity >= :qty AND #remainingQuantity >= :zero AND #item = :item",
                ExpressionAttributeNames: {
                  "#id": "id",
                  "#allocatedQuantity": "allocatedQuantity",
                  "#remainingQuantity": "remainingQuantity",
                  "#item": "item",
                  "#updatedAt": "updatedAt",
                },
                ExpressionAttributeValues: {
                  ":qty": existing.quantity,
                  ":zero": 0,
                  ":item": existing.item,
                  ":now": now,
                },
              },
            },
            buildActivityPutTransactItem(cancelActivity),
          ],
        })
      );
    } catch (err) {
      if (!isTransactionConflict(err)) {
        throw err;
      }

      const reasons = err.CancellationReasons || [];
      if (reasons[0]?.Code === "ConditionalCheckFailed") {
        const latestRes = await docClient.send(
          new GetCommand({ TableName: TABLES.CLAIMS, Key: { id } })
        );
        if (!latestRes.Item) {
          return notFound("CLAIM_NOT_FOUND", `Claim '${id}' was not found.`);
        }
        return conflict(
          "INVALID_STATUS_TRANSITION",
          `Cannot cancel claim from status '${latestRes.Item.status}'. Only CLAIMED claims can be cancelled.`
        );
      }
      if (reasons[1]?.Code === "ConditionalCheckFailed") {
        return conflict(
          "STOCK_CONFLICT",
          "Associated stock record could not be restored because it is missing or changed."
        );
      }
      if (reasons[2]?.Code === "ConditionalCheckFailed") {
        return conflict(
          "NEED_CONFLICT",
          "Associated need record could not be restored safely."
        );
      }
      if (reasons[3]?.Code === "ConditionalCheckFailed") {
        return conflict(
          "ACTIVITY_CONFLICT",
          "Activity event could not be recorded due to a conflict. Please retry."
        );
      }
      return conflict(
        "CONFLICT",
        "Cancellation could not be completed due to a concurrent update. Please retry."
      );
    }

    await emitNotificationsForActivityEvent(cancelActivity);
    return ok({
      ...existing,
      status: "CANCELLED",
      cancelledAt: now,
      updatedAt: now,
    });
  }

  // Delivery requires a transaction: transition claim conditionally and ADD deliveredQuantity to need.
  const existingRes = await docClient.send(
    new GetCommand({ TableName: TABLES.CLAIMS, Key: { id } })
  );
  const existing = existingRes.Item;
  if (!existing) {
    return notFound("CLAIM_NOT_FOUND", `Claim '${id}' was not found.`);
  }
  if (actor && !canMutateOwnedRecord(actor, existing.volunteerUserId)) {
    return forbidden("You do not have permission to deliver this claim.");
  }
  if (existing.status !== "PICKED_UP") {
    return conflict(
      "INVALID_STATUS_TRANSITION",
      `Cannot mark claim as DELIVERED from status '${existing.status}'. Claim must be PICKED_UP first.`
    );
  }

  const deliveredActivity = buildActivityEvent({
    eventType: "CLAIM_DELIVERED",
    entityType: "CLAIM",
    entityId: id,
    createdAt: now,
    ownership: {
      volunteerUserId: existing.volunteerUserId,
      needOwnerUserId: existing.needOwnerUserId,
      stockOwnerUserId: existing.stockOwnerUserId,
    },
    metadata: {
      shelterName: existing.shelterName,
      collectionPoint: existing.collectionPoint,
      item: existing.item,
      quantity: existing.quantity,
      reportedActorName: existing.volunteerName,
      needId: existing.needId,
      stockId: existing.stockId,
    },
  });

  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: TABLES.CLAIMS,
              Key: { id },
              UpdateExpression:
                "SET #status = :nextStatus, #deliveredAt = :now, #updatedAt = :now",
              ConditionExpression: requireOwnershipCondition
                ? "attribute_exists(#id) AND #volunteerUserId = :actorUserId AND #status = :expectedStatus"
                : "attribute_exists(#id) AND #status = :expectedStatus",
              ExpressionAttributeNames: {
                "#id": "id",
                ...(requireOwnershipCondition ? { "#volunteerUserId": "volunteerUserId" } : {}),
                "#status": "status",
                "#deliveredAt": "deliveredAt",
                "#updatedAt": "updatedAt",
              },
              ExpressionAttributeValues: {
                ...(requireOwnershipCondition ? { ":actorUserId": actor.userId } : {}),
                ":nextStatus": "DELIVERED",
                ":expectedStatus": "PICKED_UP",
                ":now": now,
              },
            },
          },
          {
            Update: {
              TableName: TABLES.NEEDS,
              Key: { id: existing.needId },
              UpdateExpression: "ADD #deliveredQuantity :qty SET #updatedAt = :now",
              ConditionExpression: "attribute_exists(#id)",
              ExpressionAttributeNames: {
                "#id": "id",
                "#deliveredQuantity": "deliveredQuantity",
                "#updatedAt": "updatedAt",
              },
              ExpressionAttributeValues: {
                ":qty": existing.quantity,
                ":now": now,
              },
            },
          },
          buildActivityPutTransactItem(deliveredActivity),
        ],
      })
    );
  } catch (err) {
    if (!isTransactionConflict(err)) {
      throw err;
    }

    const reasons = err.CancellationReasons || [];
    if (reasons[1]?.Code === "ConditionalCheckFailed") {
      return notFound(
        "NEED_NOT_FOUND",
        `Associated need '${existing.needId}' was not found.`
      );
    }
    if (reasons[0]?.Code === "ConditionalCheckFailed") {
      const latestRes = await docClient.send(
        new GetCommand({ TableName: TABLES.CLAIMS, Key: { id } })
      );
      if (!latestRes.Item) {
        return notFound("CLAIM_NOT_FOUND", `Claim '${id}' was not found.`);
      }
      return conflict(
        "INVALID_STATUS_TRANSITION",
        `Cannot mark claim as DELIVERED from status '${latestRes.Item.status}'.`
      );
    }
    if (reasons[2]?.Code === "ConditionalCheckFailed") {
      return conflict(
        "ACTIVITY_CONFLICT",
        "Activity event could not be recorded due to a conflict. Please retry."
      );
    }
    return conflict(
      "CONFLICT",
      "Delivery could not be completed due to a concurrent update. Please retry."
    );
  }

  await emitNotificationsForActivityEvent(deliveredActivity);
  return ok({
    ...existing,
    status: "DELIVERED",
    deliveredAt: now,
    updatedAt: now,
  });
}
