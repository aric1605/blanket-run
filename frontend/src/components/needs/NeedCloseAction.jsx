import { useState } from 'react'
import { closeNeed } from '../../services/api'
import './NeedCloseAction.css'

function NeedCloseAction({
  need,
  disabled = false,
  onClosingChange,
  onClosed,
  onError,
}) {
  const [confirming, setConfirming] = useState(false)
  const [isClosing, setIsClosing] = useState(false)

  if (!need || need.isClosed === true || need.deliveredQuantity === need.quantity) {
    return null
  }

  const outstandingQuantity = Math.max(
    0,
    need.allocatedQuantity - need.deliveredQuantity
  )

  async function handleConfirmClose() {
    if (disabled || isClosing) return

    setIsClosing(true)
    if (onClosingChange) {
      onClosingChange(need.id, true)
    }

    let updated
    try {
      updated = await closeNeed(need.id)
    } catch (err) {
      setConfirming(false)
      setIsClosing(false)
      if (onClosingChange) {
        onClosingChange(need.id, false)
      }
      if (onError) {
        await onError(err, need)
      }
      return
    }

    setConfirming(false)
    setIsClosing(false)
    if (onClosingChange) {
      onClosingChange(need.id, false)
    }
    if (onClosed) {
      await onClosed(updated)
    }
  }

  if (!confirming) {
    return (
      <button
        type="button"
        className="need-close-trigger"
        onClick={() => setConfirming(true)}
        disabled={disabled || isClosing}
      >
        Close Need
      </button>
    )
  }

  return (
    <div className="need-close-confirm" role="group" aria-label="Confirm closing need">
      <p className="need-close-warning">
        Close this requirement for {need.item}? No new claims will be accepted.
        {outstandingQuantity > 0
          ? ` ${outstandingQuantity} already reserved unit(s) will NOT be cancelled and can still be picked up, delivered, or cancelled by volunteers.`
          : ''}
      </p>
      <div className="need-close-actions">
        <button
          type="button"
          className="need-close-confirm-btn"
          onClick={handleConfirmClose}
          disabled={disabled || isClosing}
        >
          {isClosing ? 'Closing...' : 'Confirm Close'}
        </button>
        <button
          type="button"
          className="need-close-keep-btn"
          onClick={() => setConfirming(false)}
          disabled={isClosing}
        >
          Keep Open
        </button>
      </div>
    </div>
  )
}

export default NeedCloseAction
