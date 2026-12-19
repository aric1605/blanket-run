import { useAuth } from './useAuth'
import './AuthGate.css'

function AuthStatusBar() {
  const { isRequired, user, roles, logout } = useAuth()

  if (!isRequired || !user) {
    return <span>Demo Environment</span>
  }

  return (
    <div className="auth-status-bar">
      <span>{user.displayName}</span>
      {roles.length > 0 ? (
        roles.map((role) => (
          <span className="auth-role-badge" key={role}>
            {role}
          </span>
        ))
      ) : (
        <span className="auth-role-badge">NO ROLE</span>
      )}
      <button type="button" className="auth-signout-btn" onClick={logout}>
        Sign Out
      </button>
    </div>
  )
}

export default AuthStatusBar
