const SESSION_STORAGE_KEY = 'blanketRun_authSession'
const PKCE_STATE_KEY = 'blanketRun_oauthState'
const PKCE_VERIFIER_KEY = 'blanketRun_pkceVerifier'
const EXPIRY_BUFFER_MS = 60 * 1000
const ALLOWED_ROLES = new Set(['VOLUNTEER', 'SHELTER', 'COLLECTION', 'ADMIN'])

function toBase64Url(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function decodeJwtPayloadUnsafeForUiOnly(token) {
  if (typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    return JSON.parse(atob(padded))
  } catch {
    return null
  }
}

function parseRolesFromClaims(claims) {
  const raw = claims?.['cognito:groups']
  const list = Array.isArray(raw) ? raw : []
  return [...new Set(list.map((r) => String(r).trim().toUpperCase()).filter((r) => ALLOWED_ROLES.has(r)))]
}

function normalizeAuthMode(rawMode) {
  if (rawMode === undefined || rawMode === null || String(rawMode).trim() === '') {
    return { mode: 'DISABLED', valid: true }
  }
  const normalized = String(rawMode).trim().toUpperCase()
  if (normalized === 'DISABLED' || normalized === 'REQUIRED') {
    return { mode: normalized, valid: true }
  }
  return { mode: 'INVALID', valid: false }
}

function normalizeDomain(rawDomain) {
  const trimmed = String(rawDomain || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  return trimmed.startsWith('https://') || trimmed.startsWith('http://')
    ? trimmed
    : `https://${trimmed}`
}

async function generateRandomToken(byteLength = 32, cryptoImpl = globalThis.crypto) {
  const bytes = new Uint8Array(byteLength)
  cryptoImpl.getRandomValues(bytes)
  return toBase64Url(bytes)
}

async function deriveCodeChallenge(verifier, cryptoImpl = globalThis.crypto) {
  const encoded = new TextEncoder().encode(verifier)
  const digest = await cryptoImpl.subtle.digest('SHA-256', encoded)
  return toBase64Url(new Uint8Array(digest))
}

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => map.set(key, String(val)),
    removeItem: (key) => map.delete(key),
  }
}

function resolveDefaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage
    }
  } catch {
    // Fallback when storage is blocked
  }
  return createMemoryStorage()
}

