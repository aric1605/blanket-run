import { getRemainingDemand, isNeedClaimable } from "./inventoryIntelligence.mjs";
import { ALLOWED_ITEMS } from "./validation.mjs";

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function roundOne(val) {
  return Number(val.toFixed(1));
}

function safeRate(numerator, denominator) {
  if (!denominator || denominator <= 0) return null;
  return roundOne((numerator / denominator) * 100);
}

function parseDateBound(rawValue, { isEnd = false } = {}) {
  if (rawValue === undefined || rawValue === null || rawValue === "") {
    return { ok: true, value: null, normalized: null };
  }
  if (typeof rawValue !== "string") {
    return {
      ok: false,
      error: {
        code: "INVALID_DATE",
        message: `${isEnd ? "endDate" : "startDate"} must be a valid YYYY-MM-DD or ISO-8601 date string.`,
      },
    };
  }
  const trimmed = rawValue.trim();
  if (DATE_ONLY_PATTERN.test(trimmed)) {
    const iso = isEnd ? `${trimmed}T23:59:59.999Z` : `${trimmed}T00:00:00.000Z`;
    const ms = Date.parse(iso);
    if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== trimmed) {
      return {
        ok: false,
        error: {
          code: "INVALID_DATE",
          message: `${isEnd ? "endDate" : "startDate"} is not a valid calendar date.`,
        },
      };
    }
    return { ok: true, value: ms, normalized: trimmed };
  }

  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) {
    return {
      ok: false,
      error: {
        code: "INVALID_DATE",
        message: `${isEnd ? "endDate" : "startDate"} must be a valid YYYY-MM-DD or ISO-8601 date string.`,
      },
    };
  }
  return { ok: true, value: ms, normalized: new Date(ms).toISOString() };
}

export function validateAnalyticsFilters(query = {}) {
  let item = null;
  if (query.item !== undefined && query.item !== "") {
    if (typeof query.item !== "string" || !ALLOWED_ITEMS.includes(query.item.trim())) {
      return {
        ok: false,
        error: {
          code: "INVALID_ITEM",
          message: `item must be one of: ${ALLOWED_ITEMS.join(", ")}.`,
        },
      };
    }
    item = query.item.trim();
  }

  const startRes = parseDateBound(query.startDate, { isEnd: false });
  if (!startRes.ok) return startRes;

  const endRes = parseDateBound(query.endDate, { isEnd: true });
  if (!endRes.ok) return endRes;

  if (startRes.value !== null && endRes.value !== null && startRes.value > endRes.value) {
    return {
      ok: false,
      error: {
        code: "INVALID_DATE_RANGE",
        message: "startDate must be earlier than or equal to endDate.",
      },
    };
  }

  return {
    ok: true,
    value: {
      item,
      startMs: startRes.value,
      endMs: endRes.value,
      startDate: startRes.normalized,
      endDate: endRes.normalized,
    },
  };
}

function isWithinRange(isoTimestamp, startMs, endMs) {
  if (startMs === null && endMs === null) return true;
  if (typeof isoTimestamp !== "string") return false;
  const ms = Date.parse(isoTimestamp);
  if (Number.isNaN(ms)) return false;
  if (startMs !== null && ms < startMs) return false;
  if (endMs !== null && ms > endMs) return false;
  return true;
}

function durationHours(startIso, endIso) {
  if (typeof startIso !== "string" || typeof endIso !== "string") return null;
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return null;
  return (endMs - startMs) / 3600000;
}

function averageOf(values) {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return roundOne(sum / values.length);
}

/**
 * Pure impact analytics calculator with strict winter-relief accounting:
 * - Reserved supplies are NOT delivered supplies.
 * - Cancelled claims NEVER count as deliveries.
 * - Closed needs are NOT automatically fulfilled; unfulfilled closed demand is reported separately.
 * - Item categories are never treated as interchangeable.
 * - Missing/invalid timestamps are omitted from duration averages rather than fabricated.
 * - No "people helped" estimate is fabricated.
 */
