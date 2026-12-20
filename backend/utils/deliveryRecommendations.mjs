import { getRemainingDemand, isNeedClaimable } from "./inventoryIntelligence.mjs";
import { hasValidCoordinates, haversineDistanceKm } from "./location.mjs";

const URGENCY_SCORE = Object.freeze({
  HIGH: 1,
  MEDIUM: 0.6,
  LOW: 0.25,
});

const URGENCY_RANK = Object.freeze({
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
});

export const DELIVERY_SCORE_WEIGHTS = Object.freeze({
  urgency: 35,
  unmetDemand: 20,
  coverage: 15,
  age: 10,
  proximity: 20,
});

const MAX_AGE_HOURS_FOR_NORMALIZATION = 24 * 7; // 7 days
const PROXIMITY_HALF_DECAY_KM = 10;
const NEUTRAL_PROXIMITY_NORM = 0.5; // Equivalent to 10 km; avoids giving missing coords a ranking advantage.
const NEUTRAL_PROXIMITY_SCORE = Number(
  (NEUTRAL_PROXIMITY_NORM * DELIVERY_SCORE_WEIGHTS.proximity).toFixed(2)
);

function computeDistance(volunteerCoords, stockLocation, needLocation) {
  const canPickup = hasValidCoordinates(volunteerCoords) && hasValidCoordinates(stockLocation);
  const canDeliver = hasValidCoordinates(stockLocation) && hasValidCoordinates(needLocation);

  if (canPickup && canDeliver) {
    const pickupKm = haversineDistanceKm(volunteerCoords, stockLocation);
    const deliverKm = haversineDistanceKm(stockLocation, needLocation);
    return {
      distanceKm: Number((pickupKm + deliverKm).toFixed(1)),
      pickupLegKm: pickupKm,
      deliveryLegKm: deliverKm,
      distanceType: "STRAIGHT_LINE_HAVERSINE",
      distanceScope: "VOLUNTEER_TO_STOCK_TO_SHELTER",
    };
  }
  if (canDeliver) {
    const deliverKm = haversineDistanceKm(stockLocation, needLocation);
    return {
      distanceKm: deliverKm,
      pickupLegKm: null,
      deliveryLegKm: deliverKm,
      distanceType: "STRAIGHT_LINE_HAVERSINE",
      distanceScope: "STOCK_TO_SHELTER",
    };
  }
  return {
    distanceKm: null,
    pickupLegKm: null,
    deliveryLegKm: null,
    distanceType: null,
    distanceScope: null,
  };
}

/**
 * Deterministic, explainable delivery prioritisation engine.
 * Compares proximity ONLY within a single equivalent distance scope per response.
 * When distance is missing or belongs to a non-comparable scope, assigns a fixed
 * neutral proximity fallback (10/20 pts) so unknown locations are neither fabricated
 * as 0 km nor artificially inflated above candidates with real distances.
 */
