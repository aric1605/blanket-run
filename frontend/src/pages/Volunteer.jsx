import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ClaimCancelAction from '../components/claims/ClaimCancelAction'
import {
  createClaim,
  getClaims,
  getNeeds,
  getStock,
  updateClaim,
} from '../services/api'

const VOLUNTEER_STORAGE_KEY = 'blanketRun_volunteerName'
const POLL_INTERVAL_MS = 5000
const CLAIMS_DEBOUNCE_MS = 300
const ALLOWED_ITEMS = new Set(['BLANKETS', 'JACKETS', 'FOOD', 'MEDICINE'])

const urgencyOrder = { HIGH: 1, MEDIUM: 2, LOW: 3 }

const urgencyColors = {
  HIGH: { background: '#fee2e2', color: '#b91c1c' },
  MEDIUM: { background: '#fef3c7', color: '#92400e' },
  LOW: { background: '#dcfce7', color: '#166534' },
}

const statusColors = {
  CLAIMED: { background: '#dbeafe', color: '#1d4ed8' },
  PICKED_UP: { background: '#fef3c7', color: '#92400e' },
  DELIVERED: { background: '#dcfce7', color: '#166534' },
  CANCELLED: { background: '#f1f5f9', color: '#475569' },
}

const styles = {
  page: {
    maxWidth: '1100px',
    margin: '0 auto',
    padding: '28px 24px',
    color: '#1f2937',
  },
  card: {
    background: '#fff',
    border: '1px solid #e2e8f0',
    borderRadius: '12px',
    padding: '22px',
    marginBottom: '22px',
    boxShadow: '0 2px 8px rgba(15,23,42,0.04)',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: '16px',
  },
  input: {
    width: '100%',
    padding: '11px 12px',
    border: '1px solid #cbd5e1',
    borderRadius: '7px',
    fontSize: '14px',
    boxSizing: 'border-box',
    background: '#fff',
    color: '#1f2937',
  },
  button: {
    background: '#2155d6',
    color: '#fff',
    border: 'none',
    borderRadius: '7px',
    padding: '11px 18px',
    cursor: 'pointer',
    fontWeight: '600',
  },
  secondaryButton: {
    background: '#e8eefc',
    color: '#1d4ed8',
    border: 'none',
    borderRadius: '7px',
    padding: '9px 14px',
    cursor: 'pointer',
    fontWeight: '600',
  },
  badge: {
    display: 'inline-block',
    padding: '5px 10px',
    borderRadius: '20px',
    fontSize: '12px',
    fontWeight: '700',
  },
  muted: {
    color: '#64748b',
    fontSize: '14px',
  },
}

function readStoredVolunteerName() {
  try {
    return window.localStorage.getItem(VOLUNTEER_STORAGE_KEY) || 'Alex'
  } catch {
    return 'Alex'
  }
}

function getRemainingQuantity(need) {
  return need.remainingQuantity ?? need.quantity - need.allocatedQuantity
}