export function calculateImpactAnalytics({
  needs = [],
  stock = [],
  claims = [],
  filters = {},
} = {}) {
  const { item = null, startMs = null, endMs = null, startDate = null, endDate = null } = filters;
  const activeItems = item ? [item] : [...ALLOWED_ITEMS];

  // 1. Current-state Needs metrics (never filtered by historical date range)
  let totalNeeds = 0;
  let fulfilledNeedsCount = 0;
  let closedUnfulfilledNeedsCount = 0;
  let activeNeedsCount = 0;
  let totalRequestedUnitsOnNeeds = 0;
  let totalDeliveredUnitsOnNeeds = 0;
  let totalAllocatedUnitsOnNeeds = 0;
  let outstandingClaimableDemand = 0;
  let unfulfilledClosedDemand = 0;

  for (const need of needs) {
    if (!need || !ALLOWED_ITEMS.includes(need.item)) continue;
    if (item && need.item !== item) continue;

    totalNeeds += 1;
    const qty = Math.max(0, Number(need.quantity) || 0);
    const allocated = Math.max(0, Number(need.allocatedQuantity) || 0);
    const delivered = Math.max(0, Number(need.deliveredQuantity) || 0);

    totalRequestedUnitsOnNeeds += qty;
    totalAllocatedUnitsOnNeeds += allocated;
    totalDeliveredUnitsOnNeeds += delivered;

    if (qty > 0 && delivered === qty) {
      fulfilledNeedsCount += 1;
    } else if (need.isClosed === true) {
      closedUnfulfilledNeedsCount += 1;
      unfulfilledClosedDemand += Math.max(0, qty - delivered);
    } else if (isNeedClaimable(need)) {
      activeNeedsCount += 1;
      outstandingClaimableDemand += getRemainingDemand(need);
    }
  }

  // 2. Current-state Inventory metrics (never filtered by historical date range)
  let totalStockQuantity = 0;
  let availableInventory = 0;
  let stockRecordsCount = 0;

  for (const record of stock) {
    if (!record || !ALLOWED_ITEMS.includes(record.item)) continue;
    if (item && record.item !== item) continue;

    const qty = Math.max(0, Number(record.quantity) || 0);
    const avail = Math.max(0, Number(record.availableQuantity) || 0);
    totalStockQuantity += qty;
    availableInventory += avail;
    stockRecordsCount += 1;
  }
  const allocatedOrDeliveredStock = Math.max(0, totalStockQuantity - availableInventory);

  // 3. Claims & Historical Delivery metrics (respect item + date-range filters)
  let claimedCount = 0;
  let pickedUpCount = 0;
  let completedClaimsCount = 0;
  let cancelledClaimsCount = 0;
  let activeReservedQuantity = 0;
  let totalDeliveredUnits = 0;

  const deliveredByItemMap = new Map(activeItems.map((code) => [code, 0]));
  const trendsMap = new Map();
  const claimToPickupHours = [];
  const pickupToDeliveryHours = [];
  const totalDeliveryHours = [];

  for (const claim of claims) {
    if (!claim || !ALLOWED_ITEMS.includes(claim.item)) continue;
    if (item && claim.item !== item) continue;

    const qty = Math.max(0, Number(claim.quantity) || 0);
    const createdInRange = isWithinRange(claim.createdAt, startMs, endMs);
    const deliveredInRange =
      claim.status === "DELIVERED" && isWithinRange(claim.deliveredAt, startMs, endMs);

    if (createdInRange) {
      if (claim.status === "CLAIMED") {
        claimedCount += 1;
        activeReservedQuantity += qty;
      } else if (claim.status === "PICKED_UP") {
        pickedUpCount += 1;
        activeReservedQuantity += qty;
      } else if (claim.status === "DELIVERED") {
        completedClaimsCount += 1;
      } else if (claim.status === "CANCELLED") {
        cancelledClaimsCount += 1;
      }

      const c2p = durationHours(claim.createdAt, claim.pickedUpAt);
      if (c2p !== null) claimToPickupHours.push(c2p);
    }

    // Deliveries & delivery trends use deliveredAt so date filters capture when impact actually occurred.
    if (deliveredInRange) {
      totalDeliveredUnits += qty;
      deliveredByItemMap.set(claim.item, (deliveredByItemMap.get(claim.item) || 0) + qty);

      const p2d = durationHours(claim.pickedUpAt, claim.deliveredAt);
      if (p2d !== null) pickupToDeliveryHours.push(p2d);

      const totalDur = durationHours(claim.createdAt, claim.deliveredAt);
      if (totalDur !== null) totalDeliveryHours.push(totalDur);

      if (typeof claim.deliveredAt === "string" && !Number.isNaN(Date.parse(claim.deliveredAt))) {
        const day = new Date(Date.parse(claim.deliveredAt)).toISOString().slice(0, 10);
        if (!trendsMap.has(day)) {
          trendsMap.set(day, { date: day, totalUnits: 0, claimCount: 0, byItem: {} });
        }
        const bucket = trendsMap.get(day);
        bucket.totalUnits += qty;
        bucket.claimCount += 1;
        bucket.byItem[claim.item] = (bucket.byItem[claim.item] || 0) + qty;
      }
    }
  }

  const activeClaimsCount = claimedCount + pickedUpCount;
  const totalClaimsInRange = activeClaimsCount + completedClaimsCount + cancelledClaimsCount;

  const deliveredByItem = activeItems.map((code) => ({
    item: code,
    deliveredUnits: deliveredByItemMap.get(code) || 0,
  }));

  const deliveryTrends = [...trendsMap.values()].sort((a, b) => a.date.localeCompare(b.date));

  const needFulfillmentRatePercent = safeRate(fulfilledNeedsCount, totalNeeds);
  const stockUtilisationPercent = safeRate(allocatedOrDeliveredStock, totalStockQuantity);

  return {
    filters: { item, startDate, endDate },
    summary: {
      totalDeliveredUnits,
      fulfilledNeedsCount,
      needFulfillmentRatePercent,
      // Retained for backwards compatibility; equals fulfilledNeedsCount / totalNeeds.
      shelterFulfillmentRatePercent: needFulfillmentRatePercent,
      unitFulfillmentRatePercent: safeRate(totalDeliveredUnitsOnNeeds, totalRequestedUnitsOnNeeds),
      activeClaimsCount,
      completedClaimsCount,
      cancelledClaimsCount,
      claimCancellationRatePercent: safeRate(cancelledClaimsCount, totalClaimsInRange),
      outstandingClaimableDemand,
      unfulfilledClosedDemand,
      availableInventory,
      activeReservedQuantity,
      historicallyDeliveredQuantity: totalDeliveredUnits,
      stockUtilisationPercent,
      stockAllocationAndDeliveryRatePercent: stockUtilisationPercent,
    },
    needsBreakdown: {
      scope: "CURRENT_STATE",
      totalNeeds,
      fulfilledNeedsCount,
      closedUnfulfilledNeedsCount,
      activeNeedsCount,
      totalRequestedUnits: totalRequestedUnitsOnNeeds,
      totalAllocatedUnits: totalAllocatedUnitsOnNeeds,
      totalDeliveredUnits: totalDeliveredUnitsOnNeeds,
      outstandingClaimableDemand,
      unfulfilledClosedDemand,
    },
    inventoryBreakdown: {
      scope: "CURRENT_STATE",
      stockRecordsCount,
      totalStockQuantity,
      availableInventory,
      allocatedOrDeliveredStock,
      activeReservedQuantity,
      historicallyDeliveredQuantity: totalDeliveredUnits,
      stockUtilisationPercent: safeRate(allocatedOrDeliveredStock, totalStockQuantity),
    },
    claimsBreakdown: {
      scope: startDate || endDate ? "CURRENT_STATUS_CREATED_IN_RANGE" : "ALL_RECORDED_CLAIMS",
      activeClaimsNote:
        "activeClaimsCount reflects claims that are CURRENTLY CLAIMED or PICKED_UP whose createdAt falls in the selected period — it is not a historical point-in-time snapshot.",
      totalClaims: totalClaimsInRange,
      activeClaimsCount,
      claimedCount,
      pickedUpCount,
      completedClaimsCount,
      cancelledClaimsCount,
      activeReservedQuantity,
      claimCancellationRatePercent: safeRate(cancelledClaimsCount, totalClaimsInRange),
    },
    deliveredByItem,
    deliveryTrends,
    durations: {
      avgClaimToPickupHours: averageOf(claimToPickupHours),
      claimToPickupSampleSize: claimToPickupHours.length,
      avgPickupToDeliveryHours: averageOf(pickupToDeliveryHours),
      pickupToDeliverySampleSize: pickupToDeliveryHours.length,
      avgTotalDeliveryHours: averageOf(totalDeliveryHours),
      totalDeliverySampleSize: totalDeliveryHours.length,
    },
    accountingNotes: {
      noPeopleHelpedClaim:
        "People-helped estimates are intentionally omitted because underlying records track supply units, not unique beneficiaries.",
      reservedVsDelivered:
        "Active reserved quantities (CLAIMED/PICKED_UP) are separated from delivered quantities (DELIVERED); cancelled claims never count as deliveries.",
      closedVsFulfilled:
        "Closed needs are counted separately from fulfilled needs; unfulfilledClosedDemand is reported separately from outstandingClaimableDemand.",
      stockUtilisationMeaning:
        "stockUtilisationPercent combines active reservations and historically delivered units divided by total stock quantity: (totalStockQuantity - availableInventory) / totalStockQuantity.",
      dateFilterBehavior:
        "Date-range filters apply to claim status counts (createdAt; active claims are current status, not historical snapshots) and delivery totals/trends (deliveredAt). Inventory and need metrics always reflect current state.",
      consistency:
        "Aggregated across separate scans of BlanketRun-Needs, BlanketRun-Stock, and BlanketRun-Claims; not an atomic cross-table snapshot.",
    },
    generatedAt: new Date().toISOString(),
  };
}
