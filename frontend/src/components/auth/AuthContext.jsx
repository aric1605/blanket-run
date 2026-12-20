import { useCallback, useEffect, useRef, useState } from 'react'
import {
  setAuthTokenProvider,
  setUnauthorizedHandler,
} from '../../services/api'
import { authClient } from '../../services/auth'
import { AuthContext } from './useAuth'

function hasOAuthParams(search) {
  const params = new URLSearchParams(search)
  return params.has('code') || params.has('error') || params.has('state')
}

export function AuthProvider({ children }) {
  const isRequired = authClient.mode === 'REQUIRED'
  const isInvalidMode = !authClient.isModeValid
  const callbackHandledRef = useRef(false)

  const [session, setSession] = useState(() => authClient.getSession())
  const [isLoading, setIsLoading] = useState(
    () =>
      isRequired &&
      typeof window !== 'undefined' &&
      hasOAuthParams(window.location.search)
  )
  const [authError, setAuthError] = useState('')

  const handleSessionExpired = useCallback(() => {
    authClient.clearSession()
    setSession(null)
    if (isRequired) {
      setAuthError('Your session has expired. Please sign in again.')
    }
  }, [isRequired])

  useEffect(() => {
    setAuthTokenProvider(isRequired ? () => authClient.getValidAccessToken() : null)
    setUnauthorizedHandler(isRequired ? handleSessionExpired : null)
    return () => {
      setAuthTokenProvider(null)
      setUnauthorizedHandler(null)
    }
  }, [isRequired, handleSessionExpired])

  useEffect(() => {
    if (!isRequired || typeof window === 'undefined') {
      return undefined
    }

    let cancelled = false
    const search = window.location.search
    if (hasOAuthParams(search) && !callbackHandledRef.current) {
      callbackHandledRef.current = true
      authClient
        .handleOAuthCallback(search)
        .then((nextSession) => {
          if (cancelled) return
          if (nextSession) {
            setSession(nextSession)
            setAuthError('')
          }
        })
        .catch((err) => {
          if (cancelled) return
          setSession(null)
          setAuthError(err.message || 'Authentication failed. Please try again.')
        })
        .finally(() => {
          // Always strip code, state, and error params from browser URL after callback processing.
          window.history.replaceState({}, document.title, window.location.pathname)
          if (!cancelled) {
            setIsLoading(false)
          }
        })
    }

    return () => {
      cancelled = true
    }
  }, [isRequired])

  const login = useCallback(async () => {
    setAuthError('')
    try {
      const url = await authClient.buildLoginUrl()
      window.location.assign(url)
    } catch (err) {
      setAuthError(err.message || 'Unable to start sign-in.')
    }
  }, [])

  const register = useCallback(async () => {
    setAuthError('')
    try {
      const url = await authClient.buildSignupUrl()
      window.location.assign(url)
    } catch (err) {
      setAuthError(err.message || 'Unable to start registration.')
    }
  }, [])

  const logout = useCallback(() => {
    authClient.clearSession()
    setSession(null)
    const logoutUrl = authClient.buildLogoutUrl()
    if (logoutUrl && isRequired) {
      window.location.assign(logoutUrl)
    }
  }, [isRequired])

  const value = {
    mode: authClient.mode,
    isInvalidMode,
    isRequired,
    isConfigured: authClient.isConfigured(),
    isAuthenticated: Boolean(session?.user?.userId),
    isLoading,
    user: session?.user || null,
    roles: session?.user?.roles || [],
    authError,
    login,
    register,
    logout,
    clearError: () => setAuthError(''),
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
