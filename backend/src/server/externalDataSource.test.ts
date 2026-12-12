import assert from 'node:assert/strict'
import {afterEach, beforeEach, describe, it} from 'node:test'
import {
  devvitExternalBaseUrl,
  ExternalDevvitDataSource,
} from './externalDataSource.ts'
import {createDataSource} from './factory.ts'

const realFetch = globalThis.fetch
let seenUrl = ''
let seenAuth = ''
let status = 200
let payload: unknown = {}

function stubFetch() {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    seenUrl = String(url)
    seenAuth = (init?.headers as Record<string, string>)?.Authorization ?? ''
    return new Response(JSON.stringify(payload), {
      status,
      headers: {'Content-Type': 'application/json'},
    })
  }) as typeof fetch
}

describe('ExternalDevvitDataSource (gRPC backend -> Devvit app)', () => {
  beforeEach(() => {
    status = 200
    seenUrl = ''
    seenAuth = ''
    stubFetch()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  function makeDs() {
    return new ExternalDevvitDataSource({
      baseUrl: 'https://myapp-t5abc-external.devvit.net',
      token: 'devvit_at_testtoken',
      userAgent: 'test/0.1',
    })
  }

  it('listPosts calls /external/v1/posts with bearer token', async () => {
    payload = {posts: [{id: 'p1', title: 'Hi'}], after: 't3_p1'}
    const r = await makeDs().listPosts({
      subreddit: 'test',
      sort: 'new',
      after: '',
      limit: 5,
      timeframe: '',
    })
    assert.equal(r.after, 't3_p1')
    assert.equal(r.posts[0]?.id, 'p1')
    assert.ok(
      seenUrl.startsWith(
        'https://myapp-t5abc-external.devvit.net/external/v1/posts?',
      ),
    )
    assert.ok(seenUrl.includes('subreddit=test'))
    assert.equal(seenAuth, 'Bearer devvit_at_testtoken')
  })

  it('getComments forwards post_id/sort/limit', async () => {
    payload = {post: {id: 'p1'}, comments: []}
    await makeDs().getComments('p1', 'top', 10)
    assert.ok(seenUrl.includes('/external/v1/comments?'))
    assert.ok(seenUrl.includes('post_id=p1'))
    assert.ok(seenUrl.includes('sort=top'))
  })

  it('maps 404 to NOT_FOUND with the app message', async () => {
    status = 404
    payload = {error: 'post not found: abc'}
    await assert.rejects(makeDs().getPost('abc'), /post not found: abc/)
  })

  it('maps 401 to a managed-token hint', async () => {
    status = 401
    payload = {error: 'unauthorized'}
    await assert.rejects(
      makeDs().listPosts({
        subreddit: '',
        sort: 'hot',
        after: '',
        limit: 1,
        timeframe: '',
      }),
      /managed token rejected/,
    )
  })

  it('maps 429 to the 5 req/s rate-limit hint', async () => {
    status = 429
    payload = {}
    await assert.rejects(makeDs().getPost('x'), /5 req\/s/)
  })

  it('missing token fails fast with configuration guidance', async () => {
    const ds = new ExternalDevvitDataSource({
      baseUrl: 'https://x.devvit.net',
      token: '',
      userAgent: 'test/0.1',
    })
    assert.equal(ds.authStatus().authenticated, false)
    await assert.rejects(
      ds.getPost('x'),
      /DEVVIT_MANAGED_TOKEN|DEVVIT_MANAGED_TOKEN/,
    )
  })

  it('factory builds devvit-external from env', async () => {
    const ds = await createDataSource('devvit-external', {
      DEVVIT_MANAGED_TOKEN: 'devvit_at_abc',
      DEVVIT_EXTERNAL_BASE_URL: 'https://example.devvit.net/',
    } as NodeJS.ProcessEnv)
    assert.equal(ds.name, 'devvit-external')
    assert.equal(ds.authStatus?.().authenticated, true)
  })
})

describe('devvitExternalBaseUrl', () => {
  it('prefers the direct override and trims trailing slash', () => {
    assert.equal(
      devvitExternalBaseUrl({
        DEVVIT_EXTERNAL_BASE_URL: 'https://x.devvit.net/',
      }),
      'https://x.devvit.net',
    )
  })
  it('constructs from slug + subreddit id, stripping t5_', () => {
    assert.equal(
      devvitExternalBaseUrl({
        DEVVIT_APP_SLUG: 'reddit-tui-backend',
        DEVVIT_SUBREDDIT_ID: 't5_abc123',
      }),
      'https://reddit-tui-backend-abc123-external.devvit.net',
    )
  })
  it('empty when unconfigured', () => {
    assert.equal(devvitExternalBaseUrl({}), '')
  })
})
