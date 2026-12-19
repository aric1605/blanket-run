import { randomUUID } from "node:crypto";
import { TABLES } from "../db.mjs";
import { validateId } from "./validation.mjs";

export const ACTIVITY_SCOPE_GLOBAL = "GLOBAL";

export const ACTIVITY_EVENT_TYPES = Object.freeze([
  "NEED_CREATED",
  "NEED_UPDATED",
  "NEED_CLOSED",
  "STOCK_ADDED",
  "STOCK_UPDATED",
  "CLAIM_CREATED",
  "CLAIM_CANCELLED",
  "CLAIM_PICKED_UP",
  "CLAIM_DELIVERED",
]);

export const ACTIVITY_ENTITY_TYPES = Object.freeze(["NEED", "STOCK", "CLAIM"]);

export const DEFAULT_ACTIVITY_LIMIT = 25;
export const MAX_ACTIVITY_LIMIT = 100;
export const MAX_ACTIVITY_QUERY_PAGES = 10;

const MAX_CURSOR_LENGTH = 512;
const MAX_METADATA_STRING_LENGTH = 100;
const MAX_METADATA_ID_LENGTH = 128;
const ID_METADATA_KEYS = new Set(["needId", "stockId"]);
const ALLOWED_METADATA_KEYS = new Set([
  "item",
  "quantity",
  "previousQuantity",
  "delta",
  "allocatedQuantity",
  "deliveredQuantity",
  "urgency",
  "previousUrgency",
  "shelterName",
  "collectionPoint",
  "reportedActorName",
  "needId",
  "stockId",
]);

function sanitizeControlChars(str) {
  let out = "";
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += str[i];
    }
  }
  return out;
}

function sanitizeMetadata(metadata = {}) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return {};
  }
  const clean = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (!ALLOWED_METADATA_KEYS.has(key) || value === undefined || value === null) {
      continue;
    }
    if (typeof value === "number") {
      if (Number.isFinite(value)) {
        clean[key] = value;
      }
      continue;
    }
    if (typeof value === "string") {
      const stripped = sanitizeControlChars(value).trim();
      if (!stripped) {
        continue;
      }
      const maxLen = ID_METADATA_KEYS.has(key)
        ? MAX_METADATA_ID_LENGTH
        : MAX_METADATA_STRING_LENGTH;
      clean[key] = stripped.slice(0, maxLen);
    }
  }
  return clean;
}

export function buildActivityEvent({
  eventType,
  entityType,
  entityId,
  metadata = {},
  createdAt = new Date().toISOString(),
  ownership = {},
}) {
  const id = `act-${randomUUID()}`;
  const cleanOwnership = {};
  for (const key of ["ownerUserId", "needOwnerUserId", "stockOwnerUserId", "volunteerUserId"]) {
    if (typeof ownership[key] === "string" && ownership[key].trim()) {
      cleanOwnership[key] = ownership[key].trim();
    }
  }
  return {
    scope: ACTIVITY_SCOPE_GLOBAL,
    sortKey: `${createdAt}#${id}`,
    id,
    eventType,
    entityType,
    entityId,
    createdAt,
    visibility: Object.keys(cleanOwnership).length > 0 ? "SCOPED" : "PUBLIC_MVP",
    ...cleanOwnership,
    metadata: sanitizeMetadata(metadata),
  };
}

export function buildActivityPutTransactItem(activityEvent) {
  return {
    Put: {
      TableName: TABLES.ACTIVITY,
      Item: activityEvent,
      ConditionExpression:
        "attribute_not_exists(#scope) AND attribute_not_exists(#sortKey)",
      ExpressionAttributeNames: {
        "#scope": "scope",
        "#sortKey": "sortKey",
      },
    },
  };
}

