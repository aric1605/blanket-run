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
} from "../utils/validation.mjs";

const ALLOWED_PATCH_FIELDS = new Set(["quantity"]);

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

export async function listStock() {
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

  return ok({ stock: sortStock(items) });
}

export async function createStock({ event }) {
  const bodyResult = parseJsonBody(event);
  if (!bodyResult.ok) {
    return badRequest(bodyResult.error.code, bodyResult.error.message);
  }
  const body = bodyResult.value;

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

  const now = new Date().toISOString();
  const stockItem = {
    id: generateStockId(),
    collectionPoint: pointResult.value,
    item: itemResult.value,
    quantity: quantityResult.value,
    availableQuantity: quantityResult.value,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await docClient.send(
      new PutCommand({
        TableName: TABLES.STOCK,
        Item: stockItem,
        ConditionExpression: "attribute_not_exists(#id)",
        ExpressionAttributeNames: { "#id": "id" },
      })
    );
  } catch (err) {
    if (err?.name === "ConditionalCheckFailedException") {
      return conflict("DUPLICATE_ID", "Stock ID conflict. Please retry.");
    }
    throw err;
  }

  return created(stockItem);
}

export async function updateStock({ event, params }) {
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
    return badRequest("NO_UPDATES", "quantity must be provided.");
  }

  const disallowedKey = keys.find((key) => !ALLOWED_PATCH_FIELDS.has(key));
  if (disallowedKey) {
    return badRequest(
      "INVALID_FIELD",
      `Field '${disallowedKey}' cannot be updated. Allowed fields: quantity.`
    );
  }

  if (body.quantity === undefined) {
    return badRequest("NO_UPDATES", "quantity must be provided.");
  }

  const quantityResult = validateQuantity(body.quantity, "quantity");
  if (!quantityResult.ok) {
    return badRequest(quantityResult.error.code, quantityResult.error.message);
  }
  const newQuantity = quantityResult.value;

  // Read current item so we can return accurate 404/409 errors and compute quantity delta.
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

  if (existing.availableQuantity < 0 || existing.availableQuantity > existing.quantity) {
    return conflict(
      "INVALID_QUANTITY_INVARIANT",
      "Cannot edit stock because availableQuantity is out of bounds."
    );
  }

  const allocatedOrDelivered = existing.quantity - existing.availableQuantity;
  if (newQuantity < allocatedOrDelivered) {
    return conflict(
      "INVALID_QUANTITY_REDUCTION",
      `Cannot reduce quantity below allocated/delivered quantity (${allocatedOrDelivered}).`
    );
  }

  const now = new Date().toISOString();
  const delta = newQuantity - existing.quantity;

  const setParts = ["#updatedAt = :updatedAt"];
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

  try {
    const updated = await docClient.send(
      new UpdateCommand({
        TableName: TABLES.STOCK,
        Key: { id },
        UpdateExpression: `SET ${setParts.join(", ")}`,
        ConditionExpression: conditionParts.join(" AND "),
        ExpressionAttributeNames: exprNames,
        ExpressionAttributeValues: exprValues,
        ReturnValues: "ALL_NEW",
      })
    );
    return ok(updated.Attributes);
  } catch (err) {
    if (err?.name !== "ConditionalCheckFailedException") {
      throw err;
    }

    // Re-read strongly consistently to classify the concurrent change accurately.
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
    const latestAllocatedOrDelivered = latest.quantity - latest.availableQuantity;
    if (newQuantity < latestAllocatedOrDelivered) {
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
}
