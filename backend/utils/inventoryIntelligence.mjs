import { ALLOWED_ITEMS, MAX_QUANTITY } from "./validation.mjs";

export const DEFAULT_LOW_STOCK_THRESHOLD = 10;

export function resolveLowStockThreshold(rawValue, envValue = process.env.LOW_STOCK_THRESHOLD) {
  const candidate =
    rawValue !== undefined && rawValue !== null && rawValue !== ""
      ? rawValue
      : envValue !== undefined && envValue !== null && envValue !== ""
        ? envValue
        : DEFAULT_LOW_STOCK_THRESHOLD;

  if (typeof candidate === "number") {
    if (!Number.isInteger(candidate) || candidate < 0 || candidate > MAX_QUANTITY) {
      return {
        ok: false,
        error: {
          code: "INVALID_THRESHOLD",
          message: `threshold must be an integer between 0 and ${MAX_QUANTITY}.`,
        },
      };
    }
    return { ok: true, value: candidate };
  }

  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (!/^\d+$/.test(trimmed)) {
      return {
        ok: false,
        error: {
          code: "INVALID_THRESHOLD",
          message: `threshold must be an integer between 0 and ${MAX_QUANTITY}.`,
        },
      };
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_QUANTITY) {
      return {
        ok: false,
        error: {
          code: "INVALID_THRESHOLD",
          message: `threshold must be an integer between 0 and ${MAX_QUANTITY}.`,
        },
      };
    }
    return { ok: true, value: parsed };
  }

  return {
    ok: false,
    error: {
      code: "INVALID_THRESHOLD",
      message: `threshold must be an integer between 0 and ${MAX_QUANTITY}.`,
    },
  };
}

export function getRemainingDemand(need) {
  if (!need) return 0;
  if (typeof need.remainingQuantity === "number") {
    return Math.max(0, need.remainingQuantity);
  }
  return Math.max(0, (need.quantity ?? 0) - (need.allocatedQuantity ?? 0));
}

export function isNeedClaimable(need) {
  if (!need || need.isClosed === true) return false;
  if (need.deliveredQuantity === need.quantity) return false;
  return getRemainingDemand(need) > 0;
}

export function getStockLevelStatus(availableQuantity, threshold = DEFAULT_LOW_STOCK_THRESHOLD) {
  if (availableQuantity <= 0) {
    return "OUT_OF_STOCK";
  }
  if (availableQuantity <= threshold) {
    return "LOW_STOCK";
  }
  return "SUFFICIENT";
}

function createEmptyCategorySummary(item) {
  return {
    item,
    totalStockQuantity: 0,
    availableQuantity: 0,
    allocatedOrDeliveredQuantity: 0,
    remainingDemandQuantity: 0,
    openNeedsCount: 0,
    stockRecordsCount: 0,
    outOfStockPoints: 0,
    lowStockPoints: 0,
    shortage: 0,
    surplus: 0,
    demandCoveragePercent: null,
    stockStatus: "OUT_OF_STOCK",
    shortageStatus: "NO_DEMAND",
  };
}

export function calculateShortages({
  needs = [],
  stock = [],
  threshold = DEFAULT_LOW_STOCK_THRESHOLD,
} = {}) {
  const byItem = new Map(
    ALLOWED_ITEMS.map((item) => [item, createEmptyCategorySummary(item)])
  );
  const stockAlerts = [];

  for (const record of stock) {
    if (!record || !byItem.has(record.item)) continue;
    const summary = byItem.get(record.item);
    const total = Math.max(0, Number(record.quantity) || 0);
    const available = Math.max(0, Number(record.availableQuantity) || 0);
    const allocatedOrDelivered = Math.max(0, total - available);

    summary.totalStockQuantity += total;
    summary.availableQuantity += available;
    summary.allocatedOrDeliveredQuantity += allocatedOrDelivered;
    summary.stockRecordsCount += 1;

    const pointStatus = getStockLevelStatus(available, threshold);
    if (pointStatus === "OUT_OF_STOCK") {
      summary.outOfStockPoints += 1;
      stockAlerts.push({
        stockId: record.id,
        collectionPoint: record.collectionPoint,
        item: record.item,
        quantity: total,
        availableQuantity: available,
        status: pointStatus,
      });
    } else if (pointStatus === "LOW_STOCK") {
      summary.lowStockPoints += 1;
      stockAlerts.push({
        stockId: record.id,
        collectionPoint: record.collectionPoint,
        item: record.item,
        quantity: total,
        availableQuantity: available,
        status: pointStatus,
      });
    }
  }

  for (const need of needs) {
    if (!need || !byItem.has(need.item) || !isNeedClaimable(need)) continue;
    const summary = byItem.get(need.item);
    summary.remainingDemandQuantity += getRemainingDemand(need);
    summary.openNeedsCount += 1;
  }

  const items = [];
  const totals = {
    totalStockQuantity: 0,
    availableQuantity: 0,
    allocatedOrDeliveredQuantity: 0,
    remainingDemandQuantity: 0,
    shortage: 0,
    surplus: 0,
    outOfStockCategories: 0,
    lowStockCategories: 0,
    shortageCategories: 0,
    outOfStockPoints: 0,
    lowStockPoints: 0,
  };

  for (const item of ALLOWED_ITEMS) {
    const summary = byItem.get(item);
    summary.shortage = Math.max(
      0,
      summary.remainingDemandQuantity - summary.availableQuantity
    );
    summary.surplus = Math.max(
      0,
      summary.availableQuantity - summary.remainingDemandQuantity
    );

    if (summary.remainingDemandQuantity === 0) {
      summary.demandCoveragePercent = null;
      summary.shortageStatus = "NO_DEMAND";
    } else {
      summary.demandCoveragePercent = Math.min(
        100,
        Math.round((summary.availableQuantity / summary.remainingDemandQuantity) * 100)
      );
      summary.shortageStatus = summary.shortage > 0 ? "SHORTAGE" : "COVERED";
    }

    summary.stockStatus = getStockLevelStatus(summary.availableQuantity, threshold);

    totals.totalStockQuantity += summary.totalStockQuantity;
    totals.availableQuantity += summary.availableQuantity;
    totals.allocatedOrDeliveredQuantity += summary.allocatedOrDeliveredQuantity;
    totals.remainingDemandQuantity += summary.remainingDemandQuantity;
    totals.shortage += summary.shortage;
    totals.surplus += summary.surplus;
    totals.outOfStockPoints += summary.outOfStockPoints;
    totals.lowStockPoints += summary.lowStockPoints;
    if (summary.stockStatus === "OUT_OF_STOCK") totals.outOfStockCategories += 1;
    if (summary.stockStatus === "LOW_STOCK") totals.lowStockCategories += 1;
    if (summary.shortage > 0) totals.shortageCategories += 1;

    items.push(summary);
  }

  stockAlerts.sort((a, b) => {
    if (a.availableQuantity !== b.availableQuantity) {
      return a.availableQuantity - b.availableQuantity;
    }
    return String(a.item).localeCompare(String(b.item));
  });

  return {
    lowStockThreshold: threshold,
    items,
    stockAlerts,
    totals,
    generatedAt: new Date().toISOString(),
    consistencyNote:
      "Aggregated across separate scans of BlanketRun-Needs and BlanketRun-Stock; not an atomic cross-table snapshot under concurrent writes.",
  };
}
