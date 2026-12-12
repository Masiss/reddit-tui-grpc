import {existsSync} from 'node:fs'
import * as path from 'node:path'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import {
  DataSourceError,
  idFromUrl,
  normalizeSort,
  type RedditDataSource,
} from './dataSource.ts'

/**
 * gRPC transport for the Go TUI frontend. This is the ONLY transport the
 * frontend uses; the Devvit app is never dialed directly by the TUI
 * (it cannot be: Devvit servers have no public gRPC endpoint - see
 * docs/ARCHITECTURE.md). When deployed inside Reddit, the same
 * data-source contract is exposed over HTTPS by `externalEndpoints.ts`
 * and a local bridge forwards gRPC -> external endpoint.
 */

export interface GrpcServerOptions {
  /** Shared-secret token required in `x-backend-token` metadata. */
  authToken?: string
  /** Override proto file path (tests); default searched upward from cwd. */
  protoPath?: string
}

export function findProtoPath(explicit?: string): string {
  const candidates = [
    explicit,
    process.env.REDDIT_PROTO_PATH,
    path.resolve(process.cwd(), '../proto/reddit/v1/reddit.proto'),
    path.resolve(process.cwd(), 'proto/reddit/v1/reddit.proto'),
    path.resolve(process.cwd(), '../../proto/reddit/v1/reddit.proto'),
  ].filter((p): p is string => Boolean(p))
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  throw new Error(
    `reddit.proto not found (looked in: ${candidates.join(', ')}); set REDDIT_PROTO_PATH`,
  )
}

type Handler = (
  call: grpc.ServerUnaryCall<never, never>,
  cb: grpc.sendUnaryData<unknown>,
) => void

