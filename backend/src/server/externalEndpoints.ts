import type {IncomingMessage, ServerResponse} from 'node:http'
import {
  DataSourceError,
  idFromUrl,
  normalizeSort,
  type RedditDataSource,
} from './dataSource.ts'

/**
 * Devvit *external endpoints*: HTTPS JSON routes on the Devvit app that
 * an outside service may call (limited-access feature, managed tokens,
 * 5 req/s - see developers.reddit.com/docs/capabilities/server/
 * external-endpoints). This is how a *deployed* Devvit app can back the
 * local gRPC bridge:  TUI --gRPC--> bridge --HTTPS--> Devvit app.
 * The TUI never speaks to Devvit directly (no gRPC endpoint exists).
 *
 * Routes (all GET, JSON in the exact proto message shapes):
 *   /external/v1/health
 *   /external/v1/posts?subreddit=&sort=&after=&limit=&timeframe=
 *   /external/v1/post?id=
 *   /external/v1/comments?post_id=&sort=&limit=
 */
export function createExternalHandler(ds: RedditDataSource) {
  return async function handleExternal(
    reqMsg: IncomingMessage,
    rspMsg: ServerResponse,
  ): Promise<boolean> {
    const url = new URL(reqMsg.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/external/v1/')) return false
    if (reqMsg.method !== 'GET') {
      writeJson(405, {error: 'method not allowed'}, rspMsg)
      return true
    }
    try {
      const q = url.searchParams
      switch (url.pathname) {
        case '/external/v1/health':
          writeJson(
            200,
            {status: 'ok', data_source: ds.name, version: '0.1.0'},
            rspMsg,
          )
          break
        case '/external/v1/posts': {
          const r = await ds.listPosts({
            subreddit: q.get('subreddit') ?? '',
            sort: normalizeSort(q.get('sort') ?? undefined),
            after: q.get('after') ?? '',
            limit: Number(q.get('limit') ?? 0),
            timeframe: q.get('timeframe') ?? '',
          })
          writeJson(200, r, rspMsg)
          break
        }
        case '/external/v1/post': {
          const post = await ds.getPost(q.get('id') ?? '')
          writeJson(200, {post}, rspMsg)
          break
        }
        case '/external/v1/comments': {
          const id = q.get('post_id') || idFromUrl(q.get('post_url') ?? '')
          const r = await ds.getComments(
            id,
            normalizeSort(q.get('sort') ?? undefined),
            Number(q.get('limit') ?? 0),
          )
          writeJson(200, r, rspMsg)
          break
        }
        default:
          writeJson(404, {error: 'not found'}, rspMsg)
      }
    } catch (err) {
      if (err instanceof DataSourceError) {
        const status =
          err.status === 'NOT_FOUND'
            ? 404
            : err.status === 'INVALID_ARGUMENT'
              ? 400
              : 502
        writeJson(status, {error: err.message}, rspMsg)
      } else {
        writeJson(
          500,
          {error: err instanceof Error ? err.message : String(err)},
          rspMsg,
        )
      }
    }
    return true
  }
}

function writeJson(
  status: number,
  body: unknown,
  rspMsg: ServerResponse,
): void {
  const text = JSON.stringify(body)
  rspMsg.writeHead(status, {
    'Content-Length': Buffer.byteLength(text),
    'Content-Type': 'application/json',
  })
  rspMsg.end(text)
}
