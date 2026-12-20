function normalizeBaseUrl(rawUrl) {
  return String(rawUrl || '').trim().replace(/\/+$/, '')
}

function defaultErrorMessage(status) {
  if (status === 400) return 'Invalid request. Please check your input and try again.'
  if (status === 404) return 'Requested record was not found.'
  if (status === 409) {
    return 'Data changed before this request completed. Please refresh and try again.'
  }
  if (status >= 500) return 'Server error. Please try again in a moment.'
  return `Request failed with status ${status}.`
}

export function createApiClient({
  baseUrl,
  fetchImpl = (...args) => fetch(...args),
  getAccessToken = null,
  onUnauthorized = null,
} = {}) {
  let tokenProvider = getAccessToken
  let unauthorizedHandler = onUnauthorized

  async function apiRequest(endpoint, options = {}) {
    const resolvedBaseUrl = normalizeBaseUrl(baseUrl)
    if (!resolvedBaseUrl) {
      const configError = new Error(
        'API URL is not configured. Set VITE_API_BASE_URL in frontend/.env.'
      )
      configError.code = 'MISSING_API_URL'
      throw configError
    }

    const normalizedEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
    const headers = { ...options.headers }
    if (options.body !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json'
    }
    if (tokenProvider && !headers.Authorization) {
      const token = await tokenProvider()
      if (token) {
        headers.Authorization = `Bearer ${token}`
      }
    }

    let response
    try {
      response = await fetchImpl(`${resolvedBaseUrl}${normalizedEndpoint}`, {
        ...options,
        headers,
      })
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw err
      }
      const networkError = new Error(
        'Unable to reach the server. Please check your connection and try again.'
      )
      networkError.code = 'NETWORK_ERROR'
      networkError.isNetworkError = true
      networkError.cause = err
      throw networkError
    }

    const rawText = await response.text()
    let data = null
    let parseFailed = false

    if (rawText.length > 0) {
      try {
        data = JSON.parse(rawText)
      } catch {
        parseFailed = true
      }
    }

    if (!response.ok) {
      if (response.status === 401 && unauthorizedHandler) {
        unauthorizedHandler()
      }
      const error = new Error(
        data?.error?.message || defaultErrorMessage(response.status)
      )
      error.status = response.status
      error.code = data?.error?.code || (response.status === 409 ? 'CONFLICT' : 'HTTP_ERROR')
      throw error
    }

    if (parseFailed) {
      const invalidJsonError = new Error('Server returned an invalid JSON response.')
      invalidJsonError.status = response.status
      invalidJsonError.code = 'INVALID_JSON_RESPONSE'
      throw invalidJsonError
    }

    return data
  }

  return {
    getHealth: (options) => apiRequest('/health', options),

    // NEEDS
    getNeeds: (options) => apiRequest('/needs', options),
    createNeed: (need, options) =>
      apiRequest('/needs', {
        ...options,
        method: 'POST',
        body: JSON.stringify(need),
      }),
    updateNeed: (id, updates, options) =>
      apiRequest(`/needs/${encodeURIComponent(id)}`, {
        ...options,
        method: 'PATCH',
        body: JSON.stringify(updates),
      }),
    closeNeed: (id, options) =>
      apiRequest(`/needs/${encodeURIComponent(id)}`, {
        ...options,
        method: 'PATCH',
        body: JSON.stringify({ isClosed: true }),
      }),

    // STOCK
    getStock: (options) => apiRequest('/stock', options),
    createStock: (stock, options) =>
      apiRequest('/stock', {
        ...options,
        method: 'POST',
        body: JSON.stringify(stock),
      }),
    updateStock: (id, updates, options) =>
      apiRequest(`/stock/${encodeURIComponent(id)}`, {
        ...options,
        method: 'PATCH',
        body: JSON.stringify(updates),
      }),

    // CLAIMS
    getClaims: (volunteerName, options) => {
      const trimmed = typeof volunteerName === 'string' ? volunteerName.trim() : ''
      const query = trimmed
        ? `?volunteerName=${encodeURIComponent(trimmed)}`
        : ''
      return apiRequest(`/claims${query}`, options)
    },
    createClaim: (claim, options) =>
      apiRequest('/claims', {
        ...options,
        method: 'POST',
        body: JSON.stringify(claim),
      }),
    updateClaim: (id, updates, options) =>
      apiRequest(`/claims/${encodeURIComponent(id)}`, {
        ...options,
        method: 'PATCH',
        body: JSON.stringify(updates),
      }),
    cancelClaim: (id, options) =>
      apiRequest(`/claims/${encodeURIComponent(id)}`, {
        ...options,
        method: 'PATCH',
        body: JSON.stringify({ status: 'CANCELLED' }),
      }),

    // INSIGHTS
    getShortageInsights: (threshold, options) => {
      const hasThreshold = threshold !== undefined && threshold !== null && threshold !== ''
      const query = hasThreshold ? `?threshold=${encodeURIComponent(threshold)}` : ''
      return apiRequest(`/insights/shortages${query}`, options)
    },

    // ACTIVITY
    getActivity: (params = {}, options) => {
      const search = new URLSearchParams()
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && String(value).trim() !== '') {
          search.set(key, String(value).trim())
        }
      }
      const queryString = search.toString()
      return apiRequest(`/activity${queryString ? `?${queryString}` : ''}`, options)
    },

    // NOTIFICATIONS
    getNotifications: (params = {}, options) => {
      const search = new URLSearchParams()
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && String(value).trim() !== '') {
          search.set(key, String(value).trim())
        }
      }
      const queryString = search.toString()
      return apiRequest(`/notifications${queryString ? `?${queryString}` : ''}`, options)
    },
    markNotificationRead: (id, payload, options) =>
      apiRequest(`/notifications/${encodeURIComponent(id)}`, {
        ...options,
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),

    // RECOMMENDATIONS
    getMatchRecommendations: (params = {}, options) => {
      const search = new URLSearchParams()
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && String(value).trim() !== '') {
          search.set(key, String(value).trim())
        }
      }
      const queryString = search.toString()
      return apiRequest(`/recommendations/matches${queryString ? `?${queryString}` : ''}`, options)
    },
    getDeliveryRecommendations: (params = {}, options) => {
      const search = new URLSearchParams()
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && String(value).trim() !== '') {
          search.set(key, String(value).trim())
        }
      }
      const queryString = search.toString()
      return apiRequest(`/recommendations/deliveries${queryString ? `?${queryString}` : ''}`, options)
    },

    // SNS EXTERNAL NOTIFICATION PREFERENCES (Phase 16)
    getNotificationPreferences: (options) =>
      apiRequest('/notifications/preferences', options),
    updateNotificationPreferences: (payload, options) =>
      apiRequest('/notifications/preferences', {
        ...options,
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    subscribeExternalNotifications: (payload, options) =>
      apiRequest('/notifications/subscriptions', {
        ...options,
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    unsubscribeExternalNotifications: (options) =>
      apiRequest('/notifications/subscriptions', {
        ...options,
        method: 'DELETE',
      }),

    // IMPACT ANALYTICS (Phase 17)
    getImpactAnalytics: (params = {}, options) => {
      const search = new URLSearchParams()
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && String(value).trim() !== '') {
          search.set(key, String(value).trim())
        }
      }
      const queryString = search.toString()
      return apiRequest(`/analytics/impact${queryString ? `?${queryString}` : ''}`, options)
    },
    setAuthTokenProvider: (provider) => {
      tokenProvider = typeof provider === 'function' ? provider : null
    },
    setUnauthorizedHandler: (handler) => {
      unauthorizedHandler = typeof handler === 'function' ? handler : null
    },
  }
}

const defaultClient = createApiClient({
  baseUrl: import.meta.env?.VITE_API_BASE_URL,
})

export const {
  setAuthTokenProvider,
  setUnauthorizedHandler,
  getHealth,
  getNeeds,
  createNeed,
  updateNeed,
  closeNeed,
  getStock,
  createStock,
  updateStock,
  getClaims,
  createClaim,
  updateClaim,
  cancelClaim,
  getShortageInsights,
  getActivity,
  getNotifications,
  markNotificationRead,
  getMatchRecommendations,
  getDeliveryRecommendations,
  getNotificationPreferences,
  updateNotificationPreferences,
  subscribeExternalNotifications,
  unsubscribeExternalNotifications,
  getImpactAnalytics,
} = defaultClient
