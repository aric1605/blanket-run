import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import { docClient, TABLES } from "../db.mjs";
import { canViewExactLocation, redactLocation, requireAuth } from "../utils/auth.mjs";
import { buildDeliveryRecommendations } from "../utils/deliveryRecommendations.mjs";
import { buildMatchRecommendations } from "../utils/matchingEngine.mjs";
import { loadLinkedEntityIdsForVolunteer } from "../utils/privacy.mjs";
import { badRequest, ok } from "../utils/response.mjs";
import { validateId, validateItem } from "../utils/validation.mjs";

const DEFAULT_DELIVERY_LIMIT = 10;
const MAX_DELIVERY_LIMIT = 50;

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

function parseOptionalCoords(query) {
  const hasLat = query.lat !== undefined && query.lat !== "";
  const hasLng = query.lng !== undefined && query.lng !== "";

  if (!hasLat && !hasLng) {
    return { ok: true, value: null };
  }
  if (hasLat !== hasLng) {
    return {
      ok: false,
      error: {
        code: "INCOMPLETE_COORDINATES",
        message: "lat and lng query parameters must be supplied together.",
      },
    };
  }
  const lat = Number(query.lat);
  const lng = Number(query.lng);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return {
      ok: false,
      error: {
        code: "INVALID_COORDINATES",
        message: "lat must be between -90 and 90 and lng between -180 and 180.",
      },
    };
  }
  return { ok: true, value: { latitude: lat, longitude: lng } };
}

function parseDeliveryLimit(rawLimit) {
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") {
    return { ok: true, value: DEFAULT_DELIVERY_LIMIT };
  }
  if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit.trim())) {
    return {
      ok: false,
      error: {
        code: "INVALID_LIMIT",
        message: `limit must be an integer between 1 and ${MAX_DELIVERY_LIMIT}.`,
      },
    };
  }
  const value = Number(rawLimit.trim());
  if (!Number.isInteger(value) || value < 1 || value > MAX_DELIVERY_LIMIT) {
    return {
      ok: false,
      error: {
        code: "INVALID_LIMIT",
        message: `limit must be an integer between 1 and ${MAX_DELIVERY_LIMIT}.`,
      },
    };
  }
  return { ok: true, value };
}

function sanitizeRecordForViewer(record, viewer, allowedEntityIds) {
  if (!viewer) return record;
  const canExact = canViewExactLocation(viewer, record, { allowedEntityIds });
  const redacted = redactLocation(record.location, { canViewExact: canExact });
  const copy = { ...record };
  if (redacted) {
    copy.location = redacted;
  } else {
    delete copy.location;
  }
  return copy;
}

export async function getMatchRecommendations({ query = {}, auth } = {}) {
  const authCheck = requireAuth(auth, ["VOLUNTEER", "SHELTER", "ADMIN"]);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const viewer = authCheck.user;

  let needId;
  if (query.needId !== undefined && query.needId !== "") {
    const res = validateId(query.needId, "needId");
    if (!res.ok) return badRequest(res.error.code, res.error.message);
    needId = res.value;
  }

  let item;
  if (query.item !== undefined && query.item !== "") {
    const res = validateItem(query.item);
    if (!res.ok) return badRequest(res.error.code, res.error.message);
    item = res.value;
  }

  const [needs, stock, linked] = await Promise.all([
    scanAllItems(TABLES.NEEDS),
    scanAllItems(TABLES.STOCK),
    viewer ? loadLinkedEntityIdsForVolunteer(viewer) : Promise.resolve({ needIds: new Set(), stockIds: new Set() }),
  ]);

  // Pre-redact BEFORE recommendation computation so protected coordinates never enter engine logic.
  const visibleNeeds = viewer
    ? needs.map((n) => sanitizeRecordForViewer(n, viewer, linked.needIds))
    : needs;
  const visibleStock = viewer
    ? stock.map((s) => sanitizeRecordForViewer(s, viewer, linked.stockIds))
    : stock;

  return ok(buildMatchRecommendations({ needs: visibleNeeds, stock: visibleStock, needId, item }));
}

export async function getDeliveryRecommendations({ query = {}, auth } = {}) {
  const authCheck = requireAuth(auth, ["VOLUNTEER", "ADMIN"]);
  if (!authCheck.ok) {
    return authCheck.response;
  }
  const viewer = authCheck.user;

  let item;
  if (query.item !== undefined && query.item !== "") {
    const res = validateItem(query.item);
    if (!res.ok) return badRequest(res.error.code, res.error.message);
    item = res.value;
  }

  const coordsRes = parseOptionalCoords(query);
  if (!coordsRes.ok) {
    return badRequest(coordsRes.error.code, coordsRes.error.message);
  }

  const limitRes = parseDeliveryLimit(query.limit);
  if (!limitRes.ok) {
    return badRequest(limitRes.error.code, limitRes.error.message);
  }

  const [needs, stock, linked] = await Promise.all([
    scanAllItems(TABLES.NEEDS),
    scanAllItems(TABLES.STOCK),
    viewer ? loadLinkedEntityIdsForVolunteer(viewer) : Promise.resolve({ needIds: new Set(), stockIds: new Set() }),
  ]);

  // Pre-redact exact coordinates BEFORE distance scoring so repeated volunteer lat/lng queries
  // cannot infer protected facility locations through distance changes or ranking shifts.
  const visibleNeeds = viewer
    ? needs.map((n) => sanitizeRecordForViewer(n, viewer, linked.needIds))
    : needs;
  const visibleStock = viewer
    ? stock.map((s) => sanitizeRecordForViewer(s, viewer, linked.stockIds))
    : stock;

  return ok(
    buildDeliveryRecommendations({
      needs: visibleNeeds,
      stock: visibleStock,
      item,
      volunteerCoords: coordsRes.value,
      limit: limitRes.value,
    })
  );
}
