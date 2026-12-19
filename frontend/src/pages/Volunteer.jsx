
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createClaim,
  getClaims,
  getNeeds,
  getShortageInsights,
  getStock,
  updateClaim,
} from '../services/api'
import NeedSearchFilter from '../components/NeedSearchFilter'
import StatCard from '../components/StatCard'

const VOLUNTEER_STORAGE_KEY = 'blanketRun_volunteerName'
const POLL_INTERVAL_MS = 5000
const LOW_STOCK_THRESHOLD = 10
const CLAIMS_DEBOUNCE_MS = 300
const ALLOWED_ITEMS = new Set(['BLANKETS', 'JACKETS', 'FOOD', 'MEDICINE'])
const ITEM_CATEGORIES = ['BLANKETS', 'JACKETS', 'FOOD', 'MEDICINE']

const urgencyOrder = { HIGH: 1, MEDIUM: 2, LOW: 3 }

const statusColors = {
  CLAIMED: { background: '#dbeafe', color: '#1d4ed8' },
  PICKED_UP: { background: '#fef3c7', color: '#592708' },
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
  return need.remainingQuantity ?? (
    Number(need.quantity || 0) - Number(need.allocatedQuantity || 0)
  )
}

function formatClaimTimestamp(value) {
  if (!value) return 'Not recorded'

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Not recorded'

  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function ClaimTimeline({ claim }) {
  const steps = [
    {
      label: 'Claimed',
      timestamp: claim.createdAt,
      complete: ['CLAIMED', 'PICKED_UP', 'DELIVERED'].includes(claim.status),
    },
    {
      label: 'Picked Up',
      timestamp: claim.pickedUpAt,
      complete: ['PICKED_UP', 'DELIVERED'].includes(claim.status),
    },
    {
      label: 'Delivered',
      timestamp: claim.deliveredAt,
      complete: claim.status === 'DELIVERED',
    },
  ]

  const isCancelled = claim.status === 'CANCELLED'

  return (
    <div
      style={{
        border: '1px solid #e2e8f0',
        borderRadius: '10px',
        padding: '16px',
        background: '#fff',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '12px',
          flexWrap: 'wrap',
          marginBottom: '14px',
        }}
      >
        <div>
          <strong>{claim.shelterName || 'Shelter not specified'}</strong>
          <p style={{ ...styles.muted, margin: '5px 0 0' }}>
            {claim.item || 'Item not specified'} · Quantity: {claim.quantity ?? '—'}
          </p>
          <p style={{ ...styles.muted, margin: '4px 0 0' }}>
            Collection point: {claim.collectionPoint || 'Not specified'}
          </p>
          <p style={{ ...styles.muted, margin: '4px 0 0', fontSize: '12px' }}>
            Claim ID: {claim.id}
          </p>
        </div>
        <span
          style={{
            ...styles.badge,
            ...(statusColors[claim.status] || statusColors.CANCELLED),
          }}
        >
          {(claim.status || 'UNKNOWN').replace(/_/g, ' ')}
        </span>
      </div>

      {isCancelled ? (
        <div
          style={{
            padding: '12px',
            borderRadius: '8px',
            background: '#f1f5f9',
            color: '#475569',
            fontSize: '14px',
          }}
        >
          This claim was cancelled. It is not counted as delivered.
          <div style={{ marginTop: '6px' }}>
            Cancelled: {formatClaimTimestamp(claim.cancelledAt)}
          </div>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '10px',
          }}
        >
          {steps.map((step, index) => (
            <div
              key={step.label}
              style={{
                borderTop: `4px solid ${step.complete ? '#16a34a' : '#cbd5e1'}`,
                paddingTop: '10px',
                minWidth: 0,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '7px',
                  fontWeight: 700,
                  color: step.complete ? '#166534' : '#64748b',
                  fontSize: '13px',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: '21px',
                    height: '21px',
                    flexShrink: 0,
                    borderRadius: '50%',
                    background: step.complete ? '#dcfce7' : '#f1f5f9',
                    color: step.complete ? '#166534' : '#64748b',
                  }}
                >
                  {step.complete ? '✓' : index + 1}
                </span>
                {step.label}
              </div>
              <p
                style={{
                  ...styles.muted,
                  fontSize: '12px',
                  margin: '7px 0 0 28px',
                }}
              >
                {formatClaimTimestamp(step.timestamp)}
              </p>
              {!step.complete && (
                <p
                  style={{
                    ...styles.muted,
                    fontSize: '11px',
                    margin: '4px 0 0 28px',
                  }}
                >
                  Pending
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Volunteer() {
  const [needs, setNeeds] = useState([])
  const [stock, setStock] = useState([])
  const [shortageInsights, setShortageInsights] = useState(null)
  const [shortageInsightsError, setShortageInsightsError] = useState('')
  const [claims, setClaims] = useState([])
  const [allClaims, setAllClaims] = useState([])

  const [volunteerName, setVolunteerName] = useState(readStoredVolunteerName)
  const [selectedNeedId, setSelectedNeedId] = useState('')
  const [selectedStockId, setSelectedStockId] = useState('')
  const [quantity, setQuantity] = useState('')

  const [isLoading, setIsLoading] = useState(true)
  const [isClaimsLoading, setIsClaimsLoading] = useState(false)
  const [isAllClaimsLoading, setIsAllClaimsLoading] = useState(true)
  const [isSubmittingClaim, setIsSubmittingClaim] = useState(false)
  const [updatingClaimId, setUpdatingClaimId] = useState(null)

  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState('success')
  const [sharedDataError, setSharedDataError] = useState('')
  const [claimsDataError, setClaimsDataError] = useState('')

  const isFetchingSharedRef = useRef(false)
  const claimsRequestIdRef = useRef(0)
  const allClaimsRequestIdRef = useRef(0)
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
      // Ignore storage errors
    }
  }

  // Fetch claims belonging to the current volunteer.
  const loadClaimsFor = useCallback(async (name, { silent = false } = {}) => {
    const trimmedName = (name || '').trim()
    const requestId = claimsRequestIdRef.current + 1
    claimsRequestIdRef.current = requestId

    if (!trimmedName) {
      if (isMountedRef.current) {
        setClaims([])
        setIsClaimsLoading(false)
      }
      return
    }

    if (!silent) {
      setIsClaimsLoading(true)
    }

    try {
      const data = await getClaims(trimmedName)

      if (!isMountedRef.current || requestId !== claimsRequestIdRef.current) {
        return
      }

      setClaims(Array.isArray(data?.claims) ? data.claims : [])
    } catch (err) {
      if (!isMountedRef.current || requestId !== claimsRequestIdRef.current) {
        return
      }

      showMessage(err.message || 'Failed to load your claims.', 'error')
    } finally {
      if (isMountedRef.current && requestId === claimsRequestIdRef.current) {
        setIsClaimsLoading(false)
      }
    }
  }, [])

  // Fetch all claims without the volunteerName query parameter.
  const loadAllClaims = useCallback(async ({ silent = false } = {}) => {
    const requestId = allClaimsRequestIdRef.current + 1
    allClaimsRequestIdRef.current = requestId

    if (!silent) {
      setIsAllClaimsLoading(true)
    }

    try {
      const data = await getClaims()

      if (!isMountedRef.current || requestId !== allClaimsRequestIdRef.current) {
        return
      }

      setAllClaims(Array.isArray(data?.claims) ? data.claims : [])
      setClaimsDataError('')
    } catch (err) {
      if (!isMountedRef.current || requestId !== allClaimsRequestIdRef.current) {
        return
      }

      setClaimsDataError(
        err.message || 'Failed to load platform claims.'
      )
    } finally {
      if (isMountedRef.current && requestId === allClaimsRequestIdRef.current) {
        setIsAllClaimsLoading(false)
      }
    }
  }, [])

  // Fetch needs and stock.
  const loadSharedData = useCallback(async ({ silent = false } = {}) => {
    if (isFetchingSharedRef.current) return

    isFetchingSharedRef.current = true

    if (!silent) {
      setIsLoading(true)
    }

    try {
      const [needsData, stockData] = await Promise.all([
        getNeeds(),
        getStock(),
      ])

      if (!isMountedRef.current) return

      setNeeds(Array.isArray(needsData?.needs) ? needsData.needs : [])
      setStock(Array.isArray(stockData?.stock) ? stockData.stock : [])
      setSharedDataError('')

      // Use the backend's status calculation; do not recreate it in the UI.
      try {
        const insightsData = await getShortageInsights(LOW_STOCK_THRESHOLD)
        if (!isMountedRef.current) return
        setShortageInsights(insightsData || null)
        setShortageInsightsError('')
      } catch (insightsErr) {
        if (!isMountedRef.current) return
        setShortageInsights(null)
        setShortageInsightsError(
          insightsErr.message || 'Unable to load low-stock indicators.'
        )
      }
    } catch (err) {
      if (!isMountedRef.current) return

      const errorMessage =
        err.message || 'Failed to load needs and stock.'

      setSharedDataError(errorMessage)
      showMessage(errorMessage, 'error')
    } finally {
      isFetchingSharedRef.current = false

      if (isMountedRef.current) {
        setIsLoading(false)
      }
    }
  }, [])

  const refreshAll = useCallback(
    async ({ silent = false } = {}) => {
      await Promise.all([
        loadSharedData({ silent }),
        loadClaimsFor(volunteerNameRef.current, { silent }),
        loadAllClaims({ silent }),
      ])
    },
    [loadSharedData, loadClaimsFor, loadAllClaims]
  )

  // Initial load and automatic polling.
  useEffect(() => {
    isMountedRef.current = true

    loadSharedData()
    loadClaimsFor(volunteerNameRef.current)
    loadAllClaims()

    const intervalId = window.setInterval(() => {
      if (!document.hidden) {
        loadSharedData({ silent: true })
        loadClaimsFor(volunteerNameRef.current, { silent: true })
        loadAllClaims({ silent: true })
      }
    }, POLL_INTERVAL_MS)

    function handleVisibilityChange() {
      if (!document.hidden) {
        loadSharedData({ silent: true })
        loadClaimsFor(volunteerNameRef.current, { silent: true })
        loadAllClaims({ silent: true })
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      isMountedRef.current = false
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [loadSharedData, loadClaimsFor, loadAllClaims])

  // Reload personal claims when volunteer name changes.
  useEffect(() => {
    const timerId = window.setTimeout(() => {
      loadClaimsFor(volunteerName)
    }, CLAIMS_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timerId)
    }
  }, [volunteerName, loadClaimsFor])

  // Prepare needs for display.
  const displayNeeds = useMemo(
    () =>
      needs
        .filter((need) => ALLOWED_ITEMS.has(need.item))
        .map((need) => ({
          ...need,
          remainingQuantity: getRemainingQuantity(need),
        }))
        .sort((a, b) => {
          const rankDiff =
            (urgencyOrder[a.urgency] ?? 99) -
            (urgencyOrder[b.urgency] ?? 99)

          if (rankDiff !== 0) return rankDiff

          return (
            (Date.parse(b.createdAt || '') || 0) -
            (Date.parse(a.createdAt || '') || 0)
          )
        }),
    [needs]
  )

  const activeNeeds = useMemo(
    () =>
      displayNeeds.filter(
        (need) =>
          need.status !== 'CLOSED' &&
          need.remainingQuantity > 0
      ),
    [displayNeeds]
  )

  // Dashboard statistics.
  const statistics = useMemo(() => {
    const availableStockByItem = ITEM_CATEGORIES.map((item) => ({
      item,
      quantity: stock
        .filter((record) => record.item === item)
        .reduce(
          (total, record) =>
            total + (Number(record.availableQuantity) || 0),
          0
        ),
    }))

    // Closed needs are excluded from the need-status breakdown.
    const nonClosedNeeds = displayNeeds.filter(
      (need) => need.status !== 'CLOSED'
    )

    const openNeeds = nonClosedNeeds.filter(
      (need) =>
        need.status === 'OPEN' &&
        Number(need.allocatedQuantity || 0) === 0 &&
        Number(need.deliveredQuantity || 0) === 0
    )

    const partiallyReservedNeeds = nonClosedNeeds.filter((need) => {
      const allocated = Number(need.allocatedQuantity || 0)
      const requested = Number(need.quantity || 0)

      return (
        need.status !== 'FULFILLED' &&
        allocated > 0 &&
        allocated < requested
      )
    })

    const fullyReservedNeeds = nonClosedNeeds.filter((need) => {
      const allocated = Number(need.allocatedQuantity || 0)
      const requested = Number(need.quantity || 0)
      const delivered = Number(need.deliveredQuantity || 0)

      return (
        need.status !== 'FULFILLED' &&
        requested > 0 &&
        allocated >= requested &&
        delivered < requested
      )
    })

    const fulfilledNeeds = displayNeeds.filter(
      (need) =>
        need.status === 'FULFILLED' &&
        Number(need.deliveredQuantity || 0) >= Number(need.quantity || 0)
    )

    // Reserved = CLAIMED + PICKED_UP.
    const reservedSuppliesByItem = ITEM_CATEGORIES.map((item) => ({
      item,
      quantity: allClaims
        .filter(
          (claim) =>
            claim.item === item &&
            ['CLAIMED', 'PICKED_UP'].includes(claim.status)
        )
        .reduce(
          (total, claim) =>
            total + (Number(claim.quantity) || 0),
          0
        ),
    }))

    // Delivered = DELIVERED only.
    const deliveredSuppliesByItem = ITEM_CATEGORIES.map((item) => ({
      item,
      quantity: allClaims
        .filter(
          (claim) =>
            claim.item === item &&
            claim.status === 'DELIVERED'
        )
        .reduce(
          (total, claim) =>
            total + (Number(claim.quantity) || 0),
          0
        ),
    }))

    return {
      totalNeeds: displayNeeds.length,
      availableStockByItem,
      openNeeds: openNeeds.length,
      partiallyReservedNeeds: partiallyReservedNeeds.length,
      fullyReservedNeeds: fullyReservedNeeds.length,
      fulfilledNeeds: fulfilledNeeds.length,
      activeClaims: allClaims.filter(
        (claim) => ['CLAIMED', 'PICKED_UP'].includes(claim.status)
      ).length,
      reservedSuppliesByItem,
      deliveredSuppliesByItem,
    }
  }, [displayNeeds, stock, allClaims])

  const selectedNeed = activeNeeds.find(
    (need) => need.id === selectedNeedId
  )

  const matchingStock = useMemo(
    () =>
      stock
        .filter(
          (item) =>
            selectedNeed &&
            ALLOWED_ITEMS.has(item.item) &&
            item.item === selectedNeed.item &&
            Number(item.availableQuantity) > 0
        )
        .sort(
          (a, b) =>
            Number(b.availableQuantity) - Number(a.availableQuantity)
        ),
    [stock, selectedNeed]
  )

  const selectedStock = matchingStock.find(
    (item) => item.id === selectedStockId
  )

  const stockAlertsById = useMemo(() => {
    const alerts = Array.isArray(shortageInsights?.stockAlerts)
      ? shortageInsights.stockAlerts
      : []
    return new Map(alerts.map((alert) => [alert.stockId, alert]))
  }, [shortageInsights])

  const suggestedQuantity =
    selectedNeed && selectedStock
      ? Math.min(
          selectedNeed.remainingQuantity,
          Number(selectedStock.availableQuantity)
        )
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
          Number(item.availableQuantity) > 0
      )
      .sort(
        (a, b) =>
          Number(b.availableQuantity) - Number(a.availableQuantity)
      )

    const firstStock = availableItems[0]

    setSelectedStockId(firstStock ? firstStock.id : '')

    setQuantity(
      firstStock
        ? String(
            Math.min(
              need.remainingQuantity,
              Number(firstStock.availableQuantity)
            )
          )
        : ''
    )

    setMessage('')
  }

  function handleStockChange(id) {
    const item = matchingStock.find((record) => record.id === id)
    setSelectedStockId(item ? id : '')

    if (selectedNeed && item) {
      setQuantity(
        String(
          Math.min(
            selectedNeed.remainingQuantity,
            Number(item.availableQuantity)
          )
        )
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
      showMessage(
        'Enter a valid whole number quantity greater than zero.',
        'error'
      )
      return
    }

    if (
      claimQuantity > selectedNeed.remainingQuantity ||
      claimQuantity > Number(selectedStock.availableQuantity)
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
    if (updatingClaimId) return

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

      showMessage(
        `Claim updated to ${updated.status.replace(/_/g, ' ')}.`
      )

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
              style={{
                ...styles.input,
                maxWidth: '350px',
                marginTop: '8px',
                display: 'block',
              }}
              value={volunteerName}
              onChange={(event) =>
                handleVolunteerNameChange(event.target.value)
              }
              placeholder="Enter your name"
            />
          </div>

          <button
            type="button"
            style={styles.secondaryButton}
            onClick={() => refreshAll()}
            disabled={isLoading || isAllClaimsLoading}
          >
            {isLoading || isAllClaimsLoading ? 'Refreshing...' : 'Refresh Data'}
          </button>
        </div>
      </section>

      {/* Dashboard Summary */}
      <section style={styles.card}>
        <h2>Dashboard Summary</h2>

        <div style={styles.grid}>
          <StatCard
            title="Total Shelter Needs"
            value={statistics.totalNeeds}
            description="All listed needs in supported categories"
            loading={isLoading}
            error={Boolean(sharedDataError)}
          />

          {statistics.availableStockByItem.map(({ item, quantity }) => (
            <StatCard
              key={item}
              title={`${item} Available`}
              value={quantity}
              description="Available units across collection points"
              loading={isLoading}
              error={Boolean(sharedDataError)}
            />
          ))}

          <StatCard
            title="Open Needs"
            value={statistics.openNeeds}
            description="Needs with no quantity allocated"
            loading={isLoading}
            error={Boolean(sharedDataError)}
          />

          <StatCard
            title="Partially Reserved"
            value={statistics.partiallyReservedNeeds}
            description="Some quantity allocated, not all"
            loading={isLoading}
            error={Boolean(sharedDataError)}
          />

          <StatCard
            title="Fully Reserved"
            value={statistics.fullyReservedNeeds}
            description="Fully allocated, not yet fulfilled"
            loading={isLoading}
            error={Boolean(sharedDataError)}
          />

          <StatCard
            title="Fulfilled Needs"
            value={statistics.fulfilledNeeds}
            description="Entire requested quantity delivered"
            loading={isLoading}
            error={Boolean(sharedDataError)}
          />

          <StatCard
            title="Active Claims"
            value={statistics.activeClaims}
            description="Claims currently claimed or picked up"
            loading={isAllClaimsLoading}
            error={Boolean(claimsDataError)}
          />

          {statistics.reservedSuppliesByItem.map(({ item, quantity }) => (
            <StatCard
              key={`reserved-${item}`}
              title={`${item} Reserved`}
              value={quantity}
              description="Claimed or picked-up supplies"
              loading={isAllClaimsLoading}
              error={Boolean(claimsDataError)}
            />
          ))}

          {statistics.deliveredSuppliesByItem.map(({ item, quantity }) => (
            <StatCard
              key={`delivered-${item}`}
              title={`${item} Delivered`}
              value={quantity}
              description="Successfully delivered supplies"
              loading={isAllClaimsLoading}
              error={Boolean(claimsDataError)}
            />
          ))}
        </div>

        {(sharedDataError || claimsDataError) && (
          <p
            role="alert"
            style={{
              ...styles.muted,
              color: '#b91c1c',
              marginTop: '14px',
            }}
          >
            {sharedDataError && `Needs/stock: ${sharedDataError}`}
            {sharedDataError && claimsDataError && ' | '}
            {claimsDataError && `Claims: ${claimsDataError}`}
          </p>
        )}

        {!isLoading &&
          !sharedDataError &&
          displayNeeds.length === 0 &&
          stock.length === 0 && (
            <p style={{ ...styles.muted, marginTop: '14px' }}>
              No shelter needs or stock data are available yet.
            </p>
          )}
      </section>

      <section style={styles.card}>
        <h2>Active Shelter Needs</h2>

        {isLoading ? (
          <p style={styles.muted}>Loading shelter needs...</p>
        ) : (
          <NeedSearchFilter
            needs={displayNeeds}
            onSelectNeed={handleNeedChange}
            selectedNeedId={selectedNeedId}
          />
        )}
      </section>

      <section style={styles.card}>
        <h2>Available Matching Supplies</h2>
        <p style={styles.muted}>
          Low-stock threshold: {LOW_STOCK_THRESHOLD} available units. Status is supplied by the backend.
        </p>

        {!selectedNeed ? (
          <p style={styles.muted}>
            Select a shelter need to see matching stock.
          </p>
        ) : matchingStock.length === 0 ? (
          <p style={styles.muted}>
            No available stock matches this need.
          </p>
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
                <p style={styles.muted}>Total recorded: {item.quantity}</p>
                <p style={{ margin: '8px 0' }}>
                  <strong>Available to claim: {item.availableQuantity}</strong>
                </p>
                <p style={{ ...styles.muted, fontSize: '12px', marginTop: 0 }}>
                  Reserved stock is excluded from the available quantity and cannot be claimed again.
                </p>
                {(() => {
                  const alert = stockAlertsById.get(item.id)
                  const status = alert?.status
                  const statusStyle = status === 'OUT_OF_STOCK'
                    ? { background: '#fee2e2', color: '#991b1b' }
                    : status === 'LOW_STOCK'
                      ? { background: '#fef3c7', color: '#92400e' }
                      : status === 'SUFFICIENT'
                        ? { background: '#dcfce7', color: '#166534' }
                        : { background: '#f1f5f9', color: '#475569' }
                  const label = status === 'OUT_OF_STOCK'
                    ? 'Out of stock'
                    : status === 'LOW_STOCK'
                      ? 'Low stock'
                      : status === 'SUFFICIENT'
                        ? 'Sufficient stock'
                        : 'Stock status unavailable'

                  return (
                    <span style={{ ...styles.badge, ...statusStyle, marginBottom: '12px' }}>
                      {label}
                    </span>
                  )
                })()}

                <button
                  type="button"
                  style={styles.secondaryButton}
                  onClick={() => handleStockChange(item.id)}
                >
                  {selectedStockId === item.id
                    ? 'Selected'
                    : 'Select this stock'}
                </button>
              </div>
            ))}
          </div>
        )}
        {shortageInsightsError && (
          <p role="status" style={{ ...styles.muted, color: '#92400e', marginTop: '12px' }}>
            Low-stock status is temporarily unavailable: {shortageInsightsError}
          </p>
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
              onChange={(event) =>
                handleNeedChange(event.target.value)
              }
            >
              <option value="">Select a need</option>

              {activeNeeds.map((need) => (
                <option key={need.id} value={need.id}>
                  {need.shelterName} - {need.item} (
                  {need.remainingQuantity} remaining)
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
              onChange={(event) =>
                handleStockChange(event.target.value)
              }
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
            <p style={styles.muted}>
              Suggested quantity: {suggestedQuantity}
            </p>
          </div>
        </div>

        <button
          type="button"
          style={{
            ...styles.button,
            marginTop: '18px',
            opacity:
              suggestedQuantity > 0 && !isSubmittingClaim ? 1 : 0.5,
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
          <p style={styles.muted}>
            Enter your volunteer name to view your claims.
          </p>
        ) : isClaimsLoading && claims.length === 0 ? (
          <p style={styles.muted}>Loading your claims...</p>
        ) : claims.length === 0 ? (
          <p style={styles.muted}>
            No claims found for &quot;{volunteerName.trim()}&quot;.
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                minWidth: '650px',
              }}
            >
              <thead>
                <tr style={{ background: '#f1f5f9', textAlign: 'left' }}>
                  {[
                    'Shelter',
                    'Item',
                    'Collection Point',
                    'Quantity',
                    'Status',
                    'Action',
                  ].map((heading) => (
                    <th key={heading} style={{ padding: '12px' }}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody>
                {claims.map((claim) => (
                  <tr key={claim.id}>
                    <td
                      style={{
                        padding: '12px',
                        borderTop: '1px solid #e2e8f0',
                      }}
                    >
                      {claim.shelterName}
                    </td>

                    <td
                      style={{
                        padding: '12px',
                        borderTop: '1px solid #e2e8f0',
                      }}
                    >
                      {claim.item}
                    </td>

                    <td
                      style={{
                        padding: '12px',
                        borderTop: '1px solid #e2e8f0',
                      }}
                    >
                      {claim.collectionPoint}
                    </td>

                    <td
                      style={{
                        padding: '12px',
                        borderTop: '1px solid #e2e8f0',
                      }}
                    >
                      {claim.quantity}
                    </td>

                    <td
                      style={{
                        padding: '12px',
                        borderTop: '1px solid #e2e8f0',
                      }}
                    >
                      <span
                        style={{
                          ...styles.badge,
                          ...statusColors[claim.status],
                        }}
                      >
                        {claim.status.replace(/_/g, ' ')}
                      </span>
                    </td>

                    <td
                      style={{
                        padding: '12px',
                        borderTop: '1px solid #e2e8f0',
                      }}
                    >
                      {claim.status === 'CLAIMED' && (
                        <button
                          type="button"
                          style={styles.secondaryButton}
                          onClick={() =>
                            updateClaimStatus(claim.id, 'PICKED_UP')
                          }
                          disabled={updatingClaimId === claim.id}
                        >
                          {updatingClaimId === claim.id
                            ? 'Updating...'
                            : 'Mark Picked Up'}
                        </button>
                      )}

                      {claim.status === 'PICKED_UP' && (
                        <button
                          type="button"
                          style={styles.secondaryButton}
                          onClick={() =>
                            updateClaimStatus(claim.id, 'DELIVERED')
                          }
                          disabled={updatingClaimId === claim.id}
                        >
                          {updatingClaimId === claim.id
                            ? 'Updating...'
                            : 'Mark Delivered'}
                        </button>
                      )}

                      {claim.status === 'DELIVERED' && (
                        <span
                          style={{
                            color: '#166534',
                            fontWeight: 600,
                          }}
                        >
                          Completed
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

      <section style={styles.card}>
        <h2>Claim History &amp; Progress</h2>
        <p style={{ ...styles.muted, marginTop: '-4px', marginBottom: '16px' }}>
          Track each claim from creation through pickup and delivery.
        </p>

        {!volunteerName.trim() ? (
          <p style={styles.muted}>Enter your volunteer name to view claim history.</p>
        ) : isClaimsLoading && claims.length === 0 ? (
          <p style={styles.muted}>Loading claim history...</p>
        ) : claims.length === 0 ? (
          <p style={styles.muted}>
            No claim history found for &quot;{volunteerName.trim()}&quot;.
          </p>
        ) : (
          <div style={{ display: 'grid', gap: '14px' }}>
            {claims.map((claim) => (
              <ClaimTimeline key={claim.id} claim={claim} />
            ))}
          </div>
        )}
      </section>

      <p style={{ ...styles.muted, textAlign: 'center' }}>
        Connected to live backend API (needs, stock and claims refresh every 5 seconds).
      </p>
    </div>
  )
}

export default Volunteer
