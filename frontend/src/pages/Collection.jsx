import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createStock, getStock, updateStock } from '../services/api'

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
  const [stocks, setStocks] = useState([])
  const [collectionPoint, setCollectionPoint] = useState(readStoredCollectionPoint)
  const [filterByMine, setFilterByMine] = useState(false)

  const [item, setItem] = useState('BLANKETS')
  const [quantity, setQuantity] = useState('')

  // Edit stock states
  const [editingId, setEditingId] = useState(null)
  const [editQuantity, setEditQuantity] = useState('')

  // API states
  const [isLoading, setIsLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [savingId, setSavingId] = useState(null)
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

  const loadStock = useCallback(async ({ silent = false } = {}) => {
    if (isFetchingRef.current) return
    isFetchingRef.current = true
    if (!silent) {
      setIsLoading(true)
    }

    try {
      const data = await getStock()
      if (!isMountedRef.current) return
      setStocks(Array.isArray(data?.stock) ? data.stock : [])
    } catch (err) {
      if (!isMountedRef.current) return
      showMessage(err.message || 'Failed to load stock records.', 'error')
    } finally {
      isFetchingRef.current = false
      if (isMountedRef.current) {
        setIsLoading(false)
      }
    }
  }, [])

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

    setIsSubmitting(true)
    try {
      const created = await createStock({
        collectionPoint: trimmedPoint,
        item,
        quantity: parsedQuantity,
      })
      setQuantity('')
      showMessage(
        `Added ${created.quantity} ${created.item} at ${created.collectionPoint}.`
      )
      await loadStock({ silent: true })
    } catch (err) {
      showMessage(err.message || 'Failed to add stock.', 'error')
    } finally {
      setIsSubmitting(false)
    }
  }

  // Start editing stock
  function startEditing(stock) {
    setEditingId(stock.id)
    setEditQuantity(String(stock.quantity))
    setMessage('')
  }

  // Save stock changes
  async function saveEdit(id) {
    const newQuantity = Number(editQuantity)

    if (
      !editQuantity ||
      !Number.isInteger(newQuantity) ||
      newQuantity <= 0 ||
      newQuantity > MAX_QUANTITY
    ) {
      showMessage(
        `Please enter a valid whole number between 1 and ${MAX_QUANTITY}.`,
        'error'
      )
      return
    }

    const stockToEdit = stocks.find((stock) => stock.id === id)
    if (!stockToEdit) {
      showMessage('This stock record is no longer available. Refreshing list.', 'error')
      setEditingId(null)
      await loadStock({ silent: true })
      return
    }

    const reservedQuantity = stockToEdit.quantity - stockToEdit.availableQuantity
    if (newQuantity < reservedQuantity) {
      showMessage(
        `Total stock cannot be less than reserved stock (${reservedQuantity}).`,
        'error'
      )
      return
    }

    setSavingId(id)
    try {
      // Send only total quantity; the backend preserves reserved stock and computes availableQuantity.
      await updateStock(id, { quantity: newQuantity })
      setEditingId(null)
      setEditQuantity('')
      showMessage('Stock quantity updated successfully.')
      await loadStock({ silent: true })
    } catch (err) {
      if (err.status === 409) {
        showMessage(
          `${err.message} Refreshing latest stock records.`,
          'error'
        )
        await loadStock({ silent: true })
      } else if (err.status === 404) {
        showMessage(err.message || 'Stock record was not found.', 'error')
        setEditingId(null)
        await loadStock({ silent: true })
      } else {
        showMessage(err.message || 'Failed to update stock.', 'error')
      }
    } finally {
      setSavingId(null)
    }
  }

  // Cancel editing
  function cancelEdit() {
    setEditingId(null)
    setEditQuantity('')
  }

  // Calculate total stock
  const totalStock = visibleStocks.reduce((sum, stock) => sum + stock.quantity, 0)

  // Calculate available stock
  const availableStock = visibleStocks.reduce(
    (sum, stock) => sum + stock.availableQuantity,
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
            const reservedQuantity = stock.quantity - stock.availableQuantity

            return (
              <div className="need-card" key={stock.id}>
                <div className="need-heading">
                  <h3>{stock.item}</h3>

                  <span>
                    {stock.availableQuantity > 0 ? 'AVAILABLE' : 'OUT OF STOCK'}
                  </span>
                </div>

                <p>Collection Point: {stock.collectionPoint}</p>

                {editingId === stock.id ? (
                  <div className="edit-need-form">
                    <label>
                      Total Quantity

                      <input
                        type="number"
                        min={Math.max(1, reservedQuantity)}
                        max={MAX_QUANTITY}
                        step="1"
                        value={editQuantity}
                        onChange={(e) => setEditQuantity(e.target.value)}
                      />
                    </label>

                    <div className="edit-need-actions">
                      <button
                        type="button"
                        onClick={() => saveEdit(stock.id)}
                        disabled={savingId === stock.id}
                      >
                        {savingId === stock.id ? 'Saving...' : 'Save Changes'}
                      </button>

                      <button
                        type="button"
                        onClick={cancelEdit}
                        disabled={savingId === stock.id}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p>Total Stock: {stock.quantity}</p>
                    <p>Available Stock: {stock.availableQuantity}</p>
                    <p>Reserved Stock: {reservedQuantity}</p>

                    <button
                      type="button"
                      onClick={() => startEditing(stock)}
                    >
                      Edit Stock
                    </button>
                  </>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

export default Collection
