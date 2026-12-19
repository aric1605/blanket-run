
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL

async function apiRequest(endpoint, options = {}) {
  if (!API_BASE_URL) {
    throw new Error(
      'API URL is not configured. Set VITE_API_BASE_URL in your frontend .env file.'
    )
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  })

  const data = await response.json().catch(() => null)

  if (!response.ok) {
    const error = new Error(
      data?.error?.message || `Request failed: ${response.status}`
    )

    error.status = response.status
    error.code = data?.error?.code

    throw error
  }

  return data
}

// NEEDS
export const getNeeds = () => apiRequest('/needs')

export const createNeed = (need) =>
  apiRequest('/needs', {
    method: 'POST',
    body: JSON.stringify(need),
  })

export const updateNeed = (id, updates) =>
  apiRequest(`/needs/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  })

// STOCK
export const getStock = () => apiRequest('/stock')

export const createStock = (stock) =>
  apiRequest('/stock', {
    method: 'POST',
    body: JSON.stringify(stock),
  })

export const updateStock = (id, updates) =>
  apiRequest(`/stock/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  })

// CLAIMS
export const getClaims = (volunteerName) => {
  const query = volunteerName
    ? `?volunteerName=${encodeURIComponent(volunteerName)}`
    : ''

  return apiRequest(`/claims${query}`)
}

export const createClaim = (claim) =>
  apiRequest('/claims', {
    method: 'POST',
    body: JSON.stringify(claim),
  })

export const updateClaim = (id, updates) =>
  apiRequest(`/claims/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  })
