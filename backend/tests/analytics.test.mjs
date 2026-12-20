import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { docClient, TABLES } from "../db.mjs";
import { handler } from "../index.mjs";
import {
  calculateImpactAnalytics,
  validateAnalyticsFilters,
} from "../utils/impactAnalytics.mjs";

const savedEnv = {
  AUTH_MODE: process.env.AUTH_MODE,
  COGNITO_ISSUER: process.env.COGNITO_ISSUER,
  COGNITO_APP_CLIENT_ID: process.env.COGNITO_APP_CLIENT_ID,
};

afterEach(() => {
  mock.restoreAll();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("impactAnalytics accounting (Phase 17)", () => {
  it("validates item and date-range filters accurately", () => {
    assert.equal(validateAnalyticsFilters({ item: "BLANKETS", startDate: "2026-12-01", endDate: "2026-12-19" }).ok, true);
    assert.equal(validateAnalyticsFilters({ item: "SHOES" }).ok, false);
    assert.equal(validateAnalyticsFilters({ startDate: "2026-02-30" }).ok, false);
    assert.equal(
      validateAnalyticsFilters({ startDate: "2026-12-20", endDate: "2026-12-10" }).error.code,
      "INVALID_DATE_RANGE"
    );
  });

  it("separates reserved, delivered, cancelled, closed-unfulfilled, and computes durations gracefully", () => {
    const needs = [
      { id: "n1", item: "BLANKETS", quantity: 20, allocatedQuantity: 20, remainingQuantity: 0, deliveredQuantity: 20 },
      { id: "n2", item: "BLANKETS", quantity: 30, allocatedQuantity: 10, remainingQuantity: 20, deliveredQuantity: 0, isClosed: true },
      { id: "n3", item: "FOOD", quantity: 15, allocatedQuantity: 5, remainingQuantity: 10, deliveredQuantity: 0 },
    ];
    const stock = [
      { id: "s1", item: "BLANKETS", quantity: 50, availableQuantity: 20 },
      { id: "s2", item: "FOOD", quantity: 20, availableQuantity: 15 },
    ];
    const claims = [
      {
        id: "c1",
        item: "BLANKETS",
        quantity: 20,
        status: "DELIVERED",
        createdAt: "2026-12-10T10:00:00.000Z",
        pickedUpAt: "2026-12-10T12:00:00.000Z",
        deliveredAt: "2026-12-10T15:00:00.000Z",
      },
      {
        id: "c2",
        item: "BLANKETS",
        quantity: 10,
        status: "CLAIMED",
        createdAt: "2026-12-11T10:00:00.000Z",
      },
      {
        id: "c3",
        item: "BLANKETS",
        quantity: 8,
        status: "CANCELLED",
        createdAt: "2026-12-11T11:00:00.000Z",
        cancelledAt: "2026-12-11T12:00:00.000Z",
      },
      {
        id: "c4",
        item: "FOOD",
        quantity: 5,
        status: "PICKED_UP",
        createdAt: "2026-12-12T08:00:00.000Z",
        pickedUpAt: "2026-12-12T10:00:00.000Z",
      },
      // Legacy delivered claim missing pickedUpAt — counted in units, skipped in pickup-to-delivery duration
      {
        id: "c5",
        item: "FOOD",
        quantity: 4,
        status: "DELIVERED",
        createdAt: "2026-12-12T09:00:00.000Z",
        deliveredAt: "2026-12-12T13:00:00.000Z",
      },
    ];

    const report = calculateImpactAnalytics({ needs, stock, claims });

    assert.equal(report.summary.totalDeliveredUnits, 24);
    assert.equal(report.summary.fulfilledNeedsCount, 1);
    assert.equal(report.needsBreakdown.closedUnfulfilledNeedsCount, 1);
    assert.equal(report.needsBreakdown.unfulfilledClosedDemand, 30);
    assert.equal(report.needsBreakdown.outstandingClaimableDemand, 10);
    assert.equal(report.summary.needFulfillmentRatePercent, 33.3);
    assert.equal(report.summary.shelterFulfillmentRatePercent, 33.3);
    assert.equal(report.summary.activeClaimsCount, 2);
    assert.equal(report.summary.activeReservedQuantity, 15);
    assert.equal(report.summary.completedClaimsCount, 2);
    assert.equal(report.summary.cancelledClaimsCount, 1);
    assert.equal(report.summary.claimCancellationRatePercent, 20);
    assert.equal(report.summary.availableInventory, 35);
    assert.equal(report.summary.stockUtilisationPercent, 50);
    assert.equal(report.summary.stockAllocationAndDeliveryRatePercent, 50);
    assert.ok(report.claimsBreakdown.activeClaimsNote);

    // Date-only endDate includes entire UTC day (23:59:59.999Z)
    const endOfDayFilters = validateAnalyticsFilters({
      startDate: "2026-12-12",
      endDate: "2026-12-12",
    });
    const endDayReport = calculateImpactAnalytics({
      needs,
      stock,
      claims: [
        ...claims,
        {
          id: "c-eod",
          item: "FOOD",
          quantity: 3,
          status: "DELIVERED",
          createdAt: "2026-12-12T20:00:00.000Z",
          deliveredAt: "2026-12-12T23:59:59.000Z",
        },
      ],
      filters: endOfDayFilters.value,
    });
    assert.equal(endDayReport.summary.totalDeliveredUnits, 7);

    // Durations skip missing timestamps gracefully
    assert.equal(report.durations.avgClaimToPickupHours, 2);
    assert.equal(report.durations.claimToPickupSampleSize, 2);
    assert.equal(report.durations.avgPickupToDeliveryHours, 3);
    assert.equal(report.durations.pickupToDeliverySampleSize, 1);
    assert.equal(report.durations.avgTotalDeliveryHours, 4.5);
    assert.equal(report.durations.totalDeliverySampleSize, 2);

    // Separate item categories & trends sorted chronologically
    const blankets = report.deliveredByItem.find((r) => r.item === "BLANKETS");
    const food = report.deliveredByItem.find((r) => r.item === "FOOD");
    assert.equal(blankets.deliveredUnits, 20);
    assert.equal(food.deliveredUnits, 4);
    assert.deepEqual(
      report.deliveryTrends.map((t) => ({ date: t.date, totalUnits: t.totalUnits })),
      [
        { date: "2026-12-10", totalUnits: 20 },
        { date: "2026-12-12", totalUnits: 4 },
      ]
    );
    assert.equal(report.peopleHelped, undefined);
  });

  it("handles empty datasets cleanly with null rates and null durations", () => {
    const empty = calculateImpactAnalytics({ needs: [], stock: [], claims: [] });
    assert.equal(empty.summary.totalDeliveredUnits, 0);
    assert.equal(empty.summary.shelterFulfillmentRatePercent, null);
    assert.equal(empty.summary.claimCancellationRatePercent, null);
    assert.equal(empty.summary.stockUtilisationPercent, null);
    assert.equal(empty.durations.avgTotalDeliveryHours, null);
    assert.deepEqual(empty.deliveryTrends, []);
  });
});

describe("GET /analytics/impact route (Phase 17)", () => {
  it("enforces auth scoping in REQUIRED mode and returns 400 on invalid filters", async () => {
    process.env.AUTH_MODE = "REQUIRED";
    process.env.COGNITO_ISSUER = "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_POOL";
    process.env.COGNITO_APP_CLIENT_ID = "client-123";

    const unauth = await handler({
      version: "2.0",
      rawPath: "/analytics/impact",
      requestContext: { http: { method: "GET", path: "/analytics/impact" } },
    });
    assert.equal(unauth.statusCode, 401);

    mock.method(docClient, "send", async (cmd) => {
      if (cmd.input.TableName === TABLES.NEEDS) {
        return {
          Items: [
            { id: "n1", item: "BLANKETS", quantity: 10, allocatedQuantity: 10, remainingQuantity: 0, deliveredQuantity: 10, ownerUserId: "sh-1" },
            { id: "n2", item: "BLANKETS", quantity: 20, allocatedQuantity: 0, remainingQuantity: 20, deliveredQuantity: 0, ownerUserId: "sh-2" },
          ],
        };
      }
      if (cmd.input.TableName === TABLES.STOCK) {
        return { Items: [{ id: "s1", item: "BLANKETS", quantity: 30, availableQuantity: 20, ownerUserId: "col-1" }] };
      }
      return {
        Items: [
          { id: "c1", item: "BLANKETS", quantity: 10, status: "DELIVERED", needOwnerUserId: "sh-1", volunteerUserId: "v-1", createdAt: "2026-12-10T10:00:00.000Z", deliveredAt: "2026-12-10T12:00:00.000Z" },
          { id: "c2", item: "BLANKETS", quantity: 5, status: "DELIVERED", needOwnerUserId: "sh-2", volunteerUserId: "v-2", createdAt: "2026-12-10T10:00:00.000Z", deliveredAt: "2026-12-10T12:00:00.000Z" },
        ],
      };
    });

    const shelterClaims = {
      sub: "sh-1",
      token_use: "access",
      iss: "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_POOL",
      client_id: "client-123",
      exp: Math.floor(Date.now() / 1000) + 3600,
      "cognito:groups": ["SHELTER"],
    };

    const res = await handler({
      version: "2.0",
      rawPath: "/analytics/impact",
      requestContext: {
        http: { method: "GET", path: "/analytics/impact" },
        authorizer: { jwt: { claims: shelterClaims } },
      },
      queryStringParameters: { item: "BLANKETS" },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.dataScope, "ROLE_SCOPED");
    assert.equal(body.metricScopes.needs, "OWNER_SCOPED");
    assert.equal(body.needsBreakdown.totalNeeds, 1);
    assert.equal(body.summary.totalDeliveredUnits, 10);

    const badRes = await handler({
      version: "2.0",
      rawPath: "/analytics/impact",
      requestContext: {
        http: { method: "GET", path: "/analytics/impact" },
        authorizer: { jwt: { claims: shelterClaims } },
      },
      queryStringParameters: { item: "INVALID" },
    });
    assert.equal(badRes.statusCode, 400);

    // Volunteer scoping: never includes another volunteer's claims or delivered units
    const volClaims = {
      sub: "v-1",
      token_use: "access",
      iss: "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_POOL",
      client_id: "client-123",
      exp: Math.floor(Date.now() / 1000) + 3600,
      "cognito:groups": ["VOLUNTEER"],
    };
    const volRes = await handler({
      version: "2.0",
      rawPath: "/analytics/impact",
      requestContext: {
        http: { method: "GET", path: "/analytics/impact" },
        authorizer: { jwt: { claims: volClaims } },
      },
    });
    const volBody = JSON.parse(volRes.body);
    assert.equal(volBody.metricScopes.claims, "ROLE_AND_OWNER_SCOPED");
    assert.equal(volBody.metricScopes.inventory, "GLOBAL_AGGREGATE_NO_PII");
    assert.equal(volBody.summary.totalDeliveredUnits, 10);
    assert.equal(volBody.summary.availableInventory, 20);
  });
});
