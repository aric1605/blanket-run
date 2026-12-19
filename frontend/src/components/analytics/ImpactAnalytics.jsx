import { useCallback, useEffect, useState } from 'react'
import { getImpactAnalytics } from '../../services/api'
import './ImpactAnalytics.css'

function formatPercent(val) {
  return val === null || val === undefined ? 'N/A' : `${val}%`
}

function formatHours(val) {
  return val === null || val === undefined ? 'N/A' : `${val}h`
}

/**
 * Standalone Impact Analytics Dashboard (Phase 17).
 * Uses pure HTML/CSS bars (zero external charting dependencies).
 * Ready for mounting in App.jsx during Phase 18 integration.
 */
function ImpactAnalytics() {
  const [itemFilter, setItemFilter] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [data, setData] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')

  const loadAnalytics = useCallback(async (filters = {}) => {
    setIsLoading(true)
    setError('')
    try {
      const response = await getImpactAnalytics(filters)
      setData(response)
    } catch (err) {
      setError(err.message || 'Failed to load impact analytics.')
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadAnalytics({})
    }, 0)
    return () => window.clearTimeout(timer)
  }, [loadAnalytics])

  function handleApplyFilters(e) {
    e.preventDefault()
    loadAnalytics({ item: itemFilter, startDate, endDate })
  }

  function handleResetFilters() {
    setItemFilter('')
    setStartDate('')
    setEndDate('')
    loadAnalytics({})
  }

  const maxDeliveredByItem = Math.max(
    1,
    ...(data?.deliveredByItem || []).map((row) => row.deliveredUnits)
  )
  const maxTrendUnits = Math.max(
    1,
    ...(data?.deliveryTrends || []).map((row) => row.totalUnits)
  )

  return (
    <div className="analytics-page" aria-label="Impact analytics dashboard">
      <div className="analytics-panel">
        <div className="analytics-header">
          <div>
            <h2>Impact Analytics</h2>
            <p className="analytics-note">
              Scope: <strong>{data?.dataScope || 'Loading...'}</strong>. Tracks
              actual supply units delivered — no unverified people-helped estimates.
            </p>
          </div>

          <form className="analytics-filters" onSubmit={handleApplyFilters}>
            <label className="analytics-field" htmlFor="analytics-item">
              Item
              <select
                id="analytics-item"
                value={itemFilter}
                onChange={(e) => setItemFilter(e.target.value)}
              >
                <option value="">All items</option>
                <option value="BLANKETS">Blankets</option>
                <option value="JACKETS">Jackets</option>
                <option value="FOOD">Food</option>
                <option value="MEDICINE">Medicine</option>
              </select>
            </label>

            <label className="analytics-field" htmlFor="analytics-start">
              Start Date
              <input
                id="analytics-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </label>

            <label className="analytics-field" htmlFor="analytics-end">
              End Date
              <input
                id="analytics-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </label>

            <button type="submit" className="analytics-btn" disabled={isLoading}>
              Apply
            </button>
            <button
              type="button"
              className="analytics-btn secondary"
              onClick={handleResetFilters}
              disabled={isLoading}
            >
              Reset
            </button>
          </form>
        </div>
      </div>

      {error && (
        <div className="analytics-error" role="alert">
          {error}
        </div>
      )}

      {isLoading && (
        <div className="analytics-panel">
          <p className="analytics-note">Loading impact analytics...</p>
        </div>
      )}

      {!isLoading && data && (
        <>
          <div className="analytics-kpi-grid">
            <div className="analytics-kpi">
              <div className="analytics-kpi-label">Delivered Units ({data.metricScopes?.claims || 'SCOPED'})</div>
              <div className="analytics-kpi-value">{data.summary.totalDeliveredUnits}</div>
            </div>
            <div className="analytics-kpi">
              <div className="analytics-kpi-label">Fulfilled Needs (Current State)</div>
              <div className="analytics-kpi-value">{data.summary.fulfilledNeedsCount}</div>
            </div>
            <div className="analytics-kpi">
              <div className="analytics-kpi-label">Need Fulfillment Rate (Current)</div>
              <div className="analytics-kpi-value">
                {formatPercent(
                  data.summary.needFulfillmentRatePercent ??
                    data.summary.shelterFulfillmentRatePercent
                )}
              </div>
            </div>
            <div className="analytics-kpi">
              <div className="analytics-kpi-label">Currently Active Claims (in Range)</div>
              <div className="analytics-kpi-value">{data.summary.activeClaimsCount}</div>
            </div>
            <div className="analytics-kpi">
              <div className="analytics-kpi-label">Claim Cancellation Rate</div>
              <div className="analytics-kpi-value">
                {formatPercent(data.summary.claimCancellationRatePercent)}
              </div>
            </div>
            <div className="analytics-kpi">
              <div className="analytics-kpi-label">
                Stock Utilisation (Reserved + Delivered)
              </div>
              <div className="analytics-kpi-value">
                {formatPercent(data.summary.stockUtilisationPercent)}
              </div>
            </div>
          </div>

          <div className="analytics-two-col">
            <div className="analytics-panel">
              <h3>Delivered Units by Item</h3>
              {data.deliveredByItem.map((row) => (
                <div className="analytics-bar-row" key={row.item}>
                  <strong>{row.item}</strong>
                  <div className="analytics-bar-track">
                    <div
                      className="analytics-bar-fill green"
                      style={{
                        width: `${Math.round((row.deliveredUnits / maxDeliveredByItem) * 100)}%`,
                      }}
                    />
                  </div>
                  <span>{row.deliveredUnits}</span>
                </div>
              ))}
            </div>

            <div className="analytics-panel">
              <h3>Delivery Trends Over Time</h3>
              {data.deliveryTrends.length === 0 ? (
                <p className="analytics-note">No completed deliveries in this filter range.</p>
              ) : (
                data.deliveryTrends.map((row) => (
                  <div className="analytics-bar-row" key={row.date}>
                    <span>{row.date}</span>
                    <div className="analytics-bar-track">
                      <div
                        className="analytics-bar-fill"
                        style={{
                          width: `${Math.round((row.totalUnits / maxTrendUnits) * 100)}%`,
                        }}
                      />
                    </div>
                    <span>{row.totalUnits}</span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="analytics-two-col">
            <div className="analytics-panel">
              <h3>Fulfillment &amp; Demand Breakdown</h3>
              <p className="analytics-note">
                Scope: <strong>{data.metricScopes?.needs || data.dataScope}</strong> • Current state (not date-filtered)
              </p>
              <div className="analytics-list">
                <div className="analytics-mini-stat">
                  Fulfilled needs: <strong>{data.needsBreakdown.fulfilledNeedsCount}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Closed (unfulfilled):{' '}
                  <strong>{data.needsBreakdown.closedUnfulfilledNeedsCount}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Active needs: <strong>{data.needsBreakdown.activeNeedsCount}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Claimable demand:{' '}
                  <strong>{data.needsBreakdown.outstandingClaimableDemand}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Unfulfilled closed demand:{' '}
                  <strong>{data.needsBreakdown.unfulfilledClosedDemand}</strong>
                </div>
              </div>
            </div>

            <div className="analytics-panel">
              <h3>Claim Status Breakdown</h3>
              <p className="analytics-note">
                Scope: <strong>{data.metricScopes?.claims || data.dataScope}</strong> •{' '}
                {data.claimsBreakdown.activeClaimsNote}
              </p>
              <div className="analytics-list">
                <div className="analytics-mini-stat">
                  Claimed (reserved): <strong>{data.claimsBreakdown.claimedCount}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Picked up: <strong>{data.claimsBreakdown.pickedUpCount}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Delivered: <strong>{data.claimsBreakdown.completedClaimsCount}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Cancelled: <strong>{data.claimsBreakdown.cancelledClaimsCount}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Active reserved units:{' '}
                  <strong>{data.claimsBreakdown.activeReservedQuantity}</strong>
                </div>
              </div>
            </div>
          </div>

          <div className="analytics-two-col">
            <div className="analytics-panel">
              <h3>Inventory Utilisation (Reserved + Delivered)</h3>
              <p className="analytics-note">
                Scope: <strong>{data.metricScopes?.inventory || data.dataScope}</strong> • Current state (not date-filtered)
              </p>
              <div className="analytics-list">
                <div className="analytics-mini-stat">
                  Available inventory:{' '}
                  <strong>{data.inventoryBreakdown.availableInventory}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Active reserved:{' '}
                  <strong>{data.inventoryBreakdown.activeReservedQuantity}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Historically delivered:{' '}
                  <strong>{data.inventoryBreakdown.historicallyDeliveredQuantity}</strong>
                </div>
                <div className="analytics-mini-stat">
                  Total stock units:{' '}
                  <strong>{data.inventoryBreakdown.totalStockQuantity}</strong>
                </div>
              </div>
            </div>

            <div className="analytics-panel">
              <h3>Average Fulfillment Durations</h3>
              <div className="analytics-list">
                <div className="analytics-mini-stat">
                  Claim → Pickup:{' '}
                  <strong>{formatHours(data.durations.avgClaimToPickupHours)}</strong> (n=
                  {data.durations.claimToPickupSampleSize})
                </div>
                <div className="analytics-mini-stat">
                  Pickup → Delivery:{' '}
                  <strong>{formatHours(data.durations.avgPickupToDeliveryHours)}</strong> (n=
                  {data.durations.pickupToDeliverySampleSize})
                </div>
                <div className="analytics-mini-stat">
                  Total Delivery:{' '}
                  <strong>{formatHours(data.durations.avgTotalDeliveryHours)}</strong> (n=
                  {data.durations.totalDeliverySampleSize})
                </div>
              </div>
            </div>
          </div>

          <div className="analytics-panel">
            <h3>Accounting Notes</h3>
            <p className="analytics-note">{data.accountingNotes.reservedVsDelivered}</p>
            <p className="analytics-note">{data.accountingNotes.closedVsFulfilled}</p>
            <p className="analytics-note">{data.accountingNotes.dateFilterBehavior}</p>
            <p className="analytics-note">{data.accountingNotes.consistency}</p>
          </div>
        </>
      )}
    </div>
  )
}

export default ImpactAnalytics
