import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createApiClient } from '../src/services/api.js'

function mockResponse(status, body, contentType = 'application/json') {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': contentType }),
    text: async () => raw,
  }
}

describe('frontend API service (createApiClient)', () => {
  it('strips trailing slashes and builds GET/POST/PATCH requests properly', async () => {
    const calls = []
    const client = createApiClient({
      baseUrl: 'https://example.execute-api.ap-south-1.amazonaws.com///',
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        if (options.method === 'POST') return mockResponse(201, { id: 'claim-123' })
        return mockResponse(200, { needs: [] })
      },
    })

    const needs = await client.getNeeds()
    assert.deepEqual(needs, { needs: [] })
    assert.equal(calls[0].url, 'https://example.execute-api.ap-south-1.amazonaws.com/needs')
    assert.equal(calls[0].options.headers['Content-Type'], undefined)

    const claim = await client.createClaim({
      needId: 'need-1',
      stockId: 'stock-1',
      volunteerName: 'Alex',
      quantity: 10,
    })
    assert.deepEqual(claim, { id: 'claim-123' })
    assert.equal(calls[1].url, 'https://example.execute-api.ap-south-1.amazonaws.com/claims')
    assert.equal(calls[1].options.method, 'POST')
    assert.equal(calls[1].options.headers['Content-Type'], 'application/json')
    assert.deepEqual(JSON.parse(calls[1].options.body), {
      needId: 'need-1',
      stockId: 'stock-1',
      volunteerName: 'Alex',
      quantity: 10,
    })

    await client.updateClaim('claim/with space', { status: 'PICKED_UP' })
    assert.equal(
      calls[2].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/claims/claim%2Fwith%20space'
    )
    assert.equal(calls[2].options.method, 'PATCH')

    await client.getClaims('  Alex Mercer  ')
    assert.equal(
      calls[3].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/claims?volunteerName=Alex%20Mercer'
    )

    await client.getClaims('   ')
    assert.equal(calls[4].url, 'https://example.execute-api.ap-south-1.amazonaws.com/claims')

    await client.updateNeed('need-1', { quantity: 50, urgency: 'LOW' })
    assert.equal(calls[5].url, 'https://example.execute-api.ap-south-1.amazonaws.com/needs/need-1')
    assert.equal(calls[5].options.method, 'PATCH')

    await client.updateStock('stock-1', { quantity: 40 })
    assert.equal(calls[6].url, 'https://example.execute-api.ap-south-1.amazonaws.com/stock/stock-1')
    assert.equal(calls[6].options.method, 'PATCH')

    await client.getHealth()
    assert.equal(calls[7].url, 'https://example.execute-api.ap-south-1.amazonaws.com/health')

    await client.cancelClaim('claim-1')
    assert.equal(calls[8].url, 'https://example.execute-api.ap-south-1.amazonaws.com/claims/claim-1')
    assert.equal(calls[8].options.method, 'PATCH')
    assert.deepEqual(JSON.parse(calls[8].options.body), { status: 'CANCELLED' })

    await client.closeNeed('need-1')
    assert.equal(calls[9].url, 'https://example.execute-api.ap-south-1.amazonaws.com/needs/need-1')
    assert.equal(calls[9].options.method, 'PATCH')
    assert.deepEqual(JSON.parse(calls[9].options.body), { isClosed: true })

    await client.getShortageInsights()
    assert.equal(calls[10].url, 'https://example.execute-api.ap-south-1.amazonaws.com/insights/shortages')

    await client.getShortageInsights(15)
    assert.equal(calls[11].url, 'https://example.execute-api.ap-south-1.amazonaws.com/insights/shortages?threshold=15')

    await client.getActivity({ eventType: 'CLAIM_CREATED', limit: 10, entityId: '' })
    assert.equal(
      calls[12].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/activity?eventType=CLAIM_CREATED&limit=10'
    )

    await client.getNotifications({
      recipientKey: 'ROLE:ALL_VOLUNTEERS',
      unreadOnly: 'true',
      limit: 5,
      cursor: '',
    })
    assert.equal(
      calls[13].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/notifications?recipientKey=ROLE%3AALL_VOLUNTEERS&unreadOnly=true&limit=5'
    )

    await client.markNotificationRead('notif-1', {
      recipientKey: 'ROLE:ALL_VOLUNTEERS',
      createdAt: '2026-12-19T12:00:00.000Z',
      isRead: true,
    })
    assert.equal(
      calls[14].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/notifications/notif-1'
    )
    assert.equal(calls[14].options.method, 'PATCH')
    assert.deepEqual(JSON.parse(calls[14].options.body), {
      recipientKey: 'ROLE:ALL_VOLUNTEERS',
      createdAt: '2026-12-19T12:00:00.000Z',
      isRead: true,
    })

    await client.getMatchRecommendations({ item: 'BLANKETS', needId: 'need-1' })
    assert.equal(
      calls[15].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/recommendations/matches?item=BLANKETS&needId=need-1'
    )

    await client.getDeliveryRecommendations({ item: 'FOOD', limit: 5, lat: 28.61, lng: 77.2 })
    assert.equal(
      calls[16].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/recommendations/deliveries?item=FOOD&limit=5&lat=28.61&lng=77.2'
    )

    await client.getNotificationPreferences()
    assert.equal(
      calls[17].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/notifications/preferences'
    )

    await client.updateNotificationPreferences({ emailEnabled: false, categories: ['URGENT_NEED'] })
    assert.equal(calls[18].options.method, 'PATCH')
    assert.equal(
      calls[18].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/notifications/preferences'
    )

    await client.subscribeExternalNotifications({ email: 'a@example.org', consentGiven: true })
    assert.equal(calls[19].options.method, 'POST')
    assert.equal(
      calls[19].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/notifications/subscriptions'
    )

    await client.unsubscribeExternalNotifications()
    assert.equal(calls[20].options.method, 'DELETE')
    assert.equal(
      calls[20].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/notifications/subscriptions'
    )

    await client.getImpactAnalytics({ item: 'BLANKETS', startDate: '2026-12-01', endDate: '' })
    assert.equal(
      calls[21].url,
      'https://example.execute-api.ap-south-1.amazonaws.com/analytics/impact?item=BLANKETS&startDate=2026-12-01'
    )
  })

  it('throws MISSING_API_URL when base URL is not configured', async () => {
    const client = createApiClient({ baseUrl: '' })
    await assert.rejects(
      () => client.getNeeds(),
      (err) => err.code === 'MISSING_API_URL'
    )
  })

  it('preserves backend error status, code, and message on non-2xx responses', async () => {
    const client = createApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async () =>
        mockResponse(409, {
          error: {
            code: 'INSUFFICIENT_STOCK',
            message: 'Not enough stock available.',
          },
        }),
    })

    await assert.rejects(
      () => client.createClaim({}),
      (err) =>
        err.status === 409 &&
        err.code === 'INSUFFICIENT_STOCK' &&
        err.message === 'Not enough stock available.'
    )
  })

  it('uses sensible fallback messages for non-JSON error responses', async () => {
    const client = createApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async () => mockResponse(500, 'Internal Server Error', 'text/plain'),
    })

    await assert.rejects(
      () => client.getStock(),
      (err) => err.status === 500 && err.code === 'HTTP_ERROR' && err.message.includes('Server error')
    )
  })

  it('throws INVALID_JSON_RESPONSE when a 2xx response contains invalid JSON', async () => {
    const client = createApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async () => mockResponse(200, '{not-json'),
    })

    await assert.rejects(
      () => client.getNeeds(),
      (err) => err.code === 'INVALID_JSON_RESPONSE' && err.status === 200
    )
  })

  it('wraps fetch rejections as NETWORK_ERROR while rethrowing AbortError', async () => {
    const netClient = createApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch')
      },
    })
    await assert.rejects(
      () => netClient.getNeeds(),
      (err) => err.code === 'NETWORK_ERROR' && err.isNetworkError === true
    )

    const abortError = new Error('Aborted')
    abortError.name = 'AbortError'
    const abortClient = createApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async () => {
        throw abortError
      },
    })
    await assert.rejects(
      () => abortClient.getNeeds(),
      (err) => err.name === 'AbortError'
    )
  })

  it('attaches Authorization Bearer token and invokes onUnauthorized on 401', async () => {
    let seenAuthHeader = null
    let unauthorizedCalled = false
    const client = createApiClient({
      baseUrl: 'https://api.example.com',
      getAccessToken: async () => 'test-access-token',
      onUnauthorized: () => {
        unauthorizedCalled = true
      },
      fetchImpl: async (_url, options) => {
        seenAuthHeader = options.headers.Authorization
        return mockResponse(401, {
          error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
        })
      },
    })

    await assert.rejects(
      () => client.getNeeds(),
      (err) => err.status === 401 && err.code === 'UNAUTHORIZED'
    )
    assert.equal(seenAuthHeader, 'Bearer test-access-token')
    assert.equal(unauthorizedCalled, true)
  })
})
