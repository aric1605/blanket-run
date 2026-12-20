import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createAuthClient } from '../src/services/auth.js'

function fakeJwt(payload) {
  const b64 = (obj) =>
    Buffer.from(JSON.stringify(obj), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(payload)}.sig`
}

function makeMemoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  }
}

describe('frontend Cognito PKCE auth client (Phase 15)', () => {
  it('supports DISABLED and REQUIRED modes and flags invalid modes', () => {
    assert.equal(createAuthClient({ authMode: '' }).mode, 'DISABLED')
    assert.equal(createAuthClient({ authMode: 'REQUIRED' }).isModeValid, true)
    const invalid = createAuthClient({ authMode: 'OPTIONAL' })
    assert.equal(invalid.mode, 'INVALID')
    assert.equal(invalid.isModeValid, false)
  })

  it('builds PKCE S256 login/signup URLs, validates state once, refreshes tokens, and builds logout URL', async () => {
    let now = 1000000
    const storage = makeMemoryStorage()
    const tokenRequests = []

    const access1 = fakeJwt({
      sub: 'user-123',
      token_use: 'access',
      'cognito:groups': ['VOLUNTEER'],
    })
    const access2 = fakeJwt({
      sub: 'user-123',
      token_use: 'access',
      'cognito:groups': ['VOLUNTEER'],
    })
    const id1 = fakeJwt({
      sub: 'user-123',
      name: 'Alex Volunteer',
      token_use: 'id',
    })

    const client = createAuthClient({
      authMode: 'REQUIRED',
      domain: 'blanket-run.auth.ap-south-1.amazoncognito.com',
      clientId: 'client-abc',
      redirectUri: 'http://localhost:5173',
      logoutUri: 'http://localhost:5173',
      storage,
      nowImpl: () => now,
      fetchImpl: async (url, options) => {
        tokenRequests.push({ url, body: options.body })
        if (options.body.includes('grant_type=refresh_token')) {
          return {
            ok: true,
            json: async () => ({
              access_token: access2,
              id_token: id1,
              expires_in: 3600,
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({
            access_token: access1,
            id_token: id1,
            refresh_token: 'refresh-xyz',
            expires_in: 120,
          }),
        }
      },
    })

    const loginUrl = new URL(await client.buildLoginUrl())
    assert.equal(loginUrl.pathname, '/login')
    assert.equal(loginUrl.searchParams.get('response_type'), 'code')
    assert.equal(loginUrl.searchParams.get('code_challenge_method'), 'S256')
    assert.ok(loginUrl.searchParams.get('code_challenge'))
    const state = loginUrl.searchParams.get('state')
    assert.ok(state)

    // Mismatched state is rejected and consumes stored verifier/state
    await assert.rejects(
      () => client.handleOAuthCallback('?code=abc&state=wrong-state'),
      /Invalid OAuth state/
    )

    // Replay after rejection also fails
    await assert.rejects(
      () => client.handleOAuthCallback(`?code=abc&state=${state}`),
      /Invalid OAuth state/
    )

    // Valid callback completes exchange
    const signupUrl = new URL(await client.buildSignupUrl())
    assert.equal(signupUrl.pathname, '/signup')
    const signupState = signupUrl.searchParams.get('state')
    const session = await client.handleOAuthCallback(`?code=good-code&state=${signupState}`)
    assert.equal(session.user.userId, 'user-123')
    assert.equal(session.user.displayName, 'Alex Volunteer')
    assert.deepEqual(session.user.roles, ['VOLUNTEER'])
    assert.equal(await client.getValidAccessToken(), access1)

    // Within 60s expiry buffer triggers refresh_token exchange
    now += 90 * 1000
    assert.equal(await client.getValidAccessToken(), access2)
    assert.ok(tokenRequests[1].body.includes('grant_type=refresh_token'))

    const logoutUrl = new URL(client.buildLogoutUrl())
    assert.equal(logoutUrl.pathname, '/logout')
    assert.equal(logoutUrl.searchParams.get('client_id'), 'client-abc')
  })

  it('deduplicates concurrent token refreshes and never restores a session cleared by logout', async () => {
    let now = 1000000
    let refreshCalls = 0
    let resolveDelayedRefresh
    const storage = makeMemoryStorage()

    const initialAccess = fakeJwt({ sub: 'u-1', token_use: 'access', 'cognito:groups': ['VOLUNTEER'] })
    const refreshedAccess = fakeJwt({ sub: 'u-1', token_use: 'access', 'cognito:groups': ['VOLUNTEER'] })
    const idToken = fakeJwt({ sub: 'u-1', name: 'Alex', token_use: 'id' })

    storage.setItem(
      'blanketRun_authSession',
      JSON.stringify({
        accessToken: initialAccess,
        refreshToken: 'refresh-1',
        expiresAt: now + 10000, // inside 60s refresh buffer
        user: { userId: 'u-1', displayName: 'Alex', roles: ['VOLUNTEER'] },
      })
    )

    const client = createAuthClient({
      authMode: 'REQUIRED',
      domain: 'blanket-run.auth.ap-south-1.amazoncognito.com',
      clientId: 'client-abc',
      redirectUri: 'http://localhost:5173',
      storage,
      nowImpl: () => now,
      fetchImpl: () => {
        refreshCalls += 1
        return new Promise((resolve) => {
          resolveDelayedRefresh = () =>
            resolve({
              ok: true,
              json: async () => ({
                access_token: refreshedAccess,
                id_token: idToken,
                expires_in: 3600,
              }),
            })
        })
      },
    })

    // Two concurrent requests trigger ONE refresh call.
    const p1 = client.getValidAccessToken()
    const p2 = client.getValidAccessToken()
    assert.equal(refreshCalls, 1)

    // User logs out while refresh is still in flight.
    client.clearSession()
    resolveDelayedRefresh()

    const [t1, t2] = await Promise.all([p1, p2])
    assert.equal(t1, null)
    assert.equal(t2, null)
    assert.equal(client.getSession(), null)
    assert.equal(storage.getItem('blanketRun_authSession'), null)
  })

  it('clears session safely when refresh fails', async () => {
    let now = 1000000
    const storage = makeMemoryStorage()
    storage.setItem(
      'blanketRun_authSession',
      JSON.stringify({
        accessToken: fakeJwt({ sub: 'u-1', token_use: 'access', 'cognito:groups': ['VOLUNTEER'] }),
        refreshToken: 'bad-refresh',
        expiresAt: now + 1000,
        user: { userId: 'u-1', displayName: 'Alex', roles: ['VOLUNTEER'] },
      })
    )

    const client = createAuthClient({
      authMode: 'REQUIRED',
      domain: 'blanket-run.auth.ap-south-1.amazoncognito.com',
      clientId: 'client-abc',
      redirectUri: 'http://localhost:5173',
      storage,
      nowImpl: () => now,
      fetchImpl: async () => ({ ok: false, status: 400 }),
    })

    const token = await client.getValidAccessToken()
    assert.equal(token, null)
    assert.equal(client.getSession(), null)
  })
})
