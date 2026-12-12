/**
 * Data-source contract shared by every backend transport:
 *  - the gRPC server (`grpcServer.ts`) used by the Go TUI, and
 *  - the Devvit external endpoints (`externalEndpoints.ts`) used when the
 *    app itself runs inside Reddit's sandbox.
 *
 * Two implementations exist:
 *  - `devvitDataSource.ts`  - `@devvit/web/server` `reddit` client.
 *    Only works inside the Devvit runtime (context + app credentials are
 *    injected by Reddit). See docs/ARCHITECTURE.md.
 *  - `localRedditDataSource.ts` - Reddit JSON API (+ optional OAuth
 *    password grant). Works on a developer machine / VPS next to the TUI.
 *
 * Shapes mirror `proto/reddit/v1/reddit.proto` exactly (snake_case wire
 * names) so transports can pass objects through with minimal mapping.
 */

export type SortName =
  | 'hot'
  | 'new'
  | 'top'
  | 'controversial'
  | 'rising'
  | 'best'

export interface ProtoPost {
  id: string
  title: string
  author: string
  subreddit: string
  body: string
  url: string
  permalink: string
  score: number
  num_comments: number
  created_utc: number
  image_url: string
  thumbnail_url: string
  hint: string
  is_self: boolean
  nsfw: boolean
  stickied: boolean
}

export interface ProtoComment {
  id: string
  author: string
  body: string
  score: number
  /** 0 = top level. Comments are returned depth-first pre-order. */
  depth: number
  created_utc: number
  stickied: boolean
}

export interface ListPostsRequest {
  subreddit: string
  sort: SortName
  /** Reddit listing cursor, '' = first page. */
  after: string
  limit: number
  timeframe: string
}

export interface ListPostsResult {
  posts: ProtoPost[]
  after: string
}

export interface CommentsResult {
  post: ProtoPost
  comments: ProtoComment[]
}

export interface ImageResult {
  data: Buffer
  mimeType: string
  finalUrl: string
}

/** Error carrying the HTTP/gRPC status the transport should surface. */
export class DataSourceError extends Error {
  readonly status: 'NOT_FOUND' | 'INVALID_ARGUMENT' | 'UNAVAILABLE' | 'INTERNAL'
  constructor(status: DataSourceError['status'], message: string) {
    super(message)
    this.status = status
  }
}

export interface RedditCredentials {
  username: string
  password: string
  clientId: string
  clientSecret: string
}

export interface AuthStatus {
  authenticated: boolean
  username: string
}

export interface RedditDataSource {
  readonly name: string
  listPosts(req: ListPostsRequest): Promise<ListPostsResult>
  getPost(id: string): Promise<ProtoPost>
  getComments(
    postId: string,
    sort: SortName,
    limit: number,
  ): Promise<CommentsResult>
  fetchImage(url: string, maxBytes: number): Promise<ImageResult>
  /**
   * Optional interactive login (reddit-json mode only): validate the
   * credentials against Reddit's OAuth password grant and adopt them.
   * The password is used only for that exchange and must never be
   * logged or returned. See LocalRedditDataSource.login.
   */
  login?(creds: RedditCredentials): Promise<{
    username: string
    expiresAtUnix: number
  }>
  beginLogin?(creds: {
    clientId: string
    clientSecret: string
  }): Promise<{authUrl: string; state: string; expiresAtUnix: number}>
  pollLogin?(state: string): Promise<{
    done: boolean
    success: boolean
    username: string
    error: string
  }>
  logout?(): Promise<{wasAuthenticated: boolean}>
  authStatus?(): AuthStatus
}

export const SORTS: readonly SortName[] = [
  'hot',
  'new',
  'top',
  'controversial',
  'rising',
  'best',
]

export function normalizeSort(sort: string | undefined): SortName {
  const s = (sort ?? '').toLowerCase()
  return (SORTS as readonly string[]).includes(s) ? (s as SortName) : 'hot'
}

/** "t3_abc" and "abc" are both accepted; everything else is invalid. */
export function normalizePostId(raw: string): string {
  const id = raw.trim().replace(/^t3_/, '')
  if (!/^[a-z0-9]+$/i.test(id)) {
    throw new DataSourceError('INVALID_ARGUMENT', `invalid post id: ${raw}`)
  }
  return id
}

export const DEFAULT_LIMIT = 25
export const MAX_LIMIT = 100
export const DEFAULT_COMMENTS_LIMIT = 200
export const MAX_COMMENTS_LIMIT = 1000
export const DEFAULT_IMAGE_MAX_BYTES = 10 * 1024 * 1024

/** Extract bare post id from a Reddit permalink/URL (legacy compat). */
export function idFromUrl(raw: string): string {
  const m = raw.match(/comments\/([a-z0-9]+)/i)
  return m?.[1] ?? raw
}
