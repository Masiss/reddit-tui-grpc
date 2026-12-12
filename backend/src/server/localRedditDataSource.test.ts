import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import {afterEach, beforeEach, describe, it} from 'node:test'
import {LocalRedditDataSource} from './localRedditDataSource.ts'

const realFetch = globalThis.fetch
const realCwd = process.cwd()
let tokenStatus = 200
let authorizationSeen: string | undefined
let lastGrant: string | undefined

function jsonRsp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  })
}

function stubFetch() {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url)
    if (u.includes('/api/v1/access_token')) {
      const body = String(init?.body ?? '')
      lastGrant = new URLSearchParams(body).get('grant_type') ?? undefined
      if (tokenStatus !== 200) return jsonRsp({error: 'invalid'}, tokenStatus)
      if (body.includes('grant_type=authorization_code')) {
        return jsonRsp({
          access_token: 'tok-oauth',
          refresh_token: 'ref-1',
          expires_in: 3600,
        })
      }
      if (body.includes('grant_type=refresh_token')) {
        assert.ok(body.includes('refresh_token=ref-1'))
        return jsonRsp({access_token: 'tok-refreshed', expires_in: 3600})
      }
      // password grant
      assert.ok(body.includes('username=testuser'))
      return jsonRsp({access_token: 'tok-pw', expires_in: 3600})
    }
    if (u.includes('/api/v1/me')) {
      return jsonRsp({name: 'oauthuser'})
    }
    authorizationSeen = (init?.headers as Record<string, string>)?.Authorization
    return jsonRsp({
      kind: 'Listing',
      data: {
        after: null,
        children: [
          {
            kind: 't3',
            data: {
              id: 'p1',
              title: 'Hello',
              author: 'alice',
              subreddit: 'test',
              url: 'https://www.reddit.com/r/test/comments/p1/hello/',
              permalink: '/r/test/comments/p1/hello/',
              score: 1,
              num_comments: 0,
              created_utc: 1700000000,
            },
          },
        ],
      },
    })
  }) as typeof fetch
}

async function freePort(): Promise<number> {
  const srv = net.createServer()
  await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve))
  const port = (srv.address() as net.AddressInfo).port
  await new Promise<void>(resolve => srv.close(() => resolve()))
  return port
}

describe('LocalRedditDataSource login (RAM-only, nothing persisted)', () => {
  let dir: string
  let ds: LocalRedditDataSource

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reddit-tui-login-'))
    process.chdir(dir)
    tokenStatus = 200
    authorizationSeen = undefined
    lastGrant = undefined
    stubFetch()
    ds = new LocalRedditDataSource({userAgent: 'reddit-tui-test/0.1'})
  })

  afterEach(async () => {
    await ds.logout().catch(() => undefined)
    globalThis.fetch = realFetch
    process.chdir(realCwd)
    fs.rmSync(dir, {recursive: true, force: true})
  })

  it('password login works in memory, persists nothing, logout clears', async () => {
    const r = await ds.login({
      username: 'testuser',
      password: 's3cret-password',
      clientId: 'cid',
      clientSecret: 'csecret',
    })
    assert.equal(r.username, 'testuser')
    assert.equal(lastGrant, 'password')
    assert.equal(ds.authStatus().authenticated, true)
    assert.deepEqual(
      fs.readdirSync(dir),
      [],
      'no credential file may be written',
    )

    const posts = await ds.listPosts({
      subreddit: 'test',
      sort: 'hot',
      after: '',
      limit: 1,
      timeframe: '',
    })
    assert.equal(posts.posts[0]?.id, 'p1')
    assert.equal(authorizationSeen, 'Bearer tok-pw')

    const out = await ds.logout()
    assert.equal(out.wasAuthenticated, true)
    assert.equal(ds.authStatus().authenticated, false)
  })

  it('failed password login suggests the browser flow for 2FA accounts', async () => {
    tokenStatus = 401
    await assert.rejects(
      ds.login({
        username: 'testuser',
        password: 'wrong',
        clientId: 'cid',
        clientSecret: 'csecret',
      }),
      /2FA/,
    )
    assert.equal(ds.authStatus().authenticated, false)
    assert.deepEqual(fs.readdirSync(dir), [])
  })

  it('browser OAuth flow: callback exchanges code, refresh renews token', async () => {
    const port = await freePort()
    const oauthDs = new LocalRedditDataSource({
      userAgent: 'reddit-tui-test/0.1',
      authPort: port,
    })
    ds = oauthDs
    const begin = await oauthDs.beginLogin({clientId: 'cid', clientSecret: ''})
    assert.ok(begin.authUrl.includes('state=' + begin.state))
    assert.ok(
      begin.authUrl.includes(
        encodeURIComponent(`http://127.0.0.1:${port}/auth/callback`),
      ),
    )

    const notDone = await oauthDs.pollLogin(begin.state)
    assert.equal(notDone.done, false)

    // Simulate Reddit redirecting the browser back to the loopback callback.
    const cb = await realFetch(
      `http://127.0.0.1:${port}/auth/callback?state=${begin.state}&code=code123`,
    )
    assert.equal(cb.status, 200)
    assert.equal(lastGrant, 'authorization_code')

    const done = await oauthDs.pollLogin(begin.state)
    assert.deepEqual(
      {done: done.done, success: done.success, username: done.username},
      {done: true, success: true, username: 'oauthuser'},
    )
    assert.deepEqual(oauthDs.authStatus(), {
      authenticated: true,
      username: 'oauthuser',
    })
    assert.deepEqual(fs.readdirSync(dir), [], 'still nothing persisted')

    // Expire the access token internally: next request must renew via
    // the refresh token (no password involved).
    const internal = oauthDs as unknown as {
      token: {value: string; expiresAt: number} | null
    }
    internal.token = {value: 'tok-oauth', expiresAt: Date.now() - 1000}
    await oauthDs.listPosts({
      subreddit: 'test',
      sort: 'hot',
      after: '',
      limit: 1,
      timeframe: '',
    })
    assert.equal(lastGrant, 'refresh_token')
    assert.equal(authorizationSeen, 'Bearer tok-refreshed')
  })

  it('pollLogin rejects unknown state', async () => {
    await assert.rejects(oauthPoll(), /unknown login state/)
    async function oauthPoll() {
      return ds.pollLogin('nope')
    }
  })
})
