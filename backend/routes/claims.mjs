import { randomBytes } from "node:crypto";
import {
  GetCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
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

export async function listClaims({ query = {} } = {}) {
  let volunteerFilter;
  if (query.volunteerName !== undefined) {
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
    if (volunteerFilter) {
      scanInput.FilterExpression = "#volunteerName = :volunteerName";
      scanInput.ExpressionAttributeNames = { "#volunteerName": "volunteerName" };
      scanInput.ExpressionAttributeValues = { ":volunteerName": volunteerFilter };
    }

    const result = await docClient.send(new ScanCommand(scanInput));
    if (Array.isArray(result.Items)) {
      items.push(...result.Items);
    }
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return ok({ claims: sortClaimsNewestFirst(items) });
}

export async function createClaim({ event }) {
  const bodyResult = parseJsonBody(event);
  if (!bodyResult.ok) {
    return badRequest(bodyResult.error.code, bodyResult.error.message);
  }
  const body = bodyResult.value;

  const needIdResult = validateId(body.needId, "needId");
  if (!needIdResult.ok) {
    return badRequest(needIdResult.error.code, needIdResult.error.message);
  }
  const stockIdResult = validateId(body.stockId, "stockId");
  if (!stockIdResult.ok) {
    return badRequest(stockIdResult.error.code, stockIdResult.error.message);
  }
  const volunteerResult = validateNonEmptyString(body.volunteerName, "volunteerName");
  if (!volunteerResult.ok) {
    return badRequest(volunteerResult.error.code, volunteerResult.error.message);
  }
  const quantityResult = validateQuantity(body.quantity, "quantity");
  if (!quantityResult.ok) {
    return badRequest(quantityResult.error.code, quantityResult.error.message);
  }

  const needId = needIdResult.value;
  const stockId = stockIdResult.value;
  const volunteerName = volunteerResult.value;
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
    item: requestedItem,
    quantity: claimQuantity,
    status: "CLAIMED",
    createdAt: now,
    updatedAt: now,
  };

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
    return conflict(
      "CONFLICT",
      "Claim could not be completed due to a concurrent update. Please retry."
    );
  }

  return created(claim);
}

export async function updateClaim({ event, params }) {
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
    try {
      const updated = await docClient.send(
        new UpdateCommand({
          TableName: TABLES.CLAIMS,
          Key: { id },
          UpdateExpression:
            "SET #status = :nextStatus, #pickedUpAt = :now, #updatedAt = :now",
          ConditionExpression: "attribute_exists(#id) AND #status = :expectedStatus",
          ExpressionAttributeNames: {
            "#id": "id",
            "#status": "status",
            "#pickedUpAt": "pickedUpAt",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":nextStatus": "PICKED_UP",
            ":expectedStatus": "CLAIMED",
            ":now": now,
          },
          ReturnValues: "ALL_NEW",
        })
      );
      return ok(updated.Attributes);
    } catch (err) {
      if (err?.name !== "ConditionalCheckFailedException") {
        throw err;
      }

      const latestRes = await docClient.send(
        new GetCommand({ TableName: TABLES.CLAIMS, Key: { id } })
      );
      if (!latestRes.Item) {
        return notFound("CLAIM_NOT_FOUND", `Claim '${id}' was not found.`);
      }
      return conflict(
        "INVALID_STATUS_TRANSITION",
        `Cannot mark claim as PICKED_UP from status '${latestRes.Item.status}'.`
      );
    }
  }

  if (nextStatus === "CANCELLED") {
    const existingRes = await docClient.send(
      new GetCommand({ TableName: TABLES.CLAIMS, Key: { id } })
    );
    const existing = existingRes.Item;
    if (!existing) {
      return notFound("CLAIM_NOT_FOUND", `Claim '${id}' was not found.`);
    }
    if (existing.status !== "CLAIMED") {
      return conflict(
        "INVALID_STATUS_TRANSITION",
        `Cannot cancel claim from status '${existing.status}'. Only CLAIMED claims can be cancelled.`
      );
    }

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
                ConditionExpression:
                  "attribute_exists(#id) AND #status = :expectedStatus",
                ExpressionAttributeNames: {
                  "#id": "id",
                  "#status": "status",
                  "#cancelledAt": "cancelledAt",
                  "#updatedAt": "updatedAt",
                },
                ExpressionAttributeValues: {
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
      return conflict(
        "CONFLICT",
        "Cancellation could not be completed due to a concurrent update. Please retry."
      );
    }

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
  if (existing.status !== "PICKED_UP") {
    return conflict(
      "INVALID_STATUS_TRANSITION",
      `Cannot mark claim as DELIVERED from status '${existing.status}'. Claim must be PICKED_UP first.`
    );
  }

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
              ConditionExpression:
                "attribute_exists(#id) AND #status = :expectedStatus",
              ExpressionAttributeNames: {
                "#id": "id",
                "#status": "status",
                "#deliveredAt": "deliveredAt",
                "#updatedAt": "updatedAt",
              },
              ExpressionAttributeValues: {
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
    return conflict(
      "CONFLICT",
      "Delivery could not be completed due to a concurrent update. Please retry."
    );
  }

  return ok({
    ...existing,
    status: "DELIVERED",
    deliveredAt: now,
    updatedAt: now,
  });
}