export function createRedditGrpcServer(
  ds: RedditDataSource,
  opts: GrpcServerOptions = {},
): grpc.Server {
  const protoPath = findProtoPath(opts.protoPath)
  const pkg = protoLoader.loadSync(protoPath, {
    keepCase: true,
    longs: Number,
    enums: String,
    defaults: true,
    oneofs: true,
  }) as unknown as Record<
    string,
    grpc.ServiceDefinition<Record<string, Handler>>
  >
  const service = pkg['reddit.v1.RedditService']
  if (!service)
    throw new Error('proto file does not define reddit.v1.RedditService')

  const guard =
    (fn: Handler): Handler =>
    (call, cb) => {
      if (opts.authToken) {
        const provided = call.metadata.get('x-backend-token')[0]
        if (provided !== opts.authToken) {
          cb(
            {
              code: grpc.status.UNAUTHENTICATED,
              message: 'missing/invalid x-backend-token',
            },
            null,
          )
          return
        }
      }
      fn(call, cb)
    }

  const wrap =
    (fn: (req: never) => Promise<unknown>): Handler =>
    (call, cb) => {
      fn(call.request as never).then(
        res => cb(null, res),
        err => cb(toStatus(err), null),
      )
    }

  const impl: Record<string, Handler> = {
    GetHomePosts: guard(
      wrap(
        async (req: {
          sort?: string
          after?: string
          limit?: number
          timeframe?: string
        }) => {
          const r = await ds.listPosts({
            subreddit: '',
            sort: normalizeSort(req.sort),
            after: req.after ?? '',
            limit: req.limit ?? 0,
            timeframe: req.timeframe ?? '',
          })
          return {posts: r.posts, after: r.after}
        },
      ),
    ),
    GetSubredditPosts: guard(
      wrap(
        async (req: {
          subreddit?: string
          sort?: string
          after?: string
          limit?: number
          timeframe?: string
        }) => {
          const r = await ds.listPosts({
            subreddit: req.subreddit ?? '',
            sort: normalizeSort(req.sort),
            after: req.after ?? '',
            limit: req.limit ?? 0,
            timeframe: req.timeframe ?? '',
          })
          return {posts: r.posts, after: r.after}
        },
      ),
    ),
    GetPost: guard(
      wrap(async (req: {id?: string}) => ({
        post: await ds.getPost(req.id ?? ''),
      })),
    ),
    GetComments: guard(
      wrap(
        async (req: {
          post_id?: string
          post_url?: string
          sort?: string
          limit?: number
        }) => {
          const id = req.post_id || idFromUrl(req.post_url ?? '')
          const r = await ds.getComments(
            id,
            normalizeSort(req.sort),
            req.limit ?? 0,
          )
          return {post: r.post, comments: r.comments}
        },
      ),
    ),
    GetImage: guard(
      wrap(async (req: {url?: string; max_bytes?: number}) => {
        const img = await ds.fetchImage(req.url ?? '', req.max_bytes ?? 0)
        return {
          data: img.data,
          mime_type: img.mimeType,
          final_url: img.finalUrl,
        }
      }),
    ),
    Health: guard(
      wrap(async () => {
        const auth = ds.authStatus?.() ?? {authenticated: false, username: ''}
        return {
          status: 'ok',
          data_source: ds.name,
          version: '0.1.0',
          authenticated: auth.authenticated,
          username: auth.username,
        }
      }),
    ),
    Login: guard(
      wrap(
        async (req: {
          username?: string
          password?: string
          client_id?: string
          client_secret?: string
        }) => {
          if (!ds.login) {
            throw new DataSourceError(
              'UNAVAILABLE',
              'login is not available in this data-source mode (Devvit modes authenticate via the platform / managed token)',
            )
          }
          const r = await ds.login({
            username: req.username ?? '',
            password: req.password ?? '',
            clientId: req.client_id ?? '',
            clientSecret: req.client_secret ?? '',
          })
          return {username: r.username, expires_at_unix: r.expiresAtUnix}
        },
      ),
    ),
    BeginLogin: guard(
      wrap(async (req: {client_id?: string; client_secret?: string}) => {
        if (!ds.beginLogin) {
          throw new DataSourceError(
            'UNAVAILABLE',
            'browser login is not available in this data-source mode (Devvit modes need no login)',
          )
        }
        const r = await ds.beginLogin({
          clientId: req.client_id ?? '',
          clientSecret: req.client_secret ?? '',
        })
        return {
          auth_url: r.authUrl,
          state: r.state,
          expires_at_unix: r.expiresAtUnix,
        }
      }),
    ),
    PollLogin: guard(
      wrap(async (req: {state?: string}) => {
        if (!ds.pollLogin) {
          throw new DataSourceError(
            'UNAVAILABLE',
            'browser login is not available in this data-source mode (Devvit modes need no login)',
          )
        }
        const r = await ds.pollLogin(req.state ?? '')
        return {
          done: r.done,
          success: r.success,
          username: r.username,
          error: r.error,
        }
      }),
    ),
    Logout: guard(
      wrap(async () => {
        if (!ds.logout) {
          throw new DataSourceError(
            'UNAVAILABLE',
            'logout is not available in this data-source mode',
          )
        }
        const r = await ds.logout()
        return {was_authenticated: r.wasAuthenticated}
      }),
    ),
  }

  const server = new grpc.Server()
  server.addService(
    service,
    impl as unknown as grpc.UntypedServiceImplementation,
  )
  return server
}

function toStatus(err: unknown): {code: grpc.status; message: string} {
  if (err instanceof DataSourceError) {
    const code =
      err.status === 'NOT_FOUND'
        ? grpc.status.NOT_FOUND
        : err.status === 'INVALID_ARGUMENT'
          ? grpc.status.INVALID_ARGUMENT
          : err.status === 'UNAVAILABLE'
            ? grpc.status.UNAVAILABLE
            : grpc.status.INTERNAL
    return {code, message: err.message}
  }
  return {
    code: grpc.status.INTERNAL,
    message: err instanceof Error ? err.message : String(err),
  }
}