export function buildDeliveryRecommendations({
  needs = [],
  stock = [],
  item,
  volunteerCoords = null,
  limit = 10,
  nowMs = Date.now(),
} = {}) {
  let eligibleNeeds = needs.filter((need) => isNeedClaimable(need));
  if (item) {
    eligibleNeeds = eligibleNeeds.filter((need) => need.item === item);
  }

  const availableStock = stock.filter(
    (s) => s && s.id && (Number(s.availableQuantity) || 0) > 0 && (!item || s.item === item)
  );

  const rawPairs = [];
  let hasVolunteerScope = false;
  let hasStockToShelterScope = false;

  for (const need of eligibleNeeds) {
    const remainingDemand = getRemainingDemand(need);
    const totalRequested = Math.max(1, Number(need.quantity) || remainingDemand);
    const urgencyNorm = URGENCY_SCORE[need.urgency] ?? 0.25;
    const unmetRatio = Math.min(1, remainingDemand / totalRequested);

    const createdMs = Date.parse(need.createdAt || "");
    const needAgeHours = Number.isNaN(createdMs)
      ? 0
      : Math.max(0, Number(((nowMs - createdMs) / 3600000).toFixed(1)));
    const ageNorm = Math.min(1, needAgeHours / MAX_AGE_HOURS_FOR_NORMALIZATION);

    for (const stockItem of availableStock) {
      if (stockItem.item !== need.item) continue;
      const avail = Math.max(0, Number(stockItem.availableQuantity) || 0);
      if (avail <= 0) continue;

      const suggestedQuantity = Math.min(remainingDemand, avail);
      const coverageNorm = Math.min(1, suggestedQuantity / remainingDemand);
      const dist = computeDistance(volunteerCoords, stockItem.location, need.location);
      if (dist.distanceScope === "VOLUNTEER_TO_STOCK_TO_SHELTER") {
        hasVolunteerScope = true;
      } else if (dist.distanceScope === "STOCK_TO_SHELTER") {
        hasStockToShelterScope = true;
      }

      rawPairs.push({
        need,
        stockItem,
        remainingDemand,
        avail,
        suggestedQuantity,
        urgencyNorm,
        unmetRatio,
        coverageNorm,
        needAgeHours,
        ageNorm,
        dist,
      });
    }
  }

  // Choose ONE comparable distance scope for the entire ranked list.
  const comparisonScope = hasVolunteerScope
    ? "VOLUNTEER_TO_STOCK_TO_SHELTER"
    : hasStockToShelterScope
      ? "STOCK_TO_SHELTER"
      : "NONE";

  const candidates = rawPairs.map((pair) => {
    const {
      need,
      stockItem,
      remainingDemand,
      avail,
      suggestedQuantity,
      urgencyNorm,
      unmetRatio,
      coverageNorm,
      needAgeHours,
      ageNorm,
      dist,
    } = pair;

    const distanceUsedInScore =
      comparisonScope !== "NONE" && dist.distanceScope === comparisonScope;

    const proximityScore = distanceUsedInScore
      ? Number(
          (
            (1 / (1 + dist.distanceKm / PROXIMITY_HALF_DECAY_KM)) *
            DELIVERY_SCORE_WEIGHTS.proximity
          ).toFixed(2)
        )
      : NEUTRAL_PROXIMITY_SCORE;

    const scoreBreakdown = {
      urgency: Number((urgencyNorm * DELIVERY_SCORE_WEIGHTS.urgency).toFixed(2)),
      unmetDemand: Number((unmetRatio * DELIVERY_SCORE_WEIGHTS.unmetDemand).toFixed(2)),
      coverage: Number((coverageNorm * DELIVERY_SCORE_WEIGHTS.coverage).toFixed(2)),
      age: Number((ageNorm * DELIVERY_SCORE_WEIGHTS.age).toFixed(2)),
      proximity: proximityScore,
    };

    const priorityScore = Number(
      (
        scoreBreakdown.urgency +
        scoreBreakdown.unmetDemand +
        scoreBreakdown.coverage +
        scoreBreakdown.age +
        scoreBreakdown.proximity
      ).toFixed(1)
    );

    const reasons = [
      `${need.urgency} urgency shelter need (${Math.round(unmetRatio * 100)}% still unallocated).`,
      `Can fulfill ${suggestedQuantity} of ${remainingDemand} remaining ${need.item} from ${stockItem.collectionPoint}.`,
    ];
    if (needAgeHours >= 1) {
      reasons.push(`Need has been open for ${needAgeHours} hour(s).`);
    }
    if (distanceUsedInScore) {
      reasons.push(
        `Estimated straight-line distance: ${dist.distanceKm} km (${dist.distanceScope === "VOLUNTEER_TO_STOCK_TO_SHELTER" ? "volunteer → pickup → shelter" : "pickup → shelter"}; not road distance or travel time).`
      );
    } else if (dist.distanceKm !== null) {
      reasons.push(
        `Informational pickup → shelter straight-line distance: ${dist.distanceKm} km (not directly comparable to ${comparisonScope} candidates); neutral proximity fallback (${NEUTRAL_PROXIMITY_SCORE}/${DELIVERY_SCORE_WEIGHTS.proximity}) applied.`
      );
    } else {
      reasons.push(
        `Distance unavailable (missing coordinates); neutral proximity fallback (${NEUTRAL_PROXIMITY_SCORE}/${DELIVERY_SCORE_WEIGHTS.proximity}) applied without inflating non-distance weights.`
      );
    }

    return {
      needId: need.id,
      shelterName: need.shelterName,
      stockId: stockItem.id,
      collectionPoint: stockItem.collectionPoint,
      item: need.item,
      urgency: need.urgency,
      remainingDemand,
      availableQuantity: avail,
      suggestedQuantity,
      priorityScore,
      scoreBreakdown,
      proximitySource: distanceUsedInScore ? "MEASURED_HAVERSINE" : "NEUTRAL_FALLBACK",
      distanceUsedInScore,
      distanceKm: dist.distanceKm,
      pickupLegKm: dist.pickupLegKm,
      deliveryLegKm: dist.deliveryLegKm,
      distanceType: dist.distanceType,
      distanceScope: dist.distanceScope,
      needAgeHours,
      needCreatedAt: need.createdAt || null,
      ...(need.location ? { needLocation: need.location } : {}),
      ...(stockItem.location ? { stockLocation: stockItem.location } : {}),
      reasons,
    };
  });

  candidates.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    const rankDiff = (URGENCY_RANK[a.urgency] ?? 99) - (URGENCY_RANK[b.urgency] ?? 99);
    if (rankDiff !== 0) return rankDiff;
    if (b.suggestedQuantity !== a.suggestedQuantity) return b.suggestedQuantity - a.suggestedQuantity;
    const timeDiff = (Date.parse(a.needCreatedAt || "") || 0) - (Date.parse(b.needCreatedAt || "") || 0);
    if (timeDiff !== 0) return timeDiff;
    const needDiff = String(a.needId).localeCompare(String(b.needId));
    if (needDiff !== 0) return needDiff;
    return String(a.stockId).localeCompare(String(b.stockId));
  });

  return {
    recommendations: candidates.slice(0, limit),
    totalCandidates: candidates.length,
    comparisonScope,
    neutralProximityScore: NEUTRAL_PROXIMITY_SCORE,
    weights: DELIVERY_SCORE_WEIGHTS,
    distanceDisclaimer:
      "When provided, distanceKm is great-circle straight-line Haversine distance, NOT road travel distance or travel time.",
    advisoryNote:
      "Recommendations are advisory only and do not create claims. Use POST /claims to reserve supplies atomically.",
    generatedAt: new Date().toISOString(),
  };
}
