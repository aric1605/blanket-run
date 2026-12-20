import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../components/auth/useAuth'
import { formatLocationLabel } from '../components/location/formatLocation'
import LocationFields from '../components/location/LocationFields'
import {
  buildLocationPayload,
  createEmptyLocationForm,
} from '../components/location/locationFormUtils'
import NeedCloseAction from '../components/needs/NeedCloseAction'
import NeedEditDialog from '../components/needs/NeedEditDialog'
import { createNeed, getNeeds, updateNeed } from '../services/api'

const SHELTER_STORAGE_KEY = 'blanketRun_shelterName'
const POLL_INTERVAL_MS = 5000
const MAX_QUANTITY = 10000

function readStoredShelterName() {
  try {
    return window.localStorage.getItem(SHELTER_STORAGE_KEY) || 'Hope Shelter'
  } catch {
    return 'Hope Shelter'
  }
}

function getStatus(need) {
  if (need.status) {
    return need.status.replace(/_/g, ' ')
  }
  if (need.deliveredQuantity === need.quantity) {
    return 'FULFILLED'
  }
  if (need.isClosed === true) {
    return 'CLOSED'
  }
  if (need.allocatedQuantity === need.quantity) {
    return 'FULLY RESERVED'
  }
  if (need.allocatedQuantity > 0) {
    return 'PARTIALLY RESERVED'
  }
  return 'OPEN'
}

function getPercent(part, total) {
  if (!total || total <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((part / total) * 100)))
}

function formatTimestamp(isoString) {
  if (!isoString) return ''
  const parsed = Date.parse(isoString)
  if (Number.isNaN(parsed)) return ''
  return new Date(parsed).toLocaleString()
}

