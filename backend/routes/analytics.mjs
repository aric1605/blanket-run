import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
import { isAdmin, requireAuth } from "../utils/auth.mjs";
import {
  calculateImpactAnalytics,
  validateAnalyticsFilters,
} from "../utils/impactAnalytics.mjs";
import { badRequest, ok } from "../utils/response.mjs";

async function scanAllItems(tableName) {
  const items = [];
  let exclusiveStartKey;

  do {
    const res = await docClient.send(
      new ScanCommand({
        TableName: tableName,
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    );
    if (Array.isArray(res.Items)) {
      items.push(...res.Items);
    }
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return items;
}

export async function getImpactAnalytics({ query = {}, auth } = {}) {
  const authCheck = requireAuth(auth);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const viewer = authCheck.user;

  const filtersRes = validateAnalyticsFilters(query);
  if (!filtersRes.ok) {
    return badRequest(filtersRes.error.code, filtersRes.error.message);
  }

  const [needs, stock, claims] = await Promise.all([
    scanAllItems(TABLES.NEEDS),
    scanAllItems(TABLES.STOCK),
    scanAllItems(TABLES.CLAIMS),
  ]);

  let scopedNeeds = needs;
  let scopedStock = stock;
  let scopedClaims = claims;
  let dataScope = "GLOBAL";
  let metricScopes = {
    needs: "GLOBAL",
    inventory: "GLOBAL",
    claims: "GLOBAL",
  };

  if (viewer && !isAdmin(viewer)) {
    const isShelter = viewer.roles.includes("SHELTER");
    const isCollection = viewer.roles.includes("COLLECTION");
    const isVolunteer = viewer.roles.includes("VOLUNTEER");

    dataScope = "ROLE_SCOPED";
    scopedNeeds = isShelter
      ? needs.filter((n) => n.ownerUserId === viewer.userId)
      : needs;
    scopedStock = isCollection
      ? stock.filter((s) => s.ownerUserId === viewer.userId)
      : stock;
    scopedClaims = claims.filter(
      (c) =>
        (isVolunteer && c.volunteerUserId === viewer.userId) ||
        (isShelter && c.needOwnerUserId === viewer.userId) ||
        (isCollection && c.stockOwnerUserId === viewer.userId)
    );
    metricScopes = {
      needs: isShelter ? "OWNER_SCOPED" : "GLOBAL_AGGREGATE_NO_PII",
      inventory: isCollection ? "OWNER_SCOPED" : "GLOBAL_AGGREGATE_NO_PII",
      claims: "ROLE_AND_OWNER_SCOPED",
    };
  }

  const report = calculateImpactAnalytics({
    needs: scopedNeeds,
    stock: scopedStock,
    claims: scopedClaims,
    filters: filtersRes.value,
  });

  return ok({
    dataScope,
    metricScopes,
    ...report,
  });
}
