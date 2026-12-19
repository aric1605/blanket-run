import { getRemainingDemand, isNeedClaimable } from "./inventoryIntelligence.mjs";

const URGENCY_RANK = Object.freeze({
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
});

function sortEligibleNeeds(needs) {
  return [...needs].sort((a, b) => {
    const rankDiff = (URGENCY_RANK[a.urgency] ?? 99) - (URGENCY_RANK[b.urgency] ?? 99);
    if (rankDiff !== 0) return rankDiff;
    const timeDiff = (Date.parse(a.createdAt || "") || 0) - (Date.parse(b.createdAt || "") || 0);
    if (timeDiff !== 0) return timeDiff;
    return String(a.id).localeCompare(String(b.id));
  });
}

/**
 * Deterministic, explainable, multi-source matching planner.
 * Never allocates the same available stock units to more than one recommendation
 * within a single returned allocation plan. Advisory only — does not mutate DB.
 */
export function buildMatchRecommendations({
  needs = [],
  stock = [],
  needId,
  item,
} = {}) {
  const virtualAvailable = new Map();
  const validStock = [];

  for (const record of stock) {
    if (!record || !record.id) continue;
    const avail = Math.max(0, Number(record.availableQuantity) || 0);
    if (avail <= 0) continue;
    virtualAvailable.set(record.id, avail);
    validStock.push(record);
  }

  let eligibleNeeds = needs.filter((need) => isNeedClaimable(need));
  if (needId) {
    eligibleNeeds = eligibleNeeds.filter((need) => need.id === needId);
  }
  if (item) {
    eligibleNeeds = eligibleNeeds.filter((need) => need.item === item);
  }
  eligibleNeeds = sortEligibleNeeds(eligibleNeeds);

  const recommendations = [];

  for (const need of eligibleNeeds) {
    const totalRemaining = getRemainingDemand(need);
    let remainingToFill = totalRemaining;
    const matches = [];

    while (remainingToFill > 0) {
      const candidates = validStock
        .filter((s) => s.item === need.item && (virtualAvailable.get(s.id) || 0) > 0)
        .map((s) => ({
          record: s,
          virtualAvail: virtualAvailable.get(s.id) || 0,
        }));

      if (candidates.length === 0) break;

      // Prefer single-source full coverage first, then largest available pool, then deterministic tie-break.
      candidates.sort((a, b) => {
        const aFull = a.virtualAvail >= remainingToFill ? 1 : 0;
        const bFull = b.virtualAvail >= remainingToFill ? 1 : 0;
        if (aFull !== bFull) return bFull - aFull;
        if (b.virtualAvail !== a.virtualAvail) return b.virtualAvail - a.virtualAvail;
        const pointDiff = String(a.record.collectionPoint || "").localeCompare(
          String(b.record.collectionPoint || "")
        );
        if (pointDiff !== 0) return pointDiff;
        return String(a.record.id).localeCompare(String(b.record.id));
      });

      const chosen = candidates[0];
      const recommendedQuantity = Math.min(remainingToFill, chosen.virtualAvail);
      const coversFullRemaining = recommendedQuantity === remainingToFill;

      virtualAvailable.set(chosen.record.id, chosen.virtualAvail - recommendedQuantity);
      remainingToFill -= recommendedQuantity;

      const explanation = coversFullRemaining
        ? `Covers the ${matches.length === 0 ? "full" : "remaining"} demand (${recommendedQuantity} ${need.item}) from ${chosen.record.collectionPoint} in one pickup.`
        : `Supplies ${recommendedQuantity} of ${totalRemaining} remaining ${need.item} from the largest available compatible pool (${chosen.record.collectionPoint}); combine with additional stock.`;

      matches.push({
        stockId: chosen.record.id,
        collectionPoint: chosen.record.collectionPoint,
        item: chosen.record.item,
        availableQuantity: chosen.record.availableQuantity,
        poolRemainingBeforeMatch: chosen.virtualAvail,
        recommendedQuantity,
        coversFullRemaining,
        ...(chosen.record.location ? { location: chosen.record.location } : {}),
        explanation,
      });
    }

    const recommendedTotal = totalRemaining - remainingToFill;
    recommendations.push({
      needId: need.id,
      shelterName: need.shelterName,
      item: need.item,
      urgency: need.urgency,
      remainingDemand: totalRemaining,
      recommendedTotal,
      unmatchedDemand: remainingToFill,
      fullyCovered: remainingToFill === 0,
      ...(need.location ? { location: need.location } : {}),
      matches,
    });
  }

  return {
    recommendations,
    advisoryNote:
      "Recommendations are advisory only and do not reserve stock. Claims are validated atomically by POST /claims.",
    generatedAt: new Date().toISOString(),
  };
}
