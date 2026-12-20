import { useState } from 'react'
import { getMatchRecommendations } from '../../services/api'
import './MatchRecommendations.css'

/**
 * Standalone advisory match recommendations component (Phase 13).
 * Does not reserve stock; optional onSelectMatch lets parent pre-fill the claim form.
 */
function MatchRecommendations({ needId, item, onSelectMatch }) {
  const [data, setData] = useState(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState('')

  async function handleLoadRecommendations() {
    setIsLoading(true)
    setError('')
    try {
      const response = await getMatchRecommendations({ needId, item })
      setData(response)
    } catch (err) {
      setError(err.message || 'Failed to load match recommendations.')
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <section className="match-recs-panel" aria-label="Intelligent match recommendations">
      <div className="match-recs-header">
        <h3>Recommended Stock Matches</h3>
        <button
          type="button"
          className="match-recs-btn"
          onClick={handleLoadRecommendations}
          disabled={isLoading}
        >
          {isLoading ? 'Loading...' : data ? 'Refresh Matches' : 'Find Best Matches'}
        </button>
      </div>

      <p className="match-recs-note">
        Recommendations are advisory only and do not reserve supplies. Existing claim
        transactions remain authoritative.
      </p>

      {error && (
        <div className="match-recs-error" role="alert">
          {error}
        </div>
      )}

      {data && data.recommendations.length === 0 && (
        <p className="match-recs-note">No eligible open needs found for matching.</p>
      )}

      {data &&
        data.recommendations.map((rec) => (
          <div className="match-recs-card" key={rec.needId}>
            <div className="match-recs-card-head">
              <strong>
                {rec.shelterName} — {rec.item} ({rec.urgency})
              </strong>
              <span>{rec.remainingDemand} remaining</span>
            </div>

            {rec.matches.length === 0 ? (
              <p className="match-recs-unmatched">
                No compatible available stock right now ({rec.unmatchedDemand} unmatched).
              </p>
            ) : (
              <ul className="match-recs-list">
                {rec.matches.map((match) => (
                  <li className="match-recs-item" key={match.stockId}>
                    <div>
                      <strong>
                        {match.collectionPoint} — suggest {match.recommendedQuantity}{' '}
                        {match.item}
                      </strong>
                      <p className="match-recs-reason">{match.explanation}</p>
                    </div>
                    {onSelectMatch && (
                      <button
                        type="button"
                        className="match-recs-btn"
                        onClick={() =>
                          onSelectMatch({
                            needId: rec.needId,
                            stockId: match.stockId,
                            quantity: match.recommendedQuantity,
                          })
                        }
                      >
                        Use Match
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {rec.unmatchedDemand > 0 && rec.matches.length > 0 && (
              <p className="match-recs-unmatched">
                Remaining unmatched demand after plan: {rec.unmatchedDemand} {rec.item}.
              </p>
            )}
          </div>
        ))}
    </section>
  )
}

export default MatchRecommendations
