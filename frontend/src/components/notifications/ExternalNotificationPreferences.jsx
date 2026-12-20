import { useCallback, useEffect, useState } from 'react'
import {
  getNotificationPreferences,
  subscribeExternalNotifications,
  unsubscribeExternalNotifications,
  updateNotificationPreferences,
} from '../../services/api'
import './ExternalNotificationPreferences.css'

const CATEGORY_LABELS = {
  URGENT_NEED: 'Urgent Shelter Needs (Public Alert)',
  STOCK_SHORTAGE: 'Significant Stock Shortages (Public Alert)',
}

const DEFAULT_CATEGORIES = ['URGENT_NEED', 'STOCK_SHORTAGE']

/**
 * Standalone external email notification preferences component (Phase 16).
 * Ready for mounting in Phase 18 alongside Aditya's notification UI.
 */
function ExternalNotificationPreferences() {
  const [prefs, setPrefs] = useState(null)
  const [email, setEmail] = useState('')
  const [emailEnabled, setEmailEnabled] = useState(false)
  const [categories, setCategories] = useState(DEFAULT_CATEGORIES)
  const [consentGiven, setConsentGiven] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')

  const loadPreferences = useCallback(async () => {
    setIsLoading(true)
    setError('')
    try {
      const data = await getNotificationPreferences()
      setPrefs(data)
      setEmailEnabled(Boolean(data.emailEnabled))
      setCategories(Array.isArray(data.categories) ? data.categories : DEFAULT_CATEGORIES)
      setConsentGiven(Boolean(data.consentGiven))
    } catch (err) {
      setError(err.message || 'Unable to load notification preferences.')
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadPreferences()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [loadPreferences])

  function toggleCategory(category) {
    setCategories((prev) =>
      prev.includes(category)
        ? prev.filter((item) => item !== category)
        : [...prev, category]
    )
  }

  async function handleSavePreferences() {
    setError('')
    setFeedback('')
    setIsSaving(true)
    try {
      const updated = await updateNotificationPreferences({
        emailEnabled,
        categories,
        consentGiven,
      })
      setPrefs(updated)
      setFeedback('Email notification preferences saved.')
    } catch (err) {
      setError(err.message || 'Failed to save preferences.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleSubscribe(e) {
    e.preventDefault()
    setError('')
    setFeedback('')
    if (!consentGiven) {
      setError('Please confirm consent to receive email alerts from Blanket Run.')
      return
    }
    setIsSaving(true)
    try {
      const result = await subscribeExternalNotifications({
        email: email.trim() || undefined,
        categories,
        consentGiven: true,
      })
      setPrefs(result)
      setEmail('')
      setEmailEnabled(Boolean(result.emailEnabled))
      setFeedback(result.message || 'Subscription updated.')
    } catch (err) {
      setError(err.message || 'Failed to subscribe email address.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleUnsubscribe() {
    setError('')
    setFeedback('')
    setIsSaving(true)
    try {
      const result = await unsubscribeExternalNotifications()
      setPrefs(result)
      setEmailEnabled(false)
      setFeedback('You have been unsubscribed from SNS email alerts.')
    } catch (err) {
      setError(err.message || 'Failed to unsubscribe.')
    } finally {
      setIsSaving(false)
    }
  }

  const status = prefs?.subscriptionStatus || 'NONE'
  const statusClass = status.toLowerCase()
  const snsDisabled = prefs && prefs.snsEnabled === false

  return (
    <section
      className="ext-notif-card"
      aria-label="External email notification preferences"
    >
      <div className="ext-notif-header">
        <h3>External Email Alerts (AWS SNS)</h3>
        <span className={`ext-notif-status ${statusClass}`}>
          {snsDisabled ? 'DISABLED' : status.replaceAll('_', ' ')}
        </span>
      </div>

      {isLoading && <p className="ext-notif-note">Loading preferences...</p>}

      {error && (
        <div className="ext-notif-banner error" role="alert">
          {error}
        </div>
      )}

      {feedback && (
        <div className="ext-notif-banner success" role="status">
          {feedback}
        </div>
      )}

      {!isLoading && snsDisabled && (
        <div className="ext-notif-banner info">
          {prefs.disabledReason ||
            'External email notifications are currently disabled.'}
        </div>
      )}

      {!isLoading && prefs && !snsDisabled && (
        <>
          <p className="ext-notif-note">
            Shared SNS email alerts contain public, non-sensitive updates only.
            Private claim notifications are delivered in-app only. Changes to
            categories or disabling email apply via SNS FilterPolicy (a few
            seconds propagation delay). No SMS notifications are enabled.
          </p>

          {prefs.maskedEmail && (
            <p className="ext-notif-note">
              Current email: <strong>{prefs.maskedEmail}</strong>
            </p>
          )}

          {status === 'PENDING_CONFIRMATION' && (
            <div className="ext-notif-banner info">
              Pending confirmation: check your inbox for the AWS SNS
              confirmation link, then refresh status.
            </div>
          )}

          <label className="ext-notif-checkbox">
            <input
              type="checkbox"
              checked={emailEnabled}
              onChange={(e) => setEmailEnabled(e.target.checked)}
              disabled={isSaving}
            />
            Enable email notifications
          </label>

          <div className="ext-notif-categories">
            {(prefs.supportedCategories || Object.keys(CATEGORY_LABELS)).map(
              (cat) => (
                <label className="ext-notif-checkbox" key={cat}>
                  <input
                    type="checkbox"
                    checked={categories.includes(cat)}
                    onChange={() => toggleCategory(cat)}
                    disabled={isSaving}
                  />
                  {CATEGORY_LABELS[cat] || cat}
                </label>
              )
            )}
          </div>

          <label className="ext-notif-checkbox">
            <input
              type="checkbox"
              checked={consentGiven}
              onChange={(e) => setConsentGiven(e.target.checked)}
              disabled={isSaving}
            />
            I consent to receive winter-relief alert emails from Blanket Run.
          </label>

          <form onSubmit={handleSubscribe} style={{ marginTop: '14px' }}>
            <label className="ext-notif-field" htmlFor="ext-notif-email">
              Authorized Email Address
              <input
                id="ext-notif-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.org"
                disabled={isSaving}
              />
            </label>

            <div className="ext-notif-actions">
              <button
                type="submit"
                className="ext-notif-btn primary"
                disabled={isSaving}
              >
                {status === 'CONFIRMED' || status === 'PENDING_CONFIRMATION'
                  ? 'Update Subscription'
                  : 'Subscribe Email'}
              </button>

              <button
                type="button"
                className="ext-notif-btn"
                onClick={handleSavePreferences}
                disabled={isSaving}
              >
                Save Preferences
              </button>

              <button
                type="button"
                className="ext-notif-btn"
                onClick={loadPreferences}
                disabled={isSaving}
              >
                Refresh Status
              </button>

              {(status === 'CONFIRMED' || status === 'PENDING_CONFIRMATION') && (
                <button
                  type="button"
                  className="ext-notif-btn danger"
                  onClick={handleUnsubscribe}
                  disabled={isSaving}
                >
                  Unsubscribe
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </section>
  )
}

export default ExternalNotificationPreferences
