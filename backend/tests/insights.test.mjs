import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import { TABLES, docClient } from "../db.mjs";
import { handler } from "../index.mjs";
import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  calculateShortages,
  getStockLevelStatus,
  isNeedClaimable,
  resolveLowStockThreshold,
} from "../utils/inventoryIntelligence.mjs";

function makeEvent(method, rawPath, queryStringParameters) {
  return {
    version: "2.0",
    rawPath,
    ...(queryStringParameters ? { queryStringParameters } : {}),
    requestContext: {
      http: { method, path: rawPath },
    },
  };
}

afterEach(() => {
  mock.restoreAll();
});

describe("inventoryIntelligence utilities", () => {
  it("resolves default, env, and valid/invalid threshold values", () => {
    assert.equal(DEFAULT_LOW_STOCK_THRESHOLD, 10);
    assert.deepEqual(resolveLowStockThreshold(undefined, undefined), { ok: true, value: 10 });
    assert.deepEqual(resolveLowStockThreshold(undefined, "25"), { ok: true, value: 25 });
    assert.deepEqual(resolveLowStockThreshold("0", "25"), { ok: true, value: 0 });
    assert.deepEqual(resolveLowStockThreshold(15, undefined), { ok: true, value: 15 });

    for (const bad of ["-1", "1.5", "abc", 10001, -5, 2.2]) {
      assert.equal(resolveLowStockThreshold(bad, undefined).ok, false, `${bad} should fail`);
    }
  });

  it("distinguishes OUT_OF_STOCK, LOW_STOCK, and SUFFICIENT cleanly", () => {
    assert.equal(getStockLevelStatus(0, 10), "OUT_OF_STOCK");
    assert.equal(getStockLevelStatus(1, 10), "LOW_STOCK");
    assert.equal(getStockLevelStatus(10, 10), "LOW_STOCK");
    assert.equal(getStockLevelStatus(11, 10), "SUFFICIENT");
  });

  it("excludes closed and fulfilled needs from claimable demand", () => {
    assert.equal(
      isNeedClaimable({ quantity: 40, allocatedQuantity: 10, remainingQuantity: 30, deliveredQuantity: 0 }),
      true
    );
    assert.equal(
      isNeedClaimable({ quantity: 40, allocatedQuantity: 10, remainingQuantity: 30, deliveredQuantity: 0, isClosed: true }),
      false
    );
    assert.equal(
      isNeedClaimable({ quantity: 40, allocatedQuantity: 40, remainingQuantity: 0, deliveredQuantity: 40 }),
      false
    );
    assert.equal(
      isNeedClaimable({ quantity: 40, allocatedQuantity: 40, remainingQuantity: 0, deliveredQuantity: 10 }),
      false
    );
  });

  it("calculates shortage, surplus, coverage, alerts, and handles zero/missing categories", () => {
    const result = calculateShortages({
      threshold: 10,
      needs: [
        // BLANKETS: open remaining = 30 (allocated 10 must NOT count as demand)
        { item: "BLANKETS", quantity: 40, allocatedQuantity: 10, remainingQuantity: 30, deliveredQuantity: 0 },
        // BLANKETS: closed need with remaining 50 -> excluded
        { item: "BLANKETS", quantity: 50, allocatedQuantity: 0, remainingQuantity: 50, deliveredQuantity: 0, isClosed: true },
        // JACKETS: fulfilled -> excluded
        { item: "JACKETS", quantity: 20, allocatedQuantity: 20, remainingQuantity: 0, deliveredQuantity: 20 },
        // MEDICINE: open remaining = 15 with zero supply
        { item: "MEDICINE", quantity: 15, allocatedQuantity: 0, remainingQuantity: 15, deliveredQuantity: 0 },
      ],
      stock: [
        { id: "s1", collectionPoint: "Hub A", item: "BLANKETS", quantity: 20, availableQuantity: 8 },
        { id: "s2", collectionPoint: "Hub B", item: "BLANKETS", quantity: 12, availableQuantity: 12 },
        { id: "s3", collectionPoint: "Hub C", item: "JACKETS", quantity: 25, availableQuantity: 25 },
        { id: "s4", collectionPoint: "Hub D", item: "MEDICINE", quantity: 5, availableQuantity: 0 },
      ],
    });

    const map = new Map(result.items.map((item) => [item.item, item]));
    assert.deepEqual(Array.from(map.keys()), ["BLANKETS", "JACKETS", "FOOD", "MEDICINE"]);

    const blankets = map.get("BLANKETS");
    assert.equal(blankets.totalStockQuantity, 32);
    assert.equal(blankets.availableQuantity, 20);
    assert.equal(blankets.allocatedOrDeliveredQuantity, 12);
    assert.equal(blankets.remainingDemandQuantity, 30);
    assert.equal(blankets.shortage, 10);
    assert.equal(blankets.surplus, 0);
    assert.equal(blankets.demandCoveragePercent, 67);
    assert.equal(blankets.stockStatus, "SUFFICIENT");
    assert.equal(blankets.shortageStatus, "SHORTAGE");
    assert.equal(blankets.lowStockPoints, 1);

    const jackets = map.get("JACKETS");
    assert.equal(jackets.remainingDemandQuantity, 0);
    assert.equal(jackets.availableQuantity, 25);
    assert.equal(jackets.surplus, 25);
    assert.equal(jackets.shortage, 0);
    assert.equal(jackets.demandCoveragePercent, null);
    assert.equal(jackets.shortageStatus, "NO_DEMAND");
    assert.equal(jackets.stockStatus, "SUFFICIENT");

    const food = map.get("FOOD");
    assert.equal(food.totalStockQuantity, 0);
    assert.equal(food.availableQuantity, 0);
    assert.equal(food.remainingDemandQuantity, 0);
    assert.equal(food.demandCoveragePercent, null);
    assert.equal(food.stockStatus, "OUT_OF_STOCK");
    assert.equal(food.shortageStatus, "NO_DEMAND");

    const medicine = map.get("MEDICINE");
    assert.equal(medicine.availableQuantity, 0);
    assert.equal(medicine.remainingDemandQuantity, 15);
    assert.equal(medicine.shortage, 15);
    assert.equal(medicine.demandCoveragePercent, 0);
    assert.equal(medicine.stockStatus, "OUT_OF_STOCK");
    assert.equal(medicine.shortageStatus, "SHORTAGE");
    assert.equal(medicine.outOfStockPoints, 1);

    assert.equal(result.stockAlerts.length, 2);
    assert.deepEqual(
      result.stockAlerts.map((a) => [a.stockId, a.status]),
      [
        ["s4", "OUT_OF_STOCK"],
        ["s1", "LOW_STOCK"],
      ]
    );
    assert.equal(result.totals.shortage, 25);
    assert.equal(result.totals.surplus, 25);
    assert.equal(result.totals.outOfStockCategories, 2);
    assert.equal(result.totals.shortageCategories, 2);
    assert.ok(result.consistencyNote.includes("not an atomic cross-table snapshot"));
  });
});

