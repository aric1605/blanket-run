import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { docClient, TABLES } from "../db.mjs";
import { handler } from "../index.mjs";
import { buildDeliveryRecommendations } from "../utils/deliveryRecommendations.mjs";
import { buildMatchRecommendations } from "../utils/matchingEngine.mjs";

function makeEvent(method, rawPath, queryStringParameters) {
  return {
    version: "2.0",
    rawPath,
    requestContext: { http: { method, path: rawPath } },
    ...(queryStringParameters ? { queryStringParameters } : {}),
  };
}

afterEach(() => {
  mock.restoreAll();
});

describe("matchingEngine (Phase 13)", () => {
  it("excludes closed, fulfilled, and zero-remaining needs and zero-available stock", () => {
    const needs = [
      { id: "n-open", shelterName: "Open Shelter", item: "BLANKETS", quantity: 20, allocatedQuantity: 0, remainingQuantity: 20, deliveredQuantity: 0, urgency: "HIGH", createdAt: "2026-12-19T10:00:00.000Z" },
      { id: "n-closed", shelterName: "Closed Shelter", item: "BLANKETS", quantity: 20, allocatedQuantity: 0, remainingQuantity: 20, deliveredQuantity: 0, urgency: "HIGH", isClosed: true },
      { id: "n-fulfilled", shelterName: "Done Shelter", item: "BLANKETS", quantity: 20, allocatedQuantity: 20, remainingQuantity: 0, deliveredQuantity: 20, urgency: "HIGH" },
      { id: "n-reserved", shelterName: "Reserved Shelter", item: "BLANKETS", quantity: 20, allocatedQuantity: 20, remainingQuantity: 0, deliveredQuantity: 0, urgency: "HIGH" },
    ];
    const stock = [
      { id: "s-empty", collectionPoint: "Empty Hub", item: "BLANKETS", quantity: 10, availableQuantity: 0 },
      { id: "s-ok", collectionPoint: "Good Hub", item: "BLANKETS", quantity: 30, availableQuantity: 15 },
    ];

    const result = buildMatchRecommendations({ needs, stock });
    assert.equal(result.recommendations.length, 1);
    assert.equal(result.recommendations[0].needId, "n-open");
    assert.equal(result.recommendations[0].recommendedTotal, 15);
    assert.equal(result.recommendations[0].unmatchedDemand, 5);
    assert.equal(result.recommendations[0].fullyCovered, false);
    assert.equal(result.recommendations[0].matches.length, 1);
    assert.equal(result.recommendations[0].matches[0].stockId, "s-ok");
  });

  it("prefers single-source full coverage, supports multi-source partial fill, and never double-allocates", () => {
    const needs = [
      { id: "n-high", shelterName: "Hope", item: "BLANKETS", quantity: 30, allocatedQuantity: 0, remainingQuantity: 30, deliveredQuantity: 0, urgency: "HIGH", createdAt: "2026-12-19T09:00:00.000Z" },
      { id: "n-low", shelterName: "Care", item: "BLANKETS", quantity: 25, allocatedQuantity: 0, remainingQuantity: 25, deliveredQuantity: 0, urgency: "LOW", createdAt: "2026-12-19T10:00:00.000Z" },
    ];
    const stock = [
      { id: "s-a", collectionPoint: "Hub A", item: "BLANKETS", quantity: 30, availableQuantity: 30 },
      { id: "s-b", collectionPoint: "Hub B", item: "BLANKETS", quantity: 12, availableQuantity: 12 },
      { id: "s-c", collectionPoint: "Hub C", item: "BLANKETS", quantity: 10, availableQuantity: 10 },
    ];

    const result = buildMatchRecommendations({ needs, stock });
    const high = result.recommendations[0];
    const low = result.recommendations[1];

    // HIGH takes full 30 from Hub A in one pickup
    assert.equal(high.needId, "n-high");
    assert.equal(high.matches.length, 1);
    assert.equal(high.matches[0].stockId, "s-a");
    assert.equal(high.matches[0].recommendedQuantity, 30);
    assert.equal(high.fullyCovered, true);

    // LOW must NOT reuse Hub A; splits across Hub B (12) and Hub C (10), leaving 3 unmatched
    assert.equal(low.needId, "n-low");
    assert.deepEqual(
      low.matches.map((m) => ({ stockId: m.stockId, qty: m.recommendedQuantity })),
      [
        { stockId: "s-b", qty: 12 },
        { stockId: "s-c", qty: 10 },
      ]
    );
    assert.equal(low.recommendedTotal, 22);
    assert.equal(low.unmatchedDemand, 3);
  });
});