// Strip internal DynamoDB partition/sort keys and ownership IDs before returning to API consumers.
export function formatPublicActivityEvent(record, { viewer = null } = {}) {
  const rawMetadata = record.metadata || {};
  const canSeeActor =
    !viewer ||
    (Array.isArray(viewer.roles) && viewer.roles.includes("ADMIN")) ||
    (record.volunteerUserId && record.volunteerUserId === viewer.userId);
  const metadata = { ...rawMetadata };
  if (!canSeeActor) {
    delete metadata.reportedActorName;
  }
  return {
    id: record.id,
    eventType: record.eventType,
    entityType: record.entityType,
    entityId: record.entityId,
    createdAt: record.createdAt,
    visibility: record.visibility || "PUBLIC_MVP",
    metadata,
  };
}

export function encodeActivityCursor(lastKey) {
  if (!lastKey || typeof lastKey.sortKey !== "string" || !lastKey.sortKey) {
    return null;
  }
  return Buffer.from(
    JSON.stringify({ sortKey: lastKey.sortKey }),
    "utf8"
  ).toString("base64url");
}

export function decodeActivityCursor(rawCursor) {
  if (typeof rawCursor !== "string") {
    return {
      ok: false,
      error: { code: "INVALID_CURSOR", message: "cursor must be a valid token." },
    };
  }
  const trimmed = rawCursor.trim();
  if (!trimmed || trimmed.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9\-_]+$/.test(trimmed)) {
    return {
      ok: false,
      error: { code: "INVALID_CURSOR", message: "cursor must be a valid token." },
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(trimmed, "base64url").toString("utf8"));
  } catch {
    return {
      ok: false,
      error: { code: "INVALID_CURSOR", message: "cursor must be a valid token." },
    };
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.keys(parsed).length !== 1 ||
    typeof parsed.sortKey !== "string"
  ) {
    return {
      ok: false,
      error: { code: "INVALID_CURSOR", message: "cursor must be a valid token." },
    };
  }

  const parts = parsed.sortKey.split("#");
  if (parts.length !== 2 || Number.isNaN(Date.parse(parts[0])) || !parts[1]) {
    return {
      ok: false,
      error: { code: "INVALID_CURSOR", message: "cursor must be a valid token." },
    };
  }

  // Always force GLOBAL scope so a cursor can never query arbitrary partitions.
  return {
    ok: true,
    value: {
      scope: ACTIVITY_SCOPE_GLOBAL,
      sortKey: parsed.sortKey,
    },
  };
}

export function parseActivityLimit(rawLimit) {
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") {
    return { ok: true, value: DEFAULT_ACTIVITY_LIMIT };
  }
  if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit.trim())) {
    return {
      ok: false,
      error: {
        code: "INVALID_LIMIT",
        message: `limit must be an integer between 1 and ${MAX_ACTIVITY_LIMIT}.`,
      },
    };
  }
  const value = Number(rawLimit.trim());
  if (!Number.isInteger(value) || value < 1 || value > MAX_ACTIVITY_LIMIT) {
    return {
      ok: false,
      error: {
        code: "INVALID_LIMIT",
        message: `limit must be an integer between 1 and ${MAX_ACTIVITY_LIMIT}.`,
      },
    };
  }
  return { ok: true, value };
}

export function validateEventType(rawType) {
  if (typeof rawType !== "string" || !ACTIVITY_EVENT_TYPES.includes(rawType)) {
    return {
      ok: false,
      error: {
        code: "INVALID_EVENT_TYPE",
        message: `eventType must be one of: ${ACTIVITY_EVENT_TYPES.join(", ")}.`,
      },
    };
  }
  return { ok: true, value: rawType };
}

export function validateEntityType(rawType) {
  if (typeof rawType !== "string" || !ACTIVITY_ENTITY_TYPES.includes(rawType)) {
    return {
      ok: false,
      error: {
        code: "INVALID_ENTITY_TYPE",
        message: `entityType must be one of: ${ACTIVITY_ENTITY_TYPES.join(", ")}.`,
      },
    };
  }
  return { ok: true, value: rawType };
}

export function validateEntityId(rawId) {
  return validateId(rawId, "entityId");
}
