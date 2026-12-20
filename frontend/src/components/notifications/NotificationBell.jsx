import { useCallback, useEffect, useState } from 'react'
import { getNotifications, markNotificationRead } from '../../services/api'
import { useAuth } from '../auth/useAuth'
import './NotificationBell.css'

function formatDate(dateString) {
  if (!dateString) return ''
  const date = new Date(dateString)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString()
}

function NotificationBell() {
  const { isRequired, user } = useAuth()
  const [isOpen, setIsOpen] = useState(false)
  const [notifications, setNotifications] = useState([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [unreadCountIsExact, setUnreadCountIsExact] = useState(true)
  const [isTruncated, setIsTruncated] = useState(false)
  const [paginationNote, setPaginationNote] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notificationsEnabled, setNotificationsEnabled] = useState(true)
  const [markingId, setMarkingId] = useState(null)

  const loadNotifications = useCallback(async () => {
    try {
      setLoading(true)
      setError('')

      // In REQUIRED mode, backend derives recipient strictly from JWT sub (never send recipientKey).
      // In DISABLED demo mode, use a read-only demo broadcast key if none is authenticated.
      const params = isRequired
        ? { limit: 25 }
        : { recipientKey: 'ROLE:ALL_VOLUNTEERS', limit: 25 }

      const response = await getNotifications(params)
      setNotifications(Array.isArray(response?.notifications) ? response.notifications : [])
      setUnreadCount(Number(response?.unreadCount) || 0)
      setUnreadCountIsExact(response?.unreadCountIsExact !== false)
      setIsTruncated(Boolean(response?.isTruncated || response?.hasMore))
      setPaginationNote(response?.paginationNote || '')
      setNotificationsEnabled(response?.notificationsEnabled !== false)
    } catch (err) {
      if (err.code === 'NOTIFICATIONS_DISABLED') {
        setNotificationsEnabled(false)
        setError('')
      } else {
        setError(err.message || 'Unable to load notifications.')
      }
    } finally {
      setLoading(false)
    }
  }, [isRequired])

  useEffect(() => {
    if (isRequired && !user) return undefined
    const timerId = window.setTimeout(() => {
      loadNotifications()
    }, 0)
    return () => window.clearTimeout(timerId)
  }, [isRequired, user, loadNotifications])

  async function handleMarkAsRead(notification) {
    if (notification.isRead || markingId) return

    try {
      setMarkingId(notification.id)
      setError('')

      const payload = isRequired
        ? {
            createdAt: notification.createdAt,
            isRead: true,
          }
        : {
            recipientKey: 'ROLE:ALL_VOLUNTEERS',
            createdAt: notification.createdAt,
            isRead: true,
          }

      await markNotificationRead(notification.id, payload)

      setNotifications((current) =>
        current.map((item) =>
          item.id === notification.id ? { ...item, isRead: true } : item
        )
      )
      setUnreadCount((count) => Math.max(0, count - 1))
    } catch (err) {
      if (err.code === 'NOTIFICATIONS_DISABLED') {
        setNotificationsEnabled(false)
      } else {
        setError(err.message || 'Unable to update notification.')
      }
    } finally {
      setMarkingId(null)
    }
  }

  const badgeLabel =
    unreadCount > 99
      ? '99+'
      : !unreadCountIsExact
        ? `${unreadCount}+`
        : String(unreadCount)

  return (
    <div className="notification-container">
      <button
        type="button"
        className="notification-bell"
        onClick={() => {
          const nextState = !isOpen
          setIsOpen(nextState)
          if (nextState) {
            loadNotifications()
          }
        }}
        aria-label="Notifications"
        aria-expanded={isOpen}
      >
        <span className="bell-icon" aria-hidden="true">🔔</span>

        {unreadCount > 0 && (
          <span className="notification-count">{badgeLabel}</span>
        )}
      </button>

      {isOpen && (
        <div className="notification-panel">
          <div className="notification-header">
            <h3>Notifications</h3>

            <button
              type="button"
              className="notification-close"
              onClick={() => setIsOpen(false)}
              aria-label="Close notifications"
            >
              ×
            </button>
          </div>

          {loading && (
            <p className="notification-message">Loading notifications...</p>
          )}

          {!loading && error && (
            <div className="notification-error" role="alert">
              <p>{error}</p>
              <button type="button" onClick={loadNotifications}>Retry</button>
            </div>
          )}

          {!loading && !error && !notificationsEnabled && (
            <p className="notification-message">
              Notifications are currently disabled.
            </p>
          )}

          {!loading &&
            !error &&
            notificationsEnabled &&
            notifications.length === 0 && (
              <p className="notification-message">
                You have no notifications yet.
              </p>
            )}

          {!loading && !error && notificationsEnabled && (
            <>
              <div className="notification-list">
                {notifications.map((notification) => (
                  <div
                    key={notification.id}
                    className={`notification-item ${
                      notification.isRead ? 'read' : 'unread'
                    }`}
                  >
                    <div className="notification-item-content">
                      <h4>{notification.title}</h4>
                      <p>{notification.message}</p>
                      <small>
                        {formatDate(notification.createdAt)}
                        {notification.isBroadcast ? ' · Broadcast' : ''}
                      </small>
                    </div>

                    {!notification.isRead && (
                      <button
                        type="button"
                        className="mark-read-button"
                        disabled={markingId === notification.id}
                        onClick={() => handleMarkAsRead(notification)}
                      >
                        {markingId === notification.id
                          ? 'Updating...'
                          : 'Mark as read'}
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {isTruncated && (
                <p className="notification-message">
                  Showing a partial list. {paginationNote}
                </p>
              )}
            </>
          )}

          {!loading && (
            <button
              type="button"
              className="notification-refresh"
              onClick={loadNotifications}
            >
              Refresh
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export default NotificationBell