export function createAuthClient({
  authMode,
  domain,
  clientId,
  redirectUri,
  logoutUri,
  fetchImpl = (...args) => fetch(...args),
  storage = resolveDefaultStorage(),
  cryptoImpl = globalThis.crypto,
  nowImpl = () => Date.now(),
} = {}) {
  const modeInfo = normalizeAuthMode(authMode)
  const normalizedDomain = normalizeDomain(domain)
  const normalizedClientId = String(clientId || '').trim()
  const resolvedRedirectUri = String(redirectUri || '').trim()
  const resolvedLogoutUri = String(logoutUri || resolvedRedirectUri).trim()

  let memorySession = null
  let inFlightRefresh = null
  let sessionEpoch = 0

  function isConfigured() {
    return Boolean(normalizedDomain && normalizedClientId && resolvedRedirectUri)
  }

  function persistSession(session) {
    memorySession = session
    if (!session) {
      storage.removeItem(SESSION_STORAGE_KEY)
      return
    }
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
  }

  function readSession() {
    if (memorySession) return memorySession
    const raw = storage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || !parsed.accessToken) {
        return null
      }
      memorySession = parsed
      return parsed
    } catch {
      storage.removeItem(SESSION_STORAGE_KEY)
      return null
    }
  }

  function buildSessionFromTokens(tokenPayload, existingRefreshToken = null) {
    const accessToken = tokenPayload.access_token
    const idClaims = decodeJwtPayloadUnsafeForUiOnly(tokenPayload.id_token)
    const accessClaims = decodeJwtPayloadUnsafeForUiOnly(accessToken)
    if (!accessToken || !accessClaims || accessClaims.token_use !== 'access') {
      throw new Error('Authentication server returned an invalid access token.')
    }

    const expiresInSec = Number(tokenPayload.expires_in) || 3600
    const expiresAt = nowImpl() + expiresInSec * 1000
    const roles = parseRolesFromClaims(accessClaims)
    const userId = accessClaims.sub || idClaims?.sub || ''
    const displayName =
      idClaims?.name ||
      idClaims?.preferred_username ||
      idClaims?.email ||
      accessClaims.username ||
      userId

    return {
      accessToken,
      refreshToken: tokenPayload.refresh_token || existingRefreshToken || null,
      expiresAt,
      user: {
        userId,
        displayName,
        roles,
      },
    }
  }

  function clearSession() {
    sessionEpoch += 1
    inFlightRefresh = null
    persistSession(null)
    storage.removeItem(PKCE_STATE_KEY)
    storage.removeItem(PKCE_VERIFIER_KEY)
  }

  async function buildHostedUiUrl(endpoint = '/login') {
    if (!isConfigured()) {
      throw new Error(
        'Cognito authentication is not configured. Check VITE_COGNITO_* environment variables.'
      )
    }
    const state = await generateRandomToken(24, cryptoImpl)
    const verifier = await generateRandomToken(48, cryptoImpl)
    const challenge = await deriveCodeChallenge(verifier, cryptoImpl)

    storage.setItem(PKCE_STATE_KEY, state)
    storage.setItem(PKCE_VERIFIER_KEY, verifier)

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: normalizedClientId,
      redirect_uri: resolvedRedirectUri,
      scope: 'openid email profile',
      state,
      code_challenge_method: 'S256',
      code_challenge: challenge,
    })

    return `${normalizedDomain}${endpoint}?${params.toString()}`
  }

  async function handleOAuthCallback(searchString) {
    const params = new URLSearchParams(searchString)
    const errorParam = params.get('error')
    if (errorParam) {
      storage.removeItem(PKCE_STATE_KEY)
      storage.removeItem(PKCE_VERIFIER_KEY)
      const desc = params.get('error_description') || 'Sign-in was cancelled or rejected.'
      throw new Error(desc)
    }

    const code = params.get('code')
    const returnedState = params.get('state')
    if (!code) {
      return null
    }

    const expectedState = storage.getItem(PKCE_STATE_KEY)
    const verifier = storage.getItem(PKCE_VERIFIER_KEY)
    // Always consume state & verifier immediately to prevent replay.
    storage.removeItem(PKCE_STATE_KEY)
    storage.removeItem(PKCE_VERIFIER_KEY)

    if (!expectedState || !verifier || returnedState !== expectedState) {
      throw new Error('Invalid OAuth state. Please try signing in again.')
    }

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: normalizedClientId,
      code,
      redirect_uri: resolvedRedirectUri,
      code_verifier: verifier,
    })

    const res = await fetchImpl(`${normalizedDomain}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    if (!res.ok) {
      throw new Error('Failed to complete sign-in with Cognito.')
    }

    const tokenPayload = await res.json()
    const session = buildSessionFromTokens(tokenPayload)
    persistSession(session)
    return session
  }

  async function refreshSession() {
    if (inFlightRefresh) {
      return inFlightRefresh
    }

    const existing = readSession()
    if (!existing?.refreshToken || !isConfigured()) {
      clearSession()
      return null
    }

    const requestEpoch = sessionEpoch
    const refreshPromise = (async () => {
      try {
        const body = new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: normalizedClientId,
          refresh_token: existing.refreshToken,
        })

        const res = await fetchImpl(`${normalizedDomain}/oauth2/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        })

        // Logout or another clearSession() occurred while refresh was in flight; never restore session.
        if (requestEpoch !== sessionEpoch) {
          return null
        }

        if (!res.ok) {
          clearSession()
          return null
        }

        const tokenPayload = await res.json()
        if (requestEpoch !== sessionEpoch) {
          return null
        }

        const refreshed = buildSessionFromTokens(tokenPayload, existing.refreshToken)
        persistSession(refreshed)
        return refreshed
      } catch {
        if (requestEpoch === sessionEpoch) {
          clearSession()
        }
        return null
      } finally {
        if (inFlightRefresh === refreshPromise) {
          inFlightRefresh = null
        }
      }
    })()

    inFlightRefresh = refreshPromise
    return refreshPromise
  }

  async function getValidAccessToken() {
    const session = readSession()
    if (!session) return null
    if (session.expiresAt - nowImpl() > EXPIRY_BUFFER_MS) {
      return session.accessToken
    }
    const refreshed = await refreshSession()
    return refreshed?.accessToken || null
  }

  function getSession() {
    const session = readSession()
    if (!session) return null
    if (session.expiresAt <= nowImpl() && !session.refreshToken) {
      clearSession()
      return null
    }
    return session
  }

  function buildLogoutUrl() {
    if (!isConfigured()) return null
    const params = new URLSearchParams({
      client_id: normalizedClientId,
      logout_uri: resolvedLogoutUri,
    })
    return `${normalizedDomain}/logout?${params.toString()}`
  }

  return {
    mode: modeInfo.mode,
    isModeValid: modeInfo.valid,
    isConfigured,
    getSession,
    getValidAccessToken,
    buildLoginUrl: () => buildHostedUiUrl('/login'),
    buildSignupUrl: () => buildHostedUiUrl('/signup'),
    buildLogoutUrl,
    handleOAuthCallback,
    refreshSession,
    clearSession,
  }
}

const defaultRedirect =
  typeof window !== 'undefined' ? window.location.origin : ''

export const authClient = createAuthClient({
  authMode: import.meta.env?.VITE_AUTH_MODE,
  domain: import.meta.env?.VITE_COGNITO_DOMAIN,
  clientId: import.meta.env?.VITE_COGNITO_CLIENT_ID,
  redirectUri: import.meta.env?.VITE_COGNITO_REDIRECT_URI || defaultRedirect,
  logoutUri: import.meta.env?.VITE_COGNITO_LOGOUT_URI || defaultRedirect,
})
