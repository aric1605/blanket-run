import { useEffect, useState } from 'react'
import LocationFields from '../location/LocationFields'
import {
  buildLocationPayload,
  locationToFormState,
} from '../location/locationFormUtils'
import './NeedEditDialog.css'

const MAX_QUANTITY = 10000

function NeedEditDialog({ need, isSaving = false, onSave, onCancel }) {
  const [quantity, setQuantity] = useState(String(need.quantity))
  const [urgency, setUrgency] = useState(need.urgency)
  const [locationForm, setLocationForm] = useState(() =>
    locationToFormState(need.location)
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

  const minQuantity = Math.max(1, need.allocatedQuantity)
  const remainingQuantity =
    need.remainingQuantity ?? need.quantity - need.allocatedQuantity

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

    if (parsedQuantity < need.allocatedQuantity) {
      setValidationError(
        `Quantity cannot be less than the already reserved quantity (${need.allocatedQuantity}).`
      )
      return
    }

    const locationResult = buildLocationPayload(locationForm)
    if (!locationResult.ok) {
      setValidationError(locationResult.error)
      return
    }

    setValidationError('')
    const updates = { quantity: parsedQuantity, urgency }
    if (locationResult.value !== null || need.location) {
      updates.location = locationResult.value
    }
    await onSave(need.id, updates)
  }

  return (
    <div
      className="need-edit-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !isSaving) {
          onCancel()
        }
      }}
    >
      <div
        className="need-edit-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="need-edit-title"
      >
        <h3 id="need-edit-title">Edit Requirement</h3>
        <p className="need-edit-meta">
          {need.item} — {need.shelterName}
        </p>

        <div className="need-edit-stats">
          <div>
            Reserved
            <strong>{need.allocatedQuantity}</strong>
          </div>
          <div>
            Remaining
            <strong>{remainingQuantity}</strong>
          </div>
          <div>
            Delivered
            <strong>{need.deliveredQuantity}</strong>
          </div>
        </div>

        {validationError && (
          <p className="need-edit-error" role="alert">
            {validationError}
          </p>
        )}

        <form onSubmit={handleSubmit}>
          <label className="need-edit-field" htmlFor="need-edit-quantity">
            Required Quantity
            <input
              id="need-edit-quantity"
              type="number"
              min={minQuantity}
              max={MAX_QUANTITY}
              step="1"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              disabled={isSaving}
              required
            />
            <span className="need-edit-hint">
              Minimum allowed: {minQuantity} (cannot drop below reserved stock)
            </span>
          </label>

          <label className="need-edit-field" htmlFor="need-edit-urgency">
            Urgency
            <select
              id="need-edit-urgency"
              value={urgency}
              onChange={(event) => setUrgency(event.target.value)}
              disabled={isSaving}
            >
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
          </label>

          <LocationFields
            idPrefix="need-edit-loc"
            value={locationForm}
            onChange={setLocationForm}
            disabled={isSaving}
          />

          <div className="need-edit-actions">
            <button
              type="button"
              className="need-edit-cancel-btn"
              onClick={onCancel}
              disabled={isSaving}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="need-edit-save-btn"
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

export default NeedEditDialog
