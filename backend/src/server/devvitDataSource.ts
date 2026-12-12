import {reddit} from '@devvit/web/server'
import {
  type CommentsResult,
  DataSourceError,
  DEFAULT_COMMENTS_LIMIT,
  type ImageResult,
  type ListPostsRequest,
  type ListPostsResult,
  MAX_COMMENTS_LIMIT,
  MAX_LIMIT,
  normalizePostId,
  type ProtoPost,
  type RedditDataSource,
} from './dataSource.ts'
import {fetchImage} from './imageProxy.ts'
import {
  type DevvitPostLike,
  flattenDevvitComments,
  mapDevvitPost,
} from './mapPost.ts'

/**
 * Reddit data via the Devvit SDK (`@devvit/web/server` -> `@devvit/reddit`).
 *
 * IMPORTANT: this only works inside Reddit's Devvit runtime, where the
 * platform injects app credentials and request context. It cannot serve a
 * gRPC port on a developer machine. Its reachable transports are:
 *  1. Devvit external endpoints (HTTP) -> local gRPC bridge (see
 *     docs/ARCHITECTURE.md), and
 *  2. in-post webview calls.
 * Locally-run gRPC serving uses `localRedditDataSource.ts` instead.
 *
 * Field/method names verified against @devvit/reddit@0.15.4 type defs:
 * `reddit.getSubredditByName`, `reddit.getHotPosts/getNewPosts/getTopPosts/
 * getControversialPosts({subredditName, limit, after, timeframe})`,
 * `reddit.getPostById`, `post.comments.all()`, `comment.replies.all()`,
 * Listing's `all()` / `hasNext` / `next` cursor.
 */
export class DevvitDataSource implements RedditDataSource {
  readonly name = 'devvit'

  async listPosts(req: ListPostsRequest): Promise<ListPostsResult> {
    const subredditName = req.subreddit.trim() || 'popular'
    const limit = clamp(req.limit, 25, MAX_LIMIT)
    const listing = listingFor(subredditName, req)
    const posts = (await listing.all()).slice(0, limit)
    let after = ''
    try {
      const cursor = (listing as unknown as {next?: string}).next
      if (posts.length >= limit && cursor) after = `t3_${cursor}`
    } catch {
      after = ''
    }
    return {
      posts: posts.map(p => mapDevvitPost(p as unknown as DevvitPostLike)),
      after,
    }
  }

  async getPost(id: string): Promise<ProtoPost> {
    const postId = normalizePostId(id)
    try {
      const post = await reddit.getPostById(`t3_${postId}` as never)
      return mapDevvitPost(post as unknown as DevvitPostLike)
    } catch (err) {
      throw wrapErr(err, postId)
    }
  }

  async getComments(
    postId: string,
    _sort: string,
    limit: number,
  ): Promise<CommentsResult> {
    const id = normalizePostId(postId)
    let post
    try {
      post = await reddit.getPostById(`t3_${id}` as never)
    } catch (err) {
      throw wrapErr(err, id)
    }
    // Sorting of a post's comment tree is not exposed per-listing in the
    // current SDK; Reddit returns its default (best) order. The sort
    // parameter is accepted for forward compatibility.
    const top = await post.comments.all()
    let flat = await flattenDevvitComments(top as unknown as Iterable<never>)
    const cap = clamp(limit, DEFAULT_COMMENTS_LIMIT, MAX_COMMENTS_LIMIT)
    if (flat.length > cap) flat = flat.slice(0, cap)
    return {
      post: mapDevvitPost(post as unknown as DevvitPostLike),
      comments: flat,
    }
  }

  async fetchImage(url: string, maxBytes: number): Promise<ImageResult> {
    return fetchImage(url, maxBytes, 'reddit-tui-grpc/0.1 (devvit-backend)')
  }
}

function listingFor(subredditName: string, req: ListPostsRequest) {
  const limit = clamp(req.limit, 25, MAX_LIMIT)
  const after = req.after.startsWith('t3_')
    ? req.after.slice(3)
    : req.after || undefined
  const base = {
    subredditName,
    limit,
    after,
    timeframe: req.timeframe || undefined,
  }
  switch (req.sort) {
    case 'new':
      return reddit.getNewPosts(base)
    case 'top':
      return reddit.getTopPosts({
        ...base,
        timeframe: (req.timeframe || 'all') as never,
      })
    case 'controversial':
      return reddit.getControversialPosts({
        ...base,
        timeframe: (req.timeframe || 'all') as never,
      })
    case 'rising':
      // Rising has no dedicated listing in the current SDK; fall back to hot.
      return reddit.getHotPosts(base)
    default: // hot, best
      return reddit.getHotPosts(base)
  }
}

function clamp(v: number, fallback: number, max: number): number {
  if (!Number.isFinite(v) || v <= 0) return fallback
  return Math.min(Math.floor(v), max)
}

function wrapErr(err: unknown, id: string): DataSourceError {
  const msg = err instanceof Error ? err.message : String(err)
  if (/not found|no such|does not exist/i.test(msg)) {
    return new DataSourceError('NOT_FOUND', `post not found: ${id}`)
  }
  return new DataSourceError('UNAVAILABLE', `reddit request failed: ${msg}`)
}
