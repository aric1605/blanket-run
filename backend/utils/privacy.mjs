import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
import { canViewExactLocation, isAdmin, redactLocation } from "./auth.mjs";

const ACTIVE_CLAIM_STATUSES = new Set(["CLAIMED", "PICKED_UP", "DELIVERED"]);

/**
 * Loads needId and stockId sets for which `userId` has an active/completed non-cancelled claim,
 * allowing authorized pickup/delivery location disclosure in REQUIRED auth mode.
 */
export async function loadLinkedEntityIdsForVolunteer(user) {
  if (!user || isAdmin(user)) {
    return { needIds: new Set(), stockIds: new Set() };
  }

  const needIds = new Set();
  const stockIds = new Set();
  let exclusiveStartKey;

  do {
    const res = await docClient.send(
      new ScanCommand({
        TableName: TABLES.CLAIMS,
        FilterExpression: "#volunteerUserId = :uid",
        ExpressionAttributeNames: { "#volunteerUserId": "volunteerUserId" },
        ExpressionAttributeValues: { ":uid": user.userId },
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    );
    for (const claim of Array.isArray(res.Items) ? res.Items : []) {
      if (ACTIVE_CLAIM_STATUSES.has(claim.status)) {
        if (claim.needId) needIds.add(claim.needId);
        if (claim.stockId) stockIds.add(claim.stockId);
      }
    }
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return { needIds, stockIds };
}

export function applyLocationPrivacy(record, user, allowedEntityIds = null) {
  if (!record || !user) return record;
  const canExact = canViewExactLocation(user, record, { allowedEntityIds });
  const redacted = redactLocation(record.location, { canViewExact: canExact });
  const copy = { ...record };
  if (redacted) {
    copy.location = redacted;
  } else {
    delete copy.location;
  }
  return copy;
}

export function stripPrivateOwnershipFields(record) {
  if (!record) return record;
  const copy = { ...record };
  delete copy.ownerUserId;
  delete copy.needOwnerUserId;
  delete copy.stockOwnerUserId;
  delete copy.volunteerUserId;
  return copy;
}