function Volunteer() {
  const [needs, setNeeds] = useState([])
  const [stock, setStock] = useState([])
  const [claims, setClaims] = useState([])

  const [volunteerName, setVolunteerName] = useState(readStoredVolunteerName)
  const [selectedNeedId, setSelectedNeedId] = useState('')
  const [selectedStockId, setSelectedStockId] = useState('')
  const [quantity, setQuantity] = useState('')

  const [isLoading, setIsLoading] = useState(true)
  const [isClaimsLoading, setIsClaimsLoading] = useState(false)
  const [isSubmittingClaim, setIsSubmittingClaim] = useState(false)
  const [updatingClaimId, setUpdatingClaimId] = useState(null)
  const [cancellingClaimId, setCancellingClaimId] = useState(null)

  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState('success')

  const isFetchingSharedRef = useRef(false)
  const claimsRequestIdRef = useRef(0)
  const volunteerNameRef = useRef(volunteerName)
  const isMountedRef = useRef(true)

  useEffect(() => {
    volunteerNameRef.current = volunteerName
  }, [volunteerName])

  function showMessage(text, type = 'success') {
    setMessage(text)
    setMessageType(type)
  }

  function handleVolunteerNameChange(value) {
    setVolunteerName(value)
    try {
      window.localStorage.setItem(VOLUNTEER_STORAGE_KEY, value)
    } catch {
      // Ignore storage errors (e.g., restricted browser mode)
    }
  }

  const loadClaimsFor = useCallback(
    async (name, { silent = false, suppressError = false } = {}) => {
      const trimmedName = (name || '').trim()
      const requestId = claimsRequestIdRef.current + 1
      claimsRequestIdRef.current = requestId

      if (!trimmedName) {
        if (isMountedRef.current) {
          setClaims([])
          setIsClaimsLoading(false)
        }
        return true
      }

      if (!silent) {
        setIsClaimsLoading(true)
      }

      try {
        const data = await getClaims(trimmedName)
        if (!isMountedRef.current || requestId !== claimsRequestIdRef.current) {
          return true
        }
        setClaims(Array.isArray(data?.claims) ? data.claims : [])
        return true
      } catch (err) {
        if (!isMountedRef.current || requestId !== claimsRequestIdRef.current) {
          return true
        }
        if (!suppressError) {
          showMessage(err.message || 'Failed to load your claims.', 'error')
        }
        return false
      } finally {
        if (isMountedRef.current && requestId === claimsRequestIdRef.current) {
          setIsClaimsLoading(false)
        }
      }
    },
    []
  )

  const loadSharedData = useCallback(
    async ({ silent = false, suppressError = false } = {}) => {
      if (isFetchingSharedRef.current) return true
      isFetchingSharedRef.current = true
      if (!silent) {
        setIsLoading(true)
      }

      try {
        const [needsData, stockData] = await Promise.all([getNeeds(), getStock()])
        if (!isMountedRef.current) return true
        setNeeds(Array.isArray(needsData?.needs) ? needsData.needs : [])
        setStock(Array.isArray(stockData?.stock) ? stockData.stock : [])
        return true
      } catch (err) {
        if (!isMountedRef.current) return true
        if (!suppressError) {
          showMessage(err.message || 'Failed to load needs and stock.', 'error')
        }
        return false
      } finally {
        isFetchingSharedRef.current = false
        if (isMountedRef.current) {
          setIsLoading(false)
        }
      }
    },
    []
  )

  const refreshAll = useCallback(
    async ({ silent = false, suppressError = false } = {}) => {
      const [sharedOk, claimsOk] = await Promise.all([
        loadSharedData({ silent, suppressError }),
        loadClaimsFor(volunteerNameRef.current, { silent, suppressError }),
      ])
      return sharedOk && claimsOk
    },
    [loadSharedData, loadClaimsFor]
  )

  // Initial load + 5s polling for shared needs & stock (and active volunteer claims).
  useEffect(() => {
    isMountedRef.current = true
    const initialTimerId = window.setTimeout(() => {
      loadSharedData({ silent: true })
    }, 0)

    const intervalId = window.setInterval(() => {
      if (!document.hidden) {
        loadSharedData({ silent: true })
        loadClaimsFor(volunteerNameRef.current, { silent: true })
      }
    }, POLL_INTERVAL_MS)

    function handleVisibilityChange() {
      if (!document.hidden) {
        loadSharedData({ silent: true })
        loadClaimsFor(volunteerNameRef.current, { silent: true })
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      isMountedRef.current = false
      window.clearTimeout(initialTimerId)
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [loadSharedData, loadClaimsFor])

  // Fetch filtered claims when volunteer name changes (debounced).
  useEffect(() => {
    const timerId = window.setTimeout(() => {
      loadClaimsFor(volunteerName)
    }, CLAIMS_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timerId)
    }
  }, [volunteerName, loadClaimsFor])

  const activeNeeds = useMemo(
    () =>
      needs
        .filter((need) => ALLOWED_ITEMS.has(need.item))
        .map((need) => ({
          ...need,
          remainingQuantity: getRemainingQuantity(need),
        }))
        .filter((need) => need.remainingQuantity > 0)
        .sort((a, b) => {
          const rankDiff = (urgencyOrder[a.urgency] ?? 99) - (urgencyOrder[b.urgency] ?? 99)
          if (rankDiff !== 0) return rankDiff
          return (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0)
        }),
    [needs]
  )

  const selectedNeed = activeNeeds.find((need) => need.id === selectedNeedId)

  const matchingStock = useMemo(
    () =>
      stock
        .filter(
          (item) =>
            selectedNeed &&
            ALLOWED_ITEMS.has(item.item) &&
            item.item === selectedNeed.item &&
            item.availableQuantity > 0
        )
        .sort((a, b) => b.availableQuantity - a.availableQuantity),
    [stock, selectedNeed]
  )

  const selectedStock = matchingStock.find((item) => item.id === selectedStockId)

  const suggestedQuantity =
    selectedNeed && selectedStock
      ? Math.min(selectedNeed.remainingQuantity, selectedStock.availableQuantity)
      : 0

  function handleNeedChange(id) {
    if (!id) {
      setSelectedNeedId('')
      setSelectedStockId('')
      setQuantity('')
      setMessage('')
      return
    }

    const need = activeNeeds.find((item) => item.id === id)
    if (!need) return

    setSelectedNeedId(id)

    const availableItems = stock
      .filter(
        (item) =>
          ALLOWED_ITEMS.has(item.item) &&
          item.item === need.item &&
          item.availableQuantity > 0
      )
      .sort((a, b) => b.availableQuantity - a.availableQuantity)

    const firstStock = availableItems[0]
    setSelectedStockId(firstStock ? firstStock.id : '')
    setQuantity(
      firstStock
        ? String(Math.min(need.remainingQuantity, firstStock.availableQuantity))
        : ''
    )
    setMessage('')
  }

  function handleStockChange(id) {
    const item = matchingStock.find((record) => record.id === id)
    setSelectedStockId(item ? id : '')

    if (selectedNeed && item) {
      setQuantity(
        String(Math.min(selectedNeed.remainingQuantity, item.availableQuantity))
      )
    } else {
      setQuantity('')
    }
  }

  async function handleClaim() {
    setMessage('')

    const trimmedName = volunteerName.trim()
    if (!trimmedName) {
      showMessage('Please enter your name.', 'error')
      return
    }

    if (!selectedNeed || !selectedStock) {
      showMessage('Please select a need and matching stock.', 'error')
      return
    }

    const claimQuantity = Number(quantity)
    if (!quantity || !Number.isInteger(claimQuantity) || claimQuantity <= 0) {
      showMessage('Enter a valid whole number quantity greater than zero.', 'error')
      return
    }

    if (
      claimQuantity > selectedNeed.remainingQuantity ||
      claimQuantity > selectedStock.availableQuantity
    ) {
      showMessage('Insufficient stock or remaining need quantity.', 'error')
      return
    }

    setIsSubmittingClaim(true)
    try {
      const createdClaim = await createClaim({
        needId: selectedNeed.id,
        stockId: selectedStock.id,
        volunteerName: trimmedName,
        quantity: claimQuantity,
      })

      showMessage(
        `Claim created (${createdClaim.id}): ${createdClaim.quantity} ${createdClaim.item} from ${createdClaim.collectionPoint} for ${createdClaim.shelterName}.`
      )

      setQuantity('')
      setSelectedNeedId('')
      setSelectedStockId('')
      await refreshAll({ silent: true })
    } catch (err) {
      if (err.status === 409) {
        showMessage(
          `${err.message} Needs and stock have been refreshed — please review and retry.`,
          'error'
        )
        await refreshAll({ silent: true })
      } else if (err.status === 404) {
        showMessage(
          `${err.message} Refreshing latest needs and stock.`,
          'error'
        )
        setSelectedNeedId('')
        setSelectedStockId('')
        setQuantity('')
        await refreshAll({ silent: true })
      } else {
        showMessage(err.message || 'Failed to submit claim.', 'error')
      }
    } finally {
      setIsSubmittingClaim(false)
    }
  }

  async function updateClaimStatus(claimId, newStatus) {
    if (updatingClaimId || cancellingClaimId === claimId) return

    const claim = claims.find((item) => item.id === claimId)
    if (!claim) return

    if (
      (claim.status === 'CLAIMED' && newStatus !== 'PICKED_UP') ||
      (claim.status === 'PICKED_UP' && newStatus !== 'DELIVERED')
    ) {
      showMessage('Invalid status transition.', 'error')
      return
    }

    setUpdatingClaimId(claimId)
    try {
      const updated = await updateClaim(claimId, { status: newStatus })
      showMessage(`Claim updated to ${updated.status.replace(/_/g, ' ')}.`)
      await refreshAll({ silent: true })
    } catch (err) {
      showMessage(
        err.status === 409
          ? `${err.message} Refreshing latest claim status.`
          : err.message || 'Failed to update claim status.',
        'error'
      )
      await refreshAll({ silent: true })
    } finally {
      setUpdatingClaimId(null)
    }
  }

  function handleCancellingChange(claimId, isPending) {
    setCancellingClaimId((current) =>
      isPending ? claimId : current === claimId ? null : current
    )
  }

  async function handleClaimCancelled(updatedClaim) {
    const refreshed = await refreshAll({ silent: true, suppressError: true })
    if (refreshed) {
      showMessage(
        `Claim cancelled (${updatedClaim.id}). ${updatedClaim.quantity} ${updatedClaim.item} released back to ${updatedClaim.collectionPoint}.`
      )
    } else {
      showMessage(
        `Claim cancelled (${updatedClaim.id}). ${updatedClaim.quantity} ${updatedClaim.item} released back to ${updatedClaim.collectionPoint}, but refreshing the latest data failed. Please click Refresh Data.`
      )
    }
  }

  async function handleClaimCancelError(err) {
    const refreshed = await refreshAll({ silent: true, suppressError: true })
    const baseMessage =
      err.status === 409
        ? refreshed
          ? `${err.message} Latest claim status has been refreshed.`
          : err.message
        : err.message || 'Failed to cancel claim.'
    showMessage(
      refreshed
        ? baseMessage
        : `${baseMessage} (Automatic refresh failed; please click Refresh Data.)`,
      'error'
    )
  }

  return (
    <div style={styles.page}>
      <header style={{ textAlign: 'center', marginBottom: '28px' }}>
        <h1>Volunteer Dashboard</h1>
        <p style={styles.muted}>
          Find available supplies and help fulfil shelter needs.
        </p>
      </header>

      {message && (
        <div
          role="alert"
          style={{
            padding: '13px 16px',
            marginBottom: '20px',
            borderRadius: '8px',
            background: messageType === 'error' ? '#fee2e2' : '#dcfce7',
            color: messageType === 'error' ? '#991b1b' : '#166534',
          }}
        >
          {message}
        </div>
      )}

      <section style={styles.card}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <h2>Your Details</h2>
            <label htmlFor="volunteer-name">Volunteer Name</label>
            <input
              id="volunteer-name"
              style={{ ...styles.input, maxWidth: '350px', marginTop: '8px', display: 'block' }}
              value={volunteerName}
              onChange={(event) => handleVolunteerNameChange(event.target.value)}
              placeholder="Enter your name"
            />
          </div>

          <button
            type="button"
            style={styles.secondaryButton}
            onClick={() => refreshAll()}
            disabled={isLoading}
          >
            {isLoading ? 'Refreshing...' : 'Refresh Data'}
          </button>
        </div>
      </section>

      <section style={styles.card}>
        <h2>Active Shelter Needs</h2>

        {isLoading ? (
          <p style={styles.muted}>Loading shelter needs...</p>
        ) : activeNeeds.length === 0 ? (
          <p style={styles.muted}>No active shelter needs remaining right now.</p>
        ) : (
          <div style={styles.grid}>
            {activeNeeds.map((need) => (
              <div
                key={need.id}
                style={{
                  border:
                    selectedNeedId === need.id
                      ? '2px solid #2155d6'
                      : '1px solid #e2e8f0',
                  borderRadius: '9px',
                  padding: '16px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <strong>{need.shelterName}</strong>
                  <span
                    style={{
                      ...styles.badge,
                      ...urgencyColors[need.urgency],
                    }}
                  >
                    {need.urgency}
                  </span>
                </div>

                <h3>{need.item}</h3>
                <p style={styles.muted}>Requested: {need.quantity}</p>
                <p style={styles.muted}>Allocated: {need.allocatedQuantity}</p>
                <p>
                  <strong>Remaining: {need.remainingQuantity}</strong>
                </p>

                <button
                  type="button"
                  style={styles.secondaryButton}
                  onClick={() => handleNeedChange(need.id)}
                >
                  {selectedNeedId === need.id ? 'Selected' : 'Select this need'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section style={styles.card}>
        <h2>Available Matching Supplies</h2>

        {!selectedNeed ? (
          <p style={styles.muted}>Select a shelter need to see matching stock.</p>
        ) : matchingStock.length === 0 ? (
          <p style={styles.muted}>No available stock matches this need.</p>
        ) : (
          <div style={styles.grid}>
            {matchingStock.map((item) => (
              <div
                key={item.id}
                style={{
                  border:
                    selectedStockId === item.id
                      ? '2px solid #2155d6'
                      : '1px solid #e2e8f0',
                  borderRadius: '9px',
                  padding: '16px',
                }}
              >
                <strong>{item.collectionPoint}</strong>
                <h3>{item.item}</h3>
                <p style={styles.muted}>Total: {item.quantity}</p>
                <p>
                  <strong>Available: {item.availableQuantity}</strong>
                </p>

                <button
                  type="button"
                  style={styles.secondaryButton}
                  onClick={() => handleStockChange(item.id)}
                >
                  {selectedStockId === item.id ? 'Selected' : 'Select this stock'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section style={styles.card}>
        <h2>Claim Supplies</h2>

        <div style={styles.grid}>
          <div>
            <label htmlFor="need-select">Shelter Need</label>
            <select
              id="need-select"
              style={{ ...styles.input, marginTop: '8px' }}
              value={selectedNeedId}
              onChange={(event) => handleNeedChange(event.target.value)}
            >
              <option value="">Select a need</option>
              {activeNeeds.map((need) => (
                <option key={need.id} value={need.id}>
                  {need.shelterName} - {need.item} ({need.remainingQuantity} remaining)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="stock-select">Collection Point</label>
            <select
              id="stock-select"
              style={{ ...styles.input, marginTop: '8px' }}
              value={selectedStockId}
              onChange={(event) => handleStockChange(event.target.value)}
              disabled={!selectedNeed || matchingStock.length === 0}
            >
              <option value="">Select stock</option>
              {matchingStock.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.collectionPoint} ({item.availableQuantity} available)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="claim-quantity">Claim Quantity</label>
            <input
              id="claim-quantity"
              type="number"
              min="1"
              max={suggestedQuantity || undefined}
              step="1"
              style={{ ...styles.input, marginTop: '8px' }}
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              disabled={!selectedStock || isSubmittingClaim}
            />
            <p style={styles.muted}>Suggested quantity: {suggestedQuantity}</p>
          </div>
        </div>

        <button
          type="button"
          style={{
            ...styles.button,
            marginTop: '18px',
            opacity: suggestedQuantity > 0 && !isSubmittingClaim ? 1 : 0.5,
          }}
          onClick={handleClaim}
          disabled={
            !selectedNeed ||
            !selectedStock ||
            suggestedQuantity <= 0 ||
            isSubmittingClaim
          }
        >
          {isSubmittingClaim ? 'Submitting Claim...' : 'Claim Supplies'}
        </button>
      </section>

      <section style={styles.card}>
        <h2>My Claims</h2>

        {!volunteerName.trim() ? (
          <p style={styles.muted}>Enter your volunteer name to view your claims.</p>
        ) : isClaimsLoading && claims.length === 0 ? (
          <p style={styles.muted}>Loading your claims...</p>
        ) : claims.length === 0 ? (
          <p style={styles.muted}>No claims found for &quot;{volunteerName.trim()}&quot;.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '650px' }}>
              <thead>
                <tr style={{ background: '#f1f5f9', textAlign: 'left' }}>
                  {['Shelter', 'Item', 'Collection Point', 'Quantity', 'Status', 'Action'].map(
                    (heading) => (
                      <th key={heading} style={{ padding: '12px' }}>
                        {heading}
                      </th>
                    )
                  )}
                </tr>
              </thead>
              <tbody>
                {claims.map((claim) => (
                  <tr key={claim.id}>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>
                      {claim.shelterName}
                    </td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>
                      {claim.item}
                    </td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>
                      {claim.collectionPoint}
                    </td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>
                      {claim.quantity}
                    </td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>
                      <span style={{ ...styles.badge, ...statusColors[claim.status] }}>
                        {claim.status.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>
                      {claim.status === 'CLAIMED' && (
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: '8px',
                            alignItems: 'flex-start',
                          }}
                        >
                          <button
                            type="button"
                            style={styles.secondaryButton}
                            onClick={() => updateClaimStatus(claim.id, 'PICKED_UP')}
                            disabled={
                              updatingClaimId === claim.id ||
                              cancellingClaimId === claim.id
                            }
                          >
                            {updatingClaimId === claim.id ? 'Updating...' : 'Mark Picked Up'}
                          </button>
                          <ClaimCancelAction
                            claim={claim}
                            disabled={updatingClaimId === claim.id}
                            onCancellingChange={handleCancellingChange}
                            onCancelled={handleClaimCancelled}
                            onError={handleClaimCancelError}
                          />
                        </div>
                      )}
                      {claim.status === 'PICKED_UP' && (
                        <button
                          type="button"
                          style={styles.secondaryButton}
                          onClick={() => updateClaimStatus(claim.id, 'DELIVERED')}
                          disabled={updatingClaimId === claim.id}
                        >
                          {updatingClaimId === claim.id ? 'Updating...' : 'Mark Delivered'}
                        </button>
                      )}
                      {claim.status === 'DELIVERED' && (
                        <span style={{ color: '#166534', fontWeight: 600 }}>
                          Completed
                        </span>
                      )}
                      {claim.status === 'CANCELLED' && (
                        <span style={{ color: '#475569', fontWeight: 600 }}>
                          Cancelled
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p style={{ ...styles.muted, textAlign: 'center' }}>
        Connected to live backend API (needs and stock refresh every 5 seconds).
      </p>
    </div>
  )
}

export default Volunteer
