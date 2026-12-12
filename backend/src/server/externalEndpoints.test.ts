import assert from 'node:assert/strict'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {describe, it} from 'node:test'
import {createExternalHandler} from './externalEndpoints.ts'
import {MockDataSource} from './mockDataSource.ts'

function fakeReqRes(url: string) {
  const req = {url, method: 'GET'} as unknown as IncomingMessage
  let status = 0
  let body = ''
  const res = {
    writeHead(code: number) {
      status = code
    },
    end(chunk?: string) {
      body = chunk ?? ''
    },
  } as unknown as ServerResponse
  return {req, res, out: () => ({status, body: JSON.parse(body || '{}')})}
}

describe('external endpoints (Devvit HTTPS transport)', () => {
  const handle = createExternalHandler(new MockDataSource())

  it('serves /external/v1/posts', async () => {
    const {req, res, out} = fakeReqRes(
      '/external/v1/posts?subreddit=test&sort=new',
    )
    assert.equal(await handle(req, res), true)
    const {status, body} = out()
    assert.equal(status, 200)
    assert.equal(body.posts[0].id, 'abc123')
  })

  it('ignores non-external paths', async () => {
    const {req, res} = fakeReqRes('/api/counter')
    assert.equal(await handle(req, res), false)
  })

  it('serves /external/v1/comments by post_id from URL', async () => {
    const {req, res, out} = fakeReqRes(
      '/external/v1/comments?post_url=https://www.reddit.com/r/test/comments/abc123/x/',
    )
    assert.equal(await handle(req, res), true)
    assert.equal(out().body.comments.length, 2)
  })
})
