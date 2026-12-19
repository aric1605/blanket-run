import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
import {
  calculateShortages,
  resolveLowStockThreshold,
} from "../utils/inventoryIntelligence.mjs";
import { requireAuth } from "../utils/auth.mjs";
import { badRequest, ok } from "../utils/response.mjs";

async function scanAllItems(tableName) {
  const items = [];
  let exclusiveStartKey;

  do {
    const result = await docClient.send(
      new ScanCommand({
        TableName: tableName,
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    );
    if (Array.isArray(result.Items)) {
      items.push(...result.Items);
    }
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return items;
}

export async function getShortageInsights({ query = {}, auth } = {}) {
  const authCheck = requireAuth(auth);
  if (!authCheck.ok) {
    return authCheck.response;
  }

  const thresholdResult = resolveLowStockThreshold(query.threshold);
  if (!thresholdResult.ok) {
    return badRequest(thresholdResult.error.code, thresholdResult.error.message);
  }

  const [needs, stock] = await Promise.all([
    scanAllItems(TABLES.NEEDS),
    scanAllItems(TABLES.STOCK),
  ]);

  return ok(
    calculateShortages({
      needs,
      stock,
      threshold: thresholdResult.value,
    })
  );
}
