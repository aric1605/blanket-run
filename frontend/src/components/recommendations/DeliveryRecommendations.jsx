import { useState } from 'react'
import { getDeliveryRecommendations } from '../../services/api'
import './DeliveryRecommendations.css'

/**
 * Standalone volunteer delivery prioritisation component (Phase 14).
 * Advisory only; clearly distinguishes straight-line Haversine distance from road travel.
 */
function DeliveryRecommendations({ onSelectRecommendation }) {
  const [itemFilter, setItemFilter] = useState('')
  const [lat, setLat] = useState('')
  const [lng, setLng] = useState('')
  const [data, setData] = useState(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState('')

  async function handleFetch() {
    const hasLat = lat.trim() !== ''
    const hasLng = lng.trim() !== ''
    if (hasLat !== hasLng) {
      setError('Enter both latitude and longitude, or leave both blank.')
      return
    }

    setIsLoading(true)
    setError('')
    try {
      const response = await getDeliveryRecommendations({
        item: itemFilter,
        lat: hasLat ? lat.trim() : undefined,
        lng: hasLng ? lng.trim() : undefined,
      })
      setData(response)
    } catch (err) {
      setError(err.message || 'Failed to load delivery recommendations.')
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <section
      className="delivery-recs-panel"
      aria-label="Ranked delivery recommendations"
    >
      <div className="delivery-recs-header">
        <h3>Recommended Deliveries</h3>
        <button
          type="button"
          className="delivery-recs-btn"
          onClick={handleFetch}
          disabled={isLoading}
        >
          {isLoading ? 'Ranking...' : 'Load Recommendations'}
        </button>
      </div>

      <div className="delivery-recs-controls">
        <label className="delivery-recs-field" htmlFor="delivery-rec-item">
          Item Filter
          <select
            id="delivery-rec-item"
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

        <label className="delivery-recs-field" htmlFor="delivery-rec-lat">
          Your Latitude (optional)
          <input
            id="delivery-rec-lat"
            type="number"
            step="any"
            min="-90"
            max="90"
            value={lat}
            onChange={(e) => setLat(e.target.value)}
            placeholder="e.g., 26.9124"
          />
        </label>

        <label className="delivery-recs-field" htmlFor="delivery-rec-lng">
          Your Longitude (optional)
          <input
            id="delivery-rec-lng"
            type="number"
            step="any"
            min="-180"
            max="180"
            value={lng}
            onChange={(e) => setLng(e.target.value)}
            placeholder="e.g., 75.7873"
          />
        </label>
      </div>

      <p className="delivery-recs-note">
        Distances shown (when coordinates are available) are straight-line Haversine
        estimates — not road distance or travel time. Missing locations are never
        treated as 0 km.
      </p>

      {error && (
        <div className="delivery-recs-error" role="alert">
          {error}
        </div>
      )}

      {data && data.recommendations.length === 0 && (
        <p className="delivery-recs-note">
          No eligible delivery recommendations available right now.
        </p>
      )}

      {data &&
        data.recommendations.map((rec, index) => (
          <div className="delivery-recs-card" key={`${rec.needId}-${rec.stockId}`}>
            <div className="delivery-recs-top">
              <strong>
                #{index + 1} {rec.shelterName} — {rec.suggestedQuantity} {rec.item} from{' '}
                {rec.collectionPoint}
              </strong>
              <div className="delivery-recs-badges">
                <span
                  className={`delivery-recs-badge ${String(rec.urgency).toLowerCase()}`}
                >
                  {rec.urgency}
                </span>
                <span className="delivery-recs-badge score">
                  Score: {rec.priorityScore}/100
                </span>
              </div>
            </div>

            {rec.distanceKm !== null && (
              <p className="delivery-recs-note">
                Straight-line distance: <strong>{rec.distanceKm} km</strong> (not road
                distance)
              </p>
            )}

            <ul className="delivery-recs-reasons">
              {rec.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>

            {onSelectRecommendation && (
              <button
                type="button"
                className="delivery-recs-btn secondary"
                onClick={() =>
                  onSelectRecommendation({
                    needId: rec.needId,
                    stockId: rec.stockId,
                    quantity: rec.suggestedQuantity,
                  })
                }
              >
                Use Recommendation
              </button>
            )}
          </div>
        ))}
    </section>
  )
}

export default DeliveryRecommendations
