import { randomBytes } from "node:crypto";
import {
  GetCommand,
  PutCommand,
  ScanCommand,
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

const ALLOWED_PATCH_FIELDS = new Set(["quantity", "urgency"]);

export function deriveNeedStatus(need) {
  if (need.deliveredQuantity === need.quantity) {
    return "FULFILLED";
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

export async function listNeeds() {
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

  return ok({ needs: sortNeeds(items).map(withDerivedStatus) });
}

export async function createNeed({ event }) {
  const bodyResult = parseJsonBody(event);
  if (!bodyResult.ok) {
    return badRequest(bodyResult.error.code, bodyResult.error.message);
  }
  const body = bodyResult.value;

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
    createdAt: now,
    updatedAt: now,
  };

  try {
    await docClient.send(
      new PutCommand({
        TableName: TABLES.NEEDS,
        Item: need,
        ConditionExpression: "attribute_not_exists(#id)",
        ExpressionAttributeNames: { "#id": "id" },
      })
    );
  } catch (err) {
    if (err?.name === "ConditionalCheckFailedException") {
      return conflict("DUPLICATE_ID", "Need ID conflict. Please retry.");
    }
    throw err;
  }

  return created(withDerivedStatus(need));
}

export async function updateNeed({ event, params }) {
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
      "At least one of quantity or urgency must be provided."
    );
  }

  const disallowedKey = keys.find((key) => !ALLOWED_PATCH_FIELDS.has(key));
  if (disallowedKey) {
    return badRequest(
      "INVALID_FIELD",
      `Field '${disallowedKey}' cannot be updated. Allowed fields: quantity, urgency.`
    );
  }

  const hasQuantity = body.quantity !== undefined;
  const hasUrgency = body.urgency !== undefined;

  if (!hasQuantity && !hasUrgency) {
    return badRequest(
      "NO_UPDATES",
      "At least one of quantity or urgency must be provided."
    );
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

  const now = new Date().toISOString();

  // Urgency-only update does not affect quantities.
  if (!hasQuantity) {
    try {
      const updated = await docClient.send(
        new UpdateCommand({
          TableName: TABLES.NEEDS,
          Key: { id },
          UpdateExpression: "SET #urgency = :urgency, #updatedAt = :updatedAt",
          ConditionExpression: "attribute_exists(#id)",
          ExpressionAttributeNames: {
            "#id": "id",
            "#urgency": "urgency",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":urgency": newUrgency,
            ":updatedAt": now,
          },
          ReturnValues: "ALL_NEW",
        })
      );
      return ok(withDerivedStatus(updated.Attributes));
    } catch (err) {
      if (err?.name === "ConditionalCheckFailedException") {
        return notFound("NEED_NOT_FOUND", `Need '${id}' was not found.`);
      }
      throw err;
    }
  }

  // Read current item so we can return accurate 404/409 errors and compute quantity delta.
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

  if (newQuantity < existing.allocatedQuantity) {
    return conflict(
      "INVALID_QUANTITY_REDUCTION",
      `Cannot reduce quantity below allocatedQuantity (${existing.allocatedQuantity}).`
    );
  }

  const delta = newQuantity - existing.quantity;
  const setParts = ["#updatedAt = :updatedAt"];
  const conditionParts = [
    "attribute_exists(#id)",
    "#quantity = :expectedQuantity",
    "#allocatedQuantity <= :newQuantity",
  ];
  const exprNames = {
    "#id": "id",
    "#quantity": "quantity",
    "#allocatedQuantity": "allocatedQuantity",
    "#updatedAt": "updatedAt",
  };
  const exprValues = {
    ":expectedQuantity": existing.quantity,
    ":newQuantity": newQuantity,
    ":updatedAt": now,
  };

  if (hasUrgency) {
    setParts.push("#urgency = :urgency");
    exprNames["#urgency"] = "urgency";
    exprValues[":urgency"] = newUrgency;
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

  try {
    const updated = await docClient.send(
      new UpdateCommand({
        TableName: TABLES.NEEDS,
        Key: { id },
        UpdateExpression: `SET ${setParts.join(", ")}`,
        ConditionExpression: conditionParts.join(" AND "),
        ExpressionAttributeNames: exprNames,
        ExpressionAttributeValues: exprValues,
        ReturnValues: "ALL_NEW",
      })
    );
    return ok(withDerivedStatus(updated.Attributes));
  } catch (err) {
    if (err?.name !== "ConditionalCheckFailedException") {
      throw err;
    }

    // Re-read once to classify the concurrent change accurately.
    const latestResult = await docClient.send(
      new GetCommand({
        TableName: TABLES.NEEDS,
        Key: { id },
      })
    );
    const latest = latestResult.Item;
    if (!latest) {
      return notFound("NEED_NOT_FOUND", `Need '${id}' was not found.`);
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
}