function Shelter() {
  const { isRequired, user } = useAuth()
  const [needs, setNeeds] = useState([])
  const [shelterName, setShelterName] = useState(
    () => (isRequired && user?.displayName) || readStoredShelterName()
  )
  const [showAllShelters, setShowAllShelters] = useState(isRequired)

  const [item, setItem] = useState('BLANKETS')
  const [quantity, setQuantity] = useState('')
  const [urgency, setUrgency] = useState('MEDIUM')
  const [locationForm, setLocationForm] = useState(createEmptyLocationForm)

  // Edit dialog & close action states
  const [editingNeedId, setEditingNeedId] = useState(null)
  const [savingId, setSavingId] = useState(null)
  const [closingIds, setClosingIds] = useState({})

  // API states
  const [isLoading, setIsLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState('success')

  const isFetchingRef = useRef(false)
  const isMountedRef = useRef(true)

  function showMessage(text, type = 'success') {
    setMessage(text)
    setMessageType(type)
  }

  function handleShelterNameChange(value) {
    setShelterName(value)
    try {
      window.localStorage.setItem(SHELTER_STORAGE_KEY, value)
    } catch {
      // Ignore storage errors (e.g., restricted browser mode)
    }
  }

  const loadNeeds = useCallback(
    async ({ silent = false, suppressError = false } = {}) => {
      if (isFetchingRef.current) return true
      isFetchingRef.current = true
      if (!silent) {
        setIsLoading(true)
      }

      try {
        const data = await getNeeds()
        if (!isMountedRef.current) return true
        setNeeds(Array.isArray(data?.needs) ? data.needs : [])
        return true
      } catch (err) {
        if (!isMountedRef.current) return true
        if (!suppressError) {
          showMessage(err.message || 'Failed to load shelter needs.', 'error')
        }
        return false
      } finally {
        isFetchingRef.current = false
        if (isMountedRef.current) {
          setIsLoading(false)
        }
      }
    },
    []
  )

  useEffect(() => {
    isMountedRef.current = true
    const initialTimerId = window.setTimeout(() => {
      loadNeeds({ silent: true })
    }, 0)

    const intervalId = window.setInterval(() => {
      if (!document.hidden) {
        loadNeeds({ silent: true })
      }
    }, POLL_INTERVAL_MS)

    function handleVisibilityChange() {
      if (!document.hidden) {
        loadNeeds({ silent: true })
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      isMountedRef.current = false
      window.clearTimeout(initialTimerId)
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [loadNeeds])

  const visibleNeeds = useMemo(() => {
    if (showAllShelters) return needs
    const normalizedShelter = shelterName.trim().toLowerCase()
    if (!normalizedShelter) return needs
    return needs.filter(
      (need) => (need.shelterName || '').trim().toLowerCase() === normalizedShelter
    )
  }, [needs, shelterName, showAllShelters])

  const editingNeed = needs.find((need) => need.id === editingNeedId) || null

  // Add a new requirement
  async function addNeed(e) {
    e.preventDefault()
    setMessage('')

    const trimmedShelter = shelterName.trim()
    if (!trimmedShelter) {
      showMessage('Please enter your shelter name before adding a requirement.', 'error')
      return
    }

    const parsedQuantity = Number(quantity)
    if (
      !quantity ||
      !Number.isInteger(parsedQuantity) ||
      parsedQuantity <= 0 ||
      parsedQuantity > MAX_QUANTITY
    ) {
      showMessage(`Please enter a valid whole number between 1 and ${MAX_QUANTITY}.`, 'error')
      return
    }

    const locationResult = buildLocationPayload(locationForm)
    if (!locationResult.ok) {
      showMessage(locationResult.error, 'error')
      return
    }

    setIsSubmitting(true)
    let created
    try {
      created = await createNeed({
        shelterName: trimmedShelter,
        item,
        quantity: parsedQuantity,
        urgency,
        ...(locationResult.value ? { location: locationResult.value } : {}),
      })
    } catch (err) {
      setIsSubmitting(false)
      showMessage(err.message || 'Failed to create requirement.', 'error')
      return
    }

    setIsSubmitting(false)
    setQuantity('')
    setLocationForm(createEmptyLocationForm())
    const refreshed = await loadNeeds({ silent: true, suppressError: true })
    showMessage(
      refreshed
        ? `Created requirement for ${created.quantity} ${created.item} (${created.shelterName}).`
        : `Created requirement for ${created.quantity} ${created.item} (${created.shelterName}), but refreshing the list failed. Please click Refresh.`
    )
  }

  // Save edited requirement from dialog
  async function handleSaveEdit(id, updates) {
    setSavingId(id)
    try {
      await updateNeed(id, updates)
    } catch (err) {
      setSavingId(null)
      if (err.status === 409 || err.status === 404) {
        const refreshed = await loadNeeds({ silent: true, suppressError: true })
        setEditingNeedId(null)
        showMessage(
          refreshed
            ? `${err.message} Latest requirement data has been refreshed.`
            : `${err.message} (Automatic refresh failed; please click Refresh.)`,
          'error'
        )
      } else {
        showMessage(err.message || 'Failed to update requirement.', 'error')
      }
      return
    }

    setSavingId(null)
    setEditingNeedId(null)
    const refreshed = await loadNeeds({ silent: true, suppressError: true })
    showMessage(
      refreshed
        ? 'Requirement updated successfully.'
        : 'Requirement updated, but refreshing the list failed. Please click Refresh.'
    )
  }

  function handleClosingChange(needId, isPending) {
    setClosingIds((current) => {
      if (isPending) {
        return { ...current, [needId]: true }
      }
      if (!current[needId]) return current
      const next = { ...current }
      delete next[needId]
      return next
    })
  }

  async function handleNeedClosed(updatedNeed) {
    const refreshed = await loadNeeds({ silent: true, suppressError: true })
    const summary = `Closed requirement for ${updatedNeed.item} (${updatedNeed.shelterName}). No new claims will be accepted.`
    showMessage(
      refreshed
        ? summary
        : `${summary} (Refreshing the list failed; please click Refresh.)`
    )
  }

  async function handleNeedCloseError(err) {
    const refreshed = await loadNeeds({ silent: true, suppressError: true })
    const base =
      err.status === 409
        ? refreshed
          ? `${err.message} Latest requirement data has been refreshed.`
          : err.message
        : err.message || 'Failed to close requirement.'
    showMessage(
      refreshed
        ? base
        : `${base} (Automatic refresh failed; please click Refresh.)`,
      'error'
    )
  }

  // Dashboard statistics
  const totalRequested = visibleNeeds.reduce((sum, need) => sum + need.quantity, 0)
  const totalReserved = visibleNeeds.reduce((sum, need) => sum + need.allocatedQuantity, 0)
  const totalDelivered = visibleNeeds.reduce((sum, need) => sum + need.deliveredQuantity, 0)
  const activeNeeds = visibleNeeds.filter(
    (need) => need.isClosed !== true && need.deliveredQuantity < need.quantity
  ).length

  return (
    <div className="shelter-page">
      <h1>Shelter Dashboard</h1>
      <p>Manage your shelter&apos;s supply requirements (live API, refreshes every 5s).</p>

      {message && (
        <div role="alert" className={`status-banner ${messageType}`}>
          {message}
        </div>
      )}

      {/* Shelter identity */}
      <div className="shelter-panel">
        <div className="identity-bar">
          <label htmlFor="shelter-name-input">
            Shelter Name
            <input
              id="shelter-name-input"
              type="text"
              value={shelterName}
              onChange={(e) => handleShelterNameChange(e.target.value)}
              placeholder="Enter shelter name"
            />
          </label>

          <label className="identity-toggle">
            <input
              type="checkbox"
              checked={showAllShelters}
              onChange={(e) => setShowAllShelters(e.target.checked)}
            />
            Show all shelters ({needs.length} total)
          </label>
        </div>
      </div>

      {/* Summary cards */}
      <div className="shelter-stats">
        <div className="shelter-stat">
          <h3>Total Requested</h3>
          <h2>{totalRequested}</h2>
        </div>

        <div className="shelter-stat">
          <h3>Total Reserved</h3>
          <h2>{totalReserved}</h2>
        </div>

        <div className="shelter-stat">
          <h3>Total Delivered</h3>
          <h2>{totalDelivered}</h2>
        </div>

        <div className="shelter-stat">
          <h3>Active Needs</h3>
          <h2>{activeNeeds}</h2>
        </div>
      </div>

      {/* Create requirement form */}
      <div className="shelter-panel">
        <h2>Create Supply Requirement</h2>

        <form onSubmit={addNeed} className="need-form">
          <label>
            Item

            <select
              value={item}
              onChange={(e) => setItem(e.target.value)}
            >
              <option value="BLANKETS">Blankets</option>
              <option value="JACKETS">Jackets</option>
              <option value="FOOD">Food</option>
              <option value="MEDICINE">Medicine</option>
            </select>
          </label>

          <label>
            Quantity

            <input
              type="number"
              min="1"
              max={MAX_QUANTITY}
              step="1"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              placeholder="Enter quantity"
              required
            />
          </label>

          <label>
            Urgency

            <select
              value={urgency}
              onChange={(e) => setUrgency(e.target.value)}
            >
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
          </label>

          <button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Adding...' : 'Add Requirement'}
          </button>
        </form>

        <LocationFields
          idPrefix="shelter-create-loc"
          value={locationForm}
          onChange={setLocationForm}
          disabled={isSubmitting}
        />
      </div>

      {/* Requirements list */}
      <div className="shelter-panel">
        <div className="panel-header-row">
          <h2>
            {showAllShelters
              ? 'All Shelter Requirements'
              : `Requirements for ${shelterName.trim() || 'All Shelters'}`}
          </h2>
          <button
            type="button"
            className="refresh-button"
            onClick={() => loadNeeds()}
            disabled={isLoading}
          >
            {isLoading ? 'Loading...' : 'Refresh'}
          </button>
        </div>

        {isLoading ? (
          <p className="muted-note">Loading requirements...</p>
        ) : visibleNeeds.length === 0 ? (
          <p className="muted-note">
            No supply requirements found
            {!showAllShelters && shelterName.trim()
              ? ` for "${shelterName.trim()}". Create one above or toggle "Show all shelters".`
              : '.'}
          </p>
        ) : (
          visibleNeeds.map((need) => {
            const remainingQuantity =
              need.remainingQuantity ?? need.quantity - need.allocatedQuantity
            const reservedPercent = getPercent(need.allocatedQuantity, need.quantity)
            const deliveredPercent = getPercent(need.deliveredQuantity, need.quantity)
            const isClosed = need.isClosed === true
            const isFulfilled = need.deliveredQuantity === need.quantity
            const statusText = getStatus(need)
            const isClosingThisNeed = Boolean(closingIds[need.id])
            const isSavingThisNeed = savingId === need.id
            const isRowBusy = isSavingThisNeed || isClosingThisNeed

            return (
              <div
                className={`need-card${isClosed ? ' need-card-closed' : ''}`}
                key={need.id}
              >
                <div className="need-heading">
                  <h3>
                    {need.item} — {need.shelterName}
                  </h3>
                  <span
                    className={
                      statusText === 'CLOSED' ? 'need-status-badge-closed' : undefined
                    }
                  >
                    {statusText}
                  </span>
                </div>

                <p>Requested: {need.quantity}</p>
                <p>Reserved: {need.allocatedQuantity}</p>
                <p>Delivered: {need.deliveredQuantity}</p>
                <p>Urgency: {need.urgency}</p>
                {formatLocationLabel(need.location) && (
                  <p>Location: {formatLocationLabel(need.location)}</p>
                )}
                {isClosed && (
                  <p className="muted-note">
                    Closed{need.closedAt ? ` on ${formatTimestamp(need.closedAt)}` : ''} — no
                    new claims accepted. Existing claims remain active until delivered or
                    cancelled.
                  </p>
                )}

                {!isClosed && !isFulfilled && (need.canEdit !== false || need.canClose !== false) && (
                  <div className="need-card-actions">
                    {need.canEdit !== false && (
                      <button
                        type="button"
                        className="need-edit-open-btn"
                        onClick={() => {
                          if (isRowBusy) return
                          setMessage('')
                          setEditingNeedId(need.id)
                        }}
                        disabled={isRowBusy}
                      >
                        Edit Requirement
                      </button>
                    )}

                    {need.canClose !== false && (
                      <NeedCloseAction
                        need={need}
                        disabled={isSavingThisNeed}
                        onClosingChange={handleClosingChange}
                        onClosed={handleNeedClosed}
                        onError={handleNeedCloseError}
                      />
                    )}
                  </div>
                )}

                {/* Reserved progress */}
                <div className="progress-section">
                  <div className="progress-label">
                    <span>Reserved Progress</span>
                    <span>{reservedPercent}%</span>
                  </div>

                  <div className="progress-track">
                    <div
                      className="progress-fill reserved-fill"
                      style={{ width: `${reservedPercent}%` }}
                    />
                  </div>
                </div>

                {/* Delivered progress */}
                <div className="progress-section">
                  <div className="progress-label">
                    <span>Delivered Progress</span>
                    <span>{deliveredPercent}%</span>
                  </div>

                  <div className="progress-track">
                    <div
                      className="progress-fill delivered-fill"
                      style={{ width: `${deliveredPercent}%` }}
                    />
                  </div>
                </div>

                <p>
                  {isClosed
                    ? `Unallocated quantity: ${remainingQuantity}`
                    : `Remaining to reserve: ${remainingQuantity}`}
                </p>
              </div>
            )
          })
        )}
      </div>

      {editingNeed && (
        <NeedEditDialog
          key={editingNeed.id}
          need={editingNeed}
          isSaving={savingId === editingNeed.id}
          onSave={handleSaveEdit}
          onCancel={() => setEditingNeedId(null)}
        />
      )}
    </div>
  )
}

export default Shelter