describe("GET /insights/shortages", () => {
  it("paginates both Needs and Stock scans and returns shortage aggregation", async () => {
    let needsPage = 0;
    let stockPage = 0;
    mock.method(docClient, "send", async (command) => {
      assert.ok(command instanceof ScanCommand);
      if (command.input.TableName === TABLES.NEEDS) {
        needsPage += 1;
        return needsPage === 1
          ? {
              Items: [
                {
                  item: "BLANKETS",
                  quantity: 20,
                  allocatedQuantity: 0,
                  remainingQuantity: 20,
                  deliveredQuantity: 0,
                },
              ],
              LastEvaluatedKey: { id: "n1" },
            }
          : {
              Items: [
                {
                  item: "BLANKETS",
                  quantity: 10,
                  allocatedQuantity: 0,
                  remainingQuantity: 10,
                  deliveredQuantity: 0,
                },
              ],
            };
      }
      if (command.input.TableName === TABLES.STOCK) {
        stockPage += 1;
        return stockPage === 1
          ? {
              Items: [
                {
                  id: "s1",
                  collectionPoint: "Hub A",
                  item: "BLANKETS",
                  quantity: 10,
                  availableQuantity: 5,
                },
              ],
              LastEvaluatedKey: { id: "s1" },
            }
          : {
              Items: [
                {
                  id: "s2",
                  collectionPoint: "Hub B",
                  item: "BLANKETS",
                  quantity: 10,
                  availableQuantity: 10,
                },
              ],
            };
      }
      throw new Error("Unexpected table");
    });

    const res = await handler(makeEvent("GET", "/insights/shortages", { threshold: "8" }));
    assert.equal(res.statusCode, 200);
    assert.equal(needsPage, 2);
    assert.equal(stockPage, 2);

    const body = JSON.parse(res.body);
    assert.equal(body.lowStockThreshold, 8);
    const blankets = body.items.find((i) => i.item === "BLANKETS");
    assert.equal(blankets.remainingDemandQuantity, 30);
    assert.equal(blankets.availableQuantity, 15);
    assert.equal(blankets.shortage, 15);
    assert.equal(blankets.demandCoveragePercent, 50);
    assert.equal(body.stockAlerts.length, 1);
    assert.equal(body.stockAlerts[0].stockId, "s1");
  });

  it("rejects invalid threshold query parameter with 400 INVALID_THRESHOLD", async () => {
    const res = await handler(makeEvent("GET", "/insights/shortages", { threshold: "-5" }));
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_THRESHOLD");
  });
});
