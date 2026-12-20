import { useAuth } from './useAuth'
import './AuthGate.css'

function AuthGate({ children }) {
  const {
    isInvalidMode,
    isRequired,
    isConfigured,
    isAuthenticated,
    isLoading,
    authError,
    login,
    register,
  } = useAuth()

  if (isInvalidMode) {
    return (
      <div className="auth-gate">
        <div className="auth-gate-card" role="alert">
          <h1>Authentication Configuration Error</h1>
          <p>
            VITE_AUTH_MODE must be set to <code>DISABLED</code> or{' '}
            <code>REQUIRED</code>. Access is blocked to fail safely.
          </p>
        </div>
      </div>
    )
  }

  if (!isRequired) {
    return children
  }

  if (isLoading) {
    return (
      <div className="auth-gate">
        <div className="auth-gate-card">
          <h1>Signing you in...</h1>
          <p>Verifying your session with Amazon Cognito.</p>
        </div>
      </div>
    )
  }

  if (!isAuthenticated) {
    return (
      <div className="auth-gate">
        <div className="auth-gate-card">
          <h1>Blanket Run</h1>
          <p>
            Sign in with your verified account to coordinate winter-relief
            supplies. New registrations receive Volunteer access by default.
          </p>

          {!isConfigured && (
            <div className="auth-gate-error" role="alert">
              Cognito environment variables are not configured. Set
              VITE_COGNITO_DOMAIN, VITE_COGNITO_CLIENT_ID, and
              VITE_COGNITO_REDIRECT_URI.
            </div>
          )}

          {authError && (
            <div className="auth-gate-error" role="alert">
              {authError}
            </div>
          )}

          <div className="auth-gate-actions">
            <button
              type="button"
              className="auth-gate-btn primary"
              onClick={login}
              disabled={!isConfigured}
            >
              Sign In
            </button>
            <button
              type="button"
              className="auth-gate-btn"
              onClick={register}
              disabled={!isConfigured}
            >
              Create Account
            </button>
          </div>
        </div>
      </div>
    )
  }

  return children
}

export default AuthGate