describe("deliveryRecommendations (Phase 14)", () => {
  it("uses neutral proximity fallback without fabricating 0 km or inflating non-distance weights", () => {
    const needs = [
      { id: "n-1", shelterName: "Hope", item: "JACKETS", quantity: 20, allocatedQuantity: 0, remainingQuantity: 20, deliveredQuantity: 0, urgency: "HIGH", createdAt: "2026-12-18T12:00:00.000Z" },
      { id: "n-2", shelterName: "Calm", item: "JACKETS", quantity: 20, allocatedQuantity: 15, remainingQuantity: 5, deliveredQuantity: 0, urgency: "LOW", createdAt: "2026-12-19T11:00:00.000Z" },
    ];
    const stock = [
      { id: "s-1", collectionPoint: "Central", item: "JACKETS", quantity: 25, availableQuantity: 25 },
    ];

    const result = buildDeliveryRecommendations({
      needs,
      stock,
      nowMs: Date.parse("2026-12-19T12:00:00.000Z"),
    });

    assert.equal(result.comparisonScope, "NONE");
    assert.equal(result.neutralProximityScore, 10);
    assert.equal(result.recommendations.length, 2);
    assert.equal(result.recommendations[0].needId, "n-1");
    assert.equal(result.recommendations[0].distanceKm, null);
    assert.equal(result.recommendations[0].scoreBreakdown.proximity, 10);
    assert.equal(result.recommendations[0].proximitySource, "NEUTRAL_FALLBACK");
    assert.equal(result.recommendations[0].distanceUsedInScore, false);
    assert.equal(result.recommendations[0].scoreBreakdown.urgency, 35);
    assert.ok(result.recommendations[0].priorityScore > result.recommendations[1].priorityScore);
    assert.match(result.recommendations[0].reasons.join(" "), /neutral proximity fallback/);
  });

  it("compares only equivalent distance scopes and avoids ranking advantage for missing coordinates", () => {
    const needs = [
      {
        id: "n-full",
        shelterName: "Hope Full",
        item: "FOOD",
        quantity: 20,
        allocatedQuantity: 0,
        remainingQuantity: 20,
        deliveredQuantity: 0,
        urgency: "HIGH",
        createdAt: "2026-12-19T10:00:00.000Z",
        location: { latitude: 28.6139, longitude: 77.209 },
      },
      {
        id: "n-nocoords",
        shelterName: "Hope Unknown",
        item: "FOOD",
        quantity: 20,
        allocatedQuantity: 0,
        remainingQuantity: 20,
        deliveredQuantity: 0,
        urgency: "HIGH",
        createdAt: "2026-12-19T10:00:00.000Z",
      },
    ];
    const stock = [
      {
        id: "s-near",
        collectionPoint: "Near Hub",
        item: "FOOD",
        quantity: 20,
        availableQuantity: 20,
        location: { latitude: 28.62, longitude: 77.215 },
      },
      {
        id: "s-far",
        collectionPoint: "Far Hub",
        item: "FOOD",
        quantity: 20,
        availableQuantity: 20,
        location: { latitude: 28.45, longitude: 77.02 },
      },
      {
        id: "s-none",
        collectionPoint: "Unlocated Hub",
        item: "FOOD",
        quantity: 20,
        availableQuantity: 20,
      },
    ];

    const result = buildDeliveryRecommendations({
      needs,
      stock,
      volunteerCoords: { latitude: 28.625, longitude: 77.219 },
      nowMs: Date.parse("2026-12-19T12:00:00.000Z"),
    });

    assert.equal(result.comparisonScope, "VOLUNTEER_TO_STOCK_TO_SHELTER");

    // Near full-scope pair MUST outrank missing-coordinate pair (no missing-coord inflation).
    assert.equal(result.recommendations[0].needId, "n-full");
    assert.equal(result.recommendations[0].stockId, "s-near");
    assert.equal(result.recommendations[0].distanceType, "STRAIGHT_LINE_HAVERSINE");
    assert.equal(result.recommendations[0].distanceScope, "VOLUNTEER_TO_STOCK_TO_SHELTER");
    assert.equal(result.recommendations[0].distanceUsedInScore, true);
    assert.equal(result.recommendations[0].proximitySource, "MEASURED_HAVERSINE");
    assert.ok(result.recommendations[0].scoreBreakdown.proximity > 10);

    const unknownPair = result.recommendations.find(
      (r) => r.needId === "n-nocoords" && r.stockId === "s-none"
    );
    assert.ok(unknownPair);
    assert.equal(unknownPair.distanceKm, null);
    assert.equal(unknownPair.distanceUsedInScore, false);
    assert.equal(unknownPair.proximitySource, "NEUTRAL_FALLBACK");
    assert.equal(unknownPair.scoreBreakdown.proximity, 10);
    assert.ok(result.recommendations[0].priorityScore > unknownPair.priorityScore);

    // Stock-to-shelter-only (1-leg) must NOT be compared directly against 2-leg pairs when 2-leg exists.
    const farPair = result.recommendations.find(
      (r) => r.needId === "n-full" && r.stockId === "s-far"
    );
    assert.equal(farPair.distanceUsedInScore, true);
    assert.ok(result.recommendations[0].distanceKm < farPair.distanceKm);
    assert.ok(result.recommendations[0].priorityScore > farPair.priorityScore);
  });

  it("scores STOCK_TO_SHELTER pairs alongside missing-coordinate pairs using neutral fallback", () => {
    const needs = [
      {
        id: "n-located",
        shelterName: "Hope Located",
        item: "FOOD",
        quantity: 20,
        allocatedQuantity: 0,
        remainingQuantity: 20,
        deliveredQuantity: 0,
        urgency: "HIGH",
        createdAt: "2026-12-19T10:00:00.000Z",
        location: { latitude: 28.6139, longitude: 77.209 },
      },
      {
        id: "n-unlocated",
        shelterName: "Hope Unlocated",
        item: "FOOD",
        quantity: 20,
        allocatedQuantity: 0,
        remainingQuantity: 20,
        deliveredQuantity: 0,
        urgency: "HIGH",
        createdAt: "2026-12-19T10:00:00.000Z",
      },
    ];
    const stock = [
      {
        id: "s-only-near",
        collectionPoint: "Near Hub",
        item: "FOOD",
        quantity: 20,
        availableQuantity: 20,
        location: { latitude: 28.615, longitude: 77.21 },
      },
      {
        id: "s-unlocated",
        collectionPoint: "No Coords Hub",
        item: "FOOD",
        quantity: 20,
        availableQuantity: 20,
      },
    ];

    const result = buildDeliveryRecommendations({
      needs,
      stock,
      volunteerCoords: null,
      nowMs: Date.parse("2026-12-19T12:00:00.000Z"),
    });

    assert.equal(result.comparisonScope, "STOCK_TO_SHELTER");
    assert.equal(result.recommendations[0].needId, "n-located");
    assert.equal(result.recommendations[0].stockId, "s-only-near");
    assert.equal(result.recommendations[0].distanceScope, "STOCK_TO_SHELTER");
    assert.equal(result.recommendations[0].distanceUsedInScore, true);
    assert.equal(result.recommendations[0].proximitySource, "MEASURED_HAVERSINE");

    const unlocated = result.recommendations.find(
      (r) => r.needId === "n-unlocated" && r.stockId === "s-unlocated"
    );
    assert.equal(unlocated.distanceKm, null);
    assert.equal(unlocated.distanceUsedInScore, false);
    assert.equal(unlocated.proximitySource, "NEUTRAL_FALLBACK");
    assert.equal(unlocated.scoreBreakdown.proximity, 10);
    assert.ok(result.recommendations[0].priorityScore > unlocated.priorityScore);
  });
});

