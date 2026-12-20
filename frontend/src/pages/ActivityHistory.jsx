import { useCallback, useEffect, useState } from 'react'
import { getActivity } from '../services/api'
import './ActivityHistory.css'

const EVENT_LABELS = {
  NEED_CREATED: 'Need created',
  NEED_UPDATED: 'Need updated',
  NEED_CLOSED: 'Need closed',
  STOCK_ADDED: 'Stock added',
  STOCK_UPDATED: 'Stock updated',
  CLAIM_CREATED: 'Claim created',
  CLAIM_CANCELLED: 'Claim cancelled',
  CLAIM_PICKED_UP: 'Supplies picked up',
  CLAIM_DELIVERED: 'Supplies delivered',
}

function formatDate(timestamp) {
  if (!timestamp) return 'Time unavailable'
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return 'Time unavailable'
  return date.toLocaleString()
}

function getEventDescription(event) {
  const metadata = event.metadata || {}
  const label = EVENT_LABELS[event.eventType] || 'Platform activity'
  const details = []

  if (metadata.quantity !== undefined) details.push(`Quantity: ${metadata.quantity}`)
  if (metadata.item) details.push(`Item: ${metadata.item}`)
  if (metadata.shelterName) details.push(`Shelter: ${metadata.shelterName}`)
  if (metadata.collectionPoint) details.push(`Collection point: ${metadata.collectionPoint}`)
  if (metadata.reportedActorName) details.push(`Volunteer: ${metadata.reportedActorName}`)

  return { label, details }
}

function ActivityHistory() {
  const [events, setEvents] = useState([])
  const [eventTypeFilter, setEventTypeFilter] = useState('')
  const [nextCursor, setNextCursor] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')

  const fetchActivities = useCallback(
    async ({ cursor = null, eventType = eventTypeFilter } = {}) => {
      try {
        setError('')
        const response = await getActivity({
          limit: 25,
          cursor,
          eventType,
        })
        const newEvents = Array.isArray(response?.events) ? response.events : []
        setEvents((previous) =>
          cursor ? [...previous, ...newEvents] : newEvents
        )
        setNextCursor(response?.nextCursor || null)
      } catch (err) {
        setError(err.message || 'Unable to load activity history.')
      }
    },
    [eventTypeFilter]
  )

  useEffect(() => {
    const timerId = window.setTimeout(() => {
      setLoading(true)
      fetchActivities({ cursor: null, eventType: eventTypeFilter }).finally(() =>
        setLoading(false)
      )
    }, 0)
    return () => window.clearTimeout(timerId)
  }, [eventTypeFilter, fetchActivities])

  async function handleLoadMore() {
    if (!nextCursor || loadingMore) return
    setLoadingMore(true)
    await fetchActivities({ cursor: nextCursor, eventType: eventTypeFilter })
    setLoadingMore(false)
  }

  return (
    <div className="activity-history">
      <div className="activity-heading">
        <div>
          <h1>Activity History</h1>
          <p>Track important activities (scoped to your role when signed in).</p>
        </div>

        <label htmlFor="activity-event-filter">
          Event Type{' '}
          <select
            id="activity-event-filter"
            value={eventTypeFilter}
            onChange={(e) => setEventTypeFilter(e.target.value)}
          >
            <option value="">All events</option>
            {Object.entries(EVENT_LABELS).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loading && (
        <div className="activity-message">Loading activity history...</div>
      )}

      {!loading && error && (
        <div className="activity-error" role="alert">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => {
              setLoading(true)
              fetchActivities({ cursor: null, eventType: eventTypeFilter }).finally(() =>
                setLoading(false)
              )
            }}
          >
            Try again
          </button>
        </div>
      )}

      {!loading && !error && events.length === 0 && (
        <div className="activity-empty">
          <h3>No activity yet</h3>
          <p>Platform activities matching your scope and filter will appear here.</p>
        </div>
      )}

      {!loading && !error && events.length > 0 && (
        <>
          <div className="activity-list">
            {events.map((event) => {
              const { label, details } = getEventDescription(event)

              return (
                <div className="activity-card" key={event.id}>
                  <div className="activity-marker" />

                  <div className="activity-card-content">
                    <div className="activity-card-header">
                      <h3>{label}</h3>
                      <span>{formatDate(event.createdAt)}</span>
                    </div>

                    {details.length > 0 && (
                      <div className="activity-details">
                        {details.map((detail, index) => (
                          <p key={index}>{detail}</p>
                        ))}
                      </div>
                    )}

                    <p className="activity-entity">
                      {event.entityType} · {event.entityId}
                    </p>
                  </div>
                </div>
              )
            })}
          </div>

          {nextCursor && (
            <div className="activity-load-more">
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={loadingMore}
              >
                {loadingMore ? 'Loading...' : 'Load More'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export default ActivityHistory
