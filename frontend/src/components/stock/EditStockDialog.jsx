import { useEffect, useState } from 'react'
import LocationFields from '../location/LocationFields'
import {
  buildLocationPayload,
  locationToFormState,
} from '../location/locationFormUtils'
import './EditStockDialog.css'

const MAX_QUANTITY = 10000
const QUICK_DELTAS = [-10, -5, -1, 1, 5, 10]

function EditStockDialog({ stock, isSaving = false, onSave, onCancel }) {
  const [quantity, setQuantity] = useState(String(stock.quantity))
  const [locationForm, setLocationForm] = useState(() =>
    locationToFormState(stock.location)
  )
  const [validationError, setValidationError] = useState('')

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !isSaving) {
        onCancel()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isSaving, onCancel])

  const allocatedOrDelivered = stock.quantity - stock.availableQuantity
  const minQuantity = Math.max(1, allocatedOrDelivered)

  const parsedCurrent = Number(quantity)
  const isValidNumber =
    quantity !== '' &&
    Number.isInteger(parsedCurrent) &&
    parsedCurrent >= minQuantity &&
    parsedCurrent <= MAX_QUANTITY
  const delta = isValidNumber ? parsedCurrent - stock.quantity : null
  const projectedAvailable = isValidNumber ? stock.availableQuantity + delta : null

  function handleQuickAdjust(step) {
    if (isSaving) return
    const base = Number.isInteger(Number(quantity)) && quantity !== ''
      ? Number(quantity)
      : stock.quantity
    const next = Math.min(MAX_QUANTITY, Math.max(minQuantity, base + step))
    setQuantity(String(next))
    setValidationError('')
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (isSaving) return

    const parsedQuantity = Number(quantity)
    if (
      !quantity ||
      !Number.isInteger(parsedQuantity) ||
      parsedQuantity <= 0 ||
      parsedQuantity > MAX_QUANTITY
    ) {
      setValidationError(
        `Please enter a valid whole number between 1 and ${MAX_QUANTITY}.`
      )
      return
    }

    if (parsedQuantity < allocatedOrDelivered) {
      setValidationError(
        `Total stock cannot be less than allocated/delivered quantity (${allocatedOrDelivered}).`
      )
      return
    }

    const locationResult = buildLocationPayload(locationForm)
    if (!locationResult.ok) {
      setValidationError(locationResult.error)
      return
    }

    setValidationError('')
    const updates = { quantity: parsedQuantity }
    if (locationResult.value !== null || stock.location) {
      updates.location = locationResult.value
    }
    await onSave(stock.id, updates)
  }

  return (
    <div
      className="stock-edit-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !isSaving) {
          onCancel()
        }
      }}
    >
      <div
        className="stock-edit-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="stock-edit-title"
      >
        <h3 id="stock-edit-title">Edit Stock Inventory</h3>
        <p className="stock-edit-meta">
          {stock.item} — {stock.collectionPoint}
        </p>

        <div className="stock-edit-stats">
          <div>
            Total
            <strong>{stock.quantity}</strong>
          </div>
          <div>
            Available
            <strong>{stock.availableQuantity}</strong>
          </div>
          <div>
            Allocated / Delivered
            <strong>{allocatedOrDelivered}</strong>
          </div>
        </div>
        <p className="stock-edit-subnote">
          Allocated / Delivered includes claimed, picked-up, and already delivered units
          and is always preserved by the backend.
        </p>

        {validationError && (
          <p className="stock-edit-error" role="alert">
            {validationError}
          </p>
        )}

        <form onSubmit={handleSubmit}>
          <div className="stock-adjust-row" role="group" aria-label="Quick quantity adjustments">
            {QUICK_DELTAS.map((step) => {
              const base = Number.isInteger(Number(quantity)) && quantity !== ''
                ? Number(quantity)
                : stock.quantity
              const wouldClampSame =
                (step < 0 && base <= minQuantity) ||
                (step > 0 && base >= MAX_QUANTITY)
              return (
                <button
                  key={step}
                  type="button"
                  className={`stock-adjust-btn${step < 0 ? ' decrease' : ''}`}
                  onClick={() => handleQuickAdjust(step)}
                  disabled={isSaving || wouldClampSame}
                >
                  {step > 0 ? `+${step}` : step}
                </button>
              )
            })}
          </div>

          <label className="stock-edit-field" htmlFor="stock-edit-quantity">
            New Total Quantity
            <input
              id="stock-edit-quantity"
              type="number"
              min={minQuantity}
              max={MAX_QUANTITY}
              step="1"
              value={quantity}
              onChange={(event) => {
                setQuantity(event.target.value)
                setValidationError('')
              }}
              disabled={isSaving}
              required
            />
            <span className="stock-edit-hint">
              Minimum allowed: {minQuantity} (unallocated stock can be reduced to 0)
            </span>
          </label>

          {isValidNumber && (
            <div className="stock-edit-preview">
              <span>
                Change: <strong>{delta > 0 ? `+${delta}` : delta === 0 ? 'No change' : delta}</strong>
              </span>
              <span>
                Projected available: <strong>{projectedAvailable}</strong>
              </span>
            </div>
          )}

          <LocationFields
            idPrefix="stock-edit-loc"
            value={locationForm}
            onChange={setLocationForm}
            disabled={isSaving}
          />

          <div className="stock-edit-actions">
            <button
              type="button"
              className="stock-edit-cancel-btn"
              onClick={onCancel}
              disabled={isSaving}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="stock-edit-save-btn"
              disabled={isSaving}
            >
              {isSaving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default EditStockDialog