describe("recommendations API routes (Phases 13-14)", () => {
  it("handles GET /recommendations/matches and GET /recommendations/deliveries with filters and pagination", async () => {
    mock.method(docClient, "send", async (cmd) => {
      if (cmd.input.TableName === TABLES.NEEDS) {
        return {
          Items: [
            { id: "n-1", shelterName: "Hope", item: "BLANKETS", quantity: 10, allocatedQuantity: 0, remainingQuantity: 10, deliveredQuantity: 0, urgency: "HIGH", createdAt: "2026-12-19T10:00:00.000Z" },
            { id: "n-2", shelterName: "Care", item: "FOOD", quantity: 10, allocatedQuantity: 0, remainingQuantity: 10, deliveredQuantity: 0, urgency: "MEDIUM", createdAt: "2026-12-19T10:00:00.000Z" },
          ],
        };
      }
      return {
        Items: [
          { id: "s-1", collectionPoint: "Hub 1", item: "BLANKETS", quantity: 12, availableQuantity: 12 },
          { id: "s-2", collectionPoint: "Hub 2", item: "FOOD", quantity: 12, availableQuantity: 12 },
        ],
      };
    });

    const matchRes = await handler(
      makeEvent("GET", "/recommendations/matches", { item: "BLANKETS", needId: "n-1" })
    );
    assert.equal(matchRes.statusCode, 200);
    const matchBody = JSON.parse(matchRes.body);
    assert.equal(matchBody.recommendations.length, 1);
    assert.equal(matchBody.recommendations[0].needId, "n-1");

    const delivRes = await handler(
      makeEvent("GET", "/recommendations/deliveries", { item: "FOOD", limit: "1" })
    );
    assert.equal(delivRes.statusCode, 200);
    const delivBody = JSON.parse(delivRes.body);
    assert.equal(delivBody.recommendations.length, 1);
    assert.equal(delivBody.recommendations[0].item, "FOOD");
  });

  it("rejects invalid query params on recommendation routes with 400", async () => {
    const r1 = await handler(makeEvent("GET", "/recommendations/matches", { item: "SHOES" }));
    assert.equal(r1.statusCode, 400);

    const r2 = await handler(makeEvent("GET", "/recommendations/deliveries", { lat: "28.6" }));
    assert.equal(r2.statusCode, 400);
    assert.equal(JSON.parse(r2.body).error.code, "INCOMPLETE_COORDINATES");

    const r3 = await handler(
      makeEvent("GET", "/recommendations/deliveries", { lat: "120", lng: "77.2" })
    );
    assert.equal(r3.statusCode, 400);
    assert.equal(JSON.parse(r3.body).error.code, "INVALID_COORDINATES");

    const r4 = await handler(makeEvent("GET", "/recommendations/deliveries", { limit: "0" }));
    assert.equal(r4.statusCode, 400);
    assert.equal(JSON.parse(r4.body).error.code, "INVALID_LIMIT");
  });
});
