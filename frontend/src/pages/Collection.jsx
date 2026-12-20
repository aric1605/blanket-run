import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../components/auth/useAuth'
import { formatLocationLabel } from '../components/location/formatLocation'
import LocationFields from '../components/location/LocationFields'
import {
  buildLocationPayload,
  createEmptyLocationForm,
} from '../components/location/locationFormUtils'
import EditStockDialog from '../components/stock/EditStockDialog'
import {
  createStock,
  getShortageInsights,
  getStock,
  updateStock,
} from '../services/api'

const COLLECTION_STORAGE_KEY = 'blanketRun_collectionPoint'
const POLL_INTERVAL_MS = 5000
const MAX_QUANTITY = 10000

function readStoredCollectionPoint() {
  try {
    return window.localStorage.getItem(COLLECTION_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

function Collection() {
  const { isRequired, user } = useAuth()
  const [stocks, setStocks] = useState([])
  const [shortageInsights, setShortageInsights] = useState(null)
  const [collectionPoint, setCollectionPoint] = useState(
    () => (isRequired && user?.displayName) || readStoredCollectionPoint()
  )
  const [filterByMine, setFilterByMine] = useState(false)

  const [item, setItem] = useState('BLANKETS')
  const [quantity, setQuantity] = useState('')
  const [locationForm, setLocationForm] = useState(createEmptyLocationForm)

  // Edit dialog states
  const [editingStockId, setEditingStockId] = useState(null)
  const [savingId, setSavingId] = useState(null)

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

  function handleCollectionPointChange(value) {
    setCollectionPoint(value)
    try {
      window.localStorage.setItem(COLLECTION_STORAGE_KEY, value)
    } catch {
      // Ignore storage errors (e.g., restricted browser mode)
    }
  }

  const loadStock = useCallback(
    async ({ silent = false, suppressError = false } = {}) => {
      if (isFetchingRef.current) return true
      isFetchingRef.current = true
      if (!silent) {
        setIsLoading(true)
      }

      try {
        const data = await getStock()
        if (!isMountedRef.current) return true
        setStocks(Array.isArray(data?.stock) ? data.stock : [])
        try {
          const insights = await getShortageInsights()
          if (isMountedRef.current) setShortageInsights(insights || null)
        } catch {
          if (isMountedRef.current) setShortageInsights(null)
        }
        return true
      } catch (err) {
        if (!isMountedRef.current) return true
        if (!suppressError) {
          showMessage(err.message || 'Failed to load stock records.', 'error')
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
      loadStock({ silent: true })
    }, 0)

    const intervalId = window.setInterval(() => {
      if (!document.hidden) {
        loadStock({ silent: true })
      }
    }, POLL_INTERVAL_MS)

    function handleVisibilityChange() {
      if (!document.hidden) {
        loadStock({ silent: true })
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      isMountedRef.current = false
      window.clearTimeout(initialTimerId)
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [loadStock])

  const visibleStocks = useMemo(() => {
    if (!filterByMine) return stocks
    const normalizedPoint = collectionPoint.trim().toLowerCase()
    if (!normalizedPoint) return stocks
    return stocks.filter(
      (stock) =>
        (stock.collectionPoint || '').trim().toLowerCase() === normalizedPoint
    )
  }, [stocks, collectionPoint, filterByMine])

  const stockAlertsById = useMemo(() => {
    const alerts = Array.isArray(shortageInsights?.stockAlerts)
      ? shortageInsights.stockAlerts
      : []
    return new Map(alerts.map((alert) => [alert.stockId, alert]))
  }, [shortageInsights])

  const editingStock = stocks.find((stock) => stock.id === editingStockId) || null

  // Add new stock
  async function addStock(e) {
    e.preventDefault()
    setMessage('')

    const trimmedPoint = collectionPoint.trim()
    const parsedQuantity = Number(quantity)

    if (
      !trimmedPoint ||
      !quantity ||
      !Number.isInteger(parsedQuantity) ||
      parsedQuantity <= 0 ||
      parsedQuantity > MAX_QUANTITY
    ) {
      showMessage(
        `Please enter a collection point and a whole number quantity between 1 and ${MAX_QUANTITY}.`,
        'error'
      )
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
      created = await createStock({
        collectionPoint: trimmedPoint,
        item,
        quantity: parsedQuantity,
        ...(locationResult.value ? { location: locationResult.value } : {}),
      })
    } catch (err) {
      setIsSubmitting(false)
      showMessage(err.message || 'Failed to add stock.', 'error')
      return
    }

    setIsSubmitting(false)
    setQuantity('')
    setLocationForm(createEmptyLocationForm())
    const refreshed = await loadStock({ silent: true, suppressError: true })
    showMessage(
      refreshed
        ? `Added ${created.quantity} ${created.item} at ${created.collectionPoint}.`
        : `Added ${created.quantity} ${created.item} at ${created.collectionPoint}, but refreshing the list failed. Please click Refresh.`
    )
  }

  // Save stock changes from EditStockDialog
  async function handleSaveEdit(id, updates) {
    setSavingId(id)
    try {
      // Send only total quantity; the backend preserves allocated/delivered quantities.
      await updateStock(id, updates)
    } catch (err) {
      setSavingId(null)
      if (err.status === 409 || err.status === 404) {
        const refreshed = await loadStock({ silent: true, suppressError: true })
        setEditingStockId(null)
        showMessage(
          refreshed
            ? `${err.message} Latest stock records have been refreshed.`
            : `${err.message} (Automatic refresh failed; please click Refresh.)`,
          'error'
        )
      } else {
        showMessage(err.message || 'Failed to update stock.', 'error')
      }
      return
    }

    setSavingId(null)
    setEditingStockId(null)
    const refreshed = await loadStock({ silent: true, suppressError: true })
    showMessage(
      refreshed
        ? 'Stock quantity updated successfully.'
        : 'Stock quantity updated, but refreshing the list failed. Please click Refresh.'
    )
  }

  // Calculate dashboard totals
  const totalStock = visibleStocks.reduce((sum, stock) => sum + stock.quantity, 0)
  const availableStock = visibleStocks.reduce(
    (sum, stock) => sum + stock.availableQuantity,
    0
  )
  const allocatedOrDeliveredTotal = visibleStocks.reduce(
    (sum, stock) => sum + (stock.quantity - stock.availableQuantity),
    0
  )

  return (
    <div className="shelter-page">
      <h1>Collection Point Dashboard</h1>
      <p>Manage your collection point&apos;s available supplies (live API, refreshes every 5s).</p>

      {message && (
        <div role="alert" className={`status-banner ${messageType}`}>
          {message}
        </div>
      )}

      {/* Summary cards */}
      <div className="shelter-stats">
        <div className="shelter-stat">
          <h3>Total Stock</h3>
          <h2>{totalStock}</h2>
        </div>

        <div className="shelter-stat">
          <h3>Available Stock</h3>
          <h2>{availableStock}</h2>
        </div>

        <div className="shelter-stat">
          <h3>Allocated / Delivered</h3>
          <h2>{allocatedOrDeliveredTotal}</h2>
        </div>
      </div>

      {/* Add stock form */}
      <div className="shelter-panel">
        <h2>Add Available Stock</h2>

        <form onSubmit={addStock} className="need-form">
          <label>
            Collection Point

            <input
              type="text"
              value={collectionPoint}
              onChange={(e) => handleCollectionPointChange(e.target.value)}
              placeholder="Enter collection point"
              required
            />
          </label>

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

          <button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Adding...' : 'Add Stock'}
          </button>
        </form>

        <LocationFields
          idPrefix="collection-create-loc"
          value={locationForm}
          onChange={setLocationForm}
          disabled={isSubmitting}
        />
      </div>

      {/* Stock records */}
      <div className="shelter-panel">
        <div className="panel-header-row">
          <h2>Available Stock Records</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {collectionPoint.trim() && (
              <label className="muted-note" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <input
                  type="checkbox"
                  checked={filterByMine}
                  onChange={(e) => setFilterByMine(e.target.checked)}
                />
                Only {collectionPoint.trim()}
              </label>
            )}
            <button
              type="button"
              className="refresh-button"
              onClick={() => loadStock()}
              disabled={isLoading}
            >
              {isLoading ? 'Loading...' : 'Refresh'}
            </button>
          </div>
        </div>

        {isLoading ? (
          <p className="muted-note">Loading stock records...</p>
        ) : visibleStocks.length === 0 ? (
          <p className="muted-note">No stock records available.</p>
        ) : (
          visibleStocks.map((stock) => {
            const allocatedOrDelivered = stock.quantity - stock.availableQuantity
            const alert = stockAlertsById.get(stock.id)
            const levelLabel = alert
              ? alert.status.replace(/_/g, ' ')
              : shortageInsights
                ? 'SUFFICIENT'
                : stock.availableQuantity > 0
                  ? 'AVAILABLE'
                  : 'OUT OF STOCK'
            const locationText = formatLocationLabel(stock.location)

            return (
              <div className="need-card" key={stock.id}>
                <div className="need-heading">
                  <h3>{stock.item}</h3>

                  <span>{levelLabel}</span>
                </div>

                <p>Collection Point: {stock.collectionPoint}</p>
                {locationText && <p>Location: {locationText}</p>}
                <p>Total Stock: {stock.quantity}</p>
                <p>Available Stock: {stock.availableQuantity}</p>
                <p>Allocated / Delivered: {allocatedOrDelivered}</p>

                {stock.canManage !== false && (
                  <button
                    type="button"
                    className="refresh-button"
                    style={{ marginTop: '8px' }}
                    onClick={() => {
                      setMessage('')
                      setEditingStockId(stock.id)
                    }}
                    disabled={savingId === stock.id}
                  >
                    {savingId === stock.id ? 'Saving...' : 'Adjust Inventory'}
                  </button>
                )}
              </div>
            )
          })
        )}
      </div>

      {editingStock && (
        <EditStockDialog
          key={editingStock.id}
          stock={editingStock}
          isSaving={savingId === editingStock.id}
          onSave={handleSaveEdit}
          onCancel={() => setEditingStockId(null)}
        />
      )}
    </div>
  )
}

export default Collection
