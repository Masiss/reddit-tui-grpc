import assert from 'node:assert/strict'
import {after, before, describe, it} from 'node:test'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import {createRedditGrpcServer, findProtoPath} from './grpcServer.ts'
import {MockDataSource} from './mockDataSource.ts'

const protoPath = findProtoPath(
  new URL('../../../../proto/reddit/v1/reddit.proto', import.meta.url).pathname,
)

function makeClient(port: number) {
  const def = protoLoader.loadSync(protoPath, {
    keepCase: true,
    longs: Number,
    enums: String,
    defaults: true,
  })
  const pkg = grpc.loadPackageDefinition(def) as unknown as {
    reddit: {
      v1: {
        RedditService: new (
          addr: string,
          creds: grpc.ChannelCredentials,
        ) => Record<
          string,
          (arg: unknown, cb: (e: unknown, r: never) => void) => void
        >
      }
    }
  }
  return new pkg.reddit.v1.RedditService(
    `127.0.0.1:${port}`,
    grpc.credentials.createInsecure(),
  )
}

function call(
  client: Record<
    string,
    (arg: unknown, cb: (e: unknown, r: never) => void) => void
  >,
  method: string,
  arg: unknown,
): Promise<never> {
  return new Promise((resolve, reject) => {
    client[method]?.(arg, (err: unknown, r: never) =>
      err ? reject(err) : resolve(r),
    )
  })
}

describe('RedditService over gRPC (mock data source)', () => {
  let server: grpc.Server
  let client: Record<
    string,
    (arg: unknown, cb: (e: unknown, r: never) => void) => void
  >

  before(async () => {
    server = createRedditGrpcServer(new MockDataSource(), {protoPath})
    const port = await new Promise<number>((resolve, reject) => {
      server.bindAsync(
        '127.0.0.1:0',
        grpc.ServerCredentials.createInsecure(),
        (err, p) => (err ? reject(err) : resolve(p)),
      )
    })
    client = makeClient(port)
  })

  after(() => server.tryShutdown(() => undefined))

  it('Health reports data source', async () => {
    const r = (await call(client, 'Health', {})) as unknown as {
      status: string
      data_source: string
    }
    assert.equal(r.status, 'ok')
    assert.equal(r.data_source, 'mock')
  })

  it('GetSubredditPosts forwards request and returns posts+after', async () => {
    const r = (await call(client, 'GetSubredditPosts', {
      subreddit: 'test',
      sort: 'new',
      limit: 5,
    })) as unknown as {
      posts: Array<{id: string; image_url: string}>
      after: string
    }
    assert.equal(r.after, 't3_abc123')
    assert.equal(r.posts[0]?.id, 'abc123')
    assert.equal(r.posts[0]?.image_url, 'https://i.redd.it/abc123.jpg')
  })

  it('GetComments returns flattened comments with depth', async () => {
    const r = (await call(client, 'GetComments', {
      post_id: 'abc123',
    })) as unknown as {
      post: {title: string}
      comments: Array<{id: string; depth: number}>
    }
    assert.equal(r.post.title, 'Mock post')
    assert.deepEqual(
      r.comments.map(c => c.depth),
      [0, 1],
    )
  })

  it('Login validates via data source and Logout clears it', async () => {
    const bad = await call(client, 'Login', {username: '', password: ''}).then(
      () => null,
      (e: unknown) => e,
    )
    assert.ok(bad, 'empty credentials must be rejected')
    const r = (await call(client, 'Login', {
      username: 'alice',
      password: 'pw',
      client_id: 'cid',
      client_secret: 'csecret',
    })) as unknown as {username: string; expires_at_unix: number}
    assert.equal(r.username, 'alice')
    assert.ok(r.expires_at_unix > 0)
    const out = (await call(client, 'Logout', {})) as unknown as {
      was_authenticated: boolean
    }
    assert.equal(out.was_authenticated, true)
  })

  it('BeginLogin/PollLogin drive the browser flow', async () => {
    const b = (await call(client, 'BeginLogin', {
      client_id: 'cid',
      client_secret: '',
    })) as unknown as {auth_url: string; state: string}
    assert.equal(b.state, 'mock-state')
    assert.ok(b.auth_url.includes('authorize'))
    const p = (await call(client, 'PollLogin', {
      state: b.state,
    })) as unknown as {done: boolean; success: boolean; username: string}
    assert.equal(p.done, true)
    assert.equal(p.success, true)
    assert.equal(p.username, 'oauthuser')
  })

  it('GetImage returns bytes', async () => {
    const r = (await call(client, 'GetImage', {
      url: 'https://i.redd.it/abc123.jpg',
    })) as unknown as {
      data: Buffer
      mime_type: string
    }
    assert.equal(Buffer.from(r.data).toString(), 'fake-image-bytes')
    assert.equal(r.mime_type, 'image/jpeg')
  })
})
