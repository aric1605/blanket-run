import { useState } from 'react'
import { cancelClaim } from '../../services/api'
import './ClaimCancelAction.css'

function ClaimCancelAction({
  claim,
  disabled = false,
  onCancellingChange,
  onCancelled,
  onError,
}) {
  const [confirming, setConfirming] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)

  if (!claim || claim.status !== 'CLAIMED') {
    return null
  }

  async function handleConfirmCancel() {
    if (disabled || isCancelling) return

    setIsCancelling(true)
    if (onCancellingChange) {
      onCancellingChange(claim.id, true)
    }

    let updated
    try {
      updated = await cancelClaim(claim.id)
    } catch (err) {
      setConfirming(false)
      setIsCancelling(false)
      if (onCancellingChange) {
        onCancellingChange(claim.id, false)
      }
      if (onError) {
        await onError(err, claim)
      }
      return
    }

    setConfirming(false)
    setIsCancelling(false)
    if (onCancellingChange) {
      onCancellingChange(claim.id, false)
    }
    if (onCancelled) {
      await onCancelled(updated)
    }
  }

  if (!confirming) {
    return (
      <span className="claim-cancel-wrapper">
        <button
          type="button"
          className="claim-cancel-trigger"
          onClick={() => setConfirming(true)}
          disabled={disabled || isCancelling}
        >
          Cancel Claim
        </button>
      </span>
    )
  }

  return (
    <div className="claim-cancel-confirm" role="group" aria-label="Confirm claim cancellation">
      <p className="claim-cancel-warning">
        Cancel this claim for {claim.quantity} {claim.item}? Reserved stock will be
        released back to {claim.collectionPoint}.
      </p>
      <div className="claim-cancel-actions">
        <button
          type="button"
          className="claim-cancel-confirm-btn"
          onClick={handleConfirmCancel}
          disabled={disabled || isCancelling}
        >
          {isCancelling ? 'Cancelling...' : 'Confirm Cancel'}
        </button>
        <button
          type="button"
          className="claim-cancel-keep-btn"
          onClick={() => setConfirming(false)}
          disabled={isCancelling}
        >
          Keep Claim
        </button>
      </div>
    </div>
  )
}

export default ClaimCancelAction
