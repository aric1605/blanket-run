
import { useEffect, useState } from 'react'
import {
  getNotifications,
  markNotificationRead,
} from '../../services/api'
import './NotificationBell.css'

function formatDate(dateString) {
  if (!dateString) return ''

  const date = new Date(dateString)

  if (Number.isNaN(date.getTime())) return ''

  return date.toLocaleString()
}

function NotificationBell() {
  const [isOpen, setIsOpen] = useState(false)
  const [notifications, setNotifications] = useState([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notificationsEnabled, setNotificationsEnabled] = useState(true)
  const [markingId, setMarkingId] = useState(null)

  async function loadNotifications() {
    try {
      setLoading(true)
      setError('')

      const response = await getNotifications({ limit: 25 })

      setNotifications(response?.notifications || [])
      setUnreadCount(response?.unreadCount || 0)
      setNotificationsEnabled(response?.notificationsEnabled !== false)
    } catch (err) {
      setError(err.message || 'Unable to load notifications.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadNotifications()
  }, [])

  async function handleMarkAsRead(notification) {
    if (notification.isRead || markingId) return

    try {
      setMarkingId(notification.id)
      setError('')

      await markNotificationRead(notification.id, {
        createdAt: notification.createdAt,
        isRead: true,
      })

      setNotifications((current) =>
        current.map((item) =>
          item.id === notification.id
            ? { ...item, isRead: true }
            : item
        )
      )

      setUnreadCount((count) => Math.max(0, count - 1))
    } catch (err) {
      setError(err.message || 'Unable to update notification.')
    } finally {
      setMarkingId(null)
    }
  }

  return (
    <div className="notification-container">
      <button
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
        <span className="bell-icon">🔔</span>

        {unreadCount > 0 && (
          <span className="notification-count">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="notification-panel">
          <div className="notification-header">
            <h3>Notifications</h3>

            <button
              className="notification-close"
              onClick={() => setIsOpen(false)}
              aria-label="Close notifications"
            >
              ×
            </button>
          </div>

          {loading && (
            <p className="notification-message">
              Loading notifications...
            </p>
          )}

          {!loading && error && (
            <div className="notification-error">
              <p>{error}</p>
              <button onClick={loadNotifications}>Retry</button>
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
                    </small>
                  </div>

                  {!notification.isRead && (
                    <button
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
          )}

          {!loading && (
            <button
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
