import {
  type AuthStatus,
  type CommentsResult,
  DataSourceError,
  type ImageResult,
  type ListPostsRequest,
  type ListPostsResult,
  type ProtoPost,
  type RedditDataSource,
} from './dataSource.ts'
import {fetchImage} from './imageProxy.ts'

/**
 * Primary data source: the local gRPC backend forwards every request
 * to the deployed Devvit app's external endpoints over HTTPS with a
 * managed token. Reddit authentication happens inside Reddit's
 * Devvit runtime (see devvitDataSource.ts on the app side) — this
 * process never calls the Reddit Data API and needs no prefs/apps
 * OAuth client at all.
 *
 * Endpoints (declared in devvit.json, handled by
 * externalEndpoints.ts inside the app):
 *   GET /external/v1/posts?subreddit=&sort=&after=&limit=&timeframe=
 *   GET /external/v1/post?id=
 *   GET /external/v1/comments?post_id=&sort=&limit=
 * Responses are the exact proto message shapes as JSON.
 *
 * Images are the one exception: they are fetched directly from the
 * Reddit CDN by this process (frontend normally does the same), so
 * no image bytes travel through the 5 req/s-limit external route.
 */
export class ExternalDevvitDataSource implements RedditDataSource {
  readonly name = 'devvit-external'

  private readonly opts: {baseUrl: string; token: string; userAgent: string}

  constructor(opts: {baseUrl: string; token: string; userAgent: string}) {
    this.opts = opts
  }

  authStatus(): AuthStatus {
    // No Reddit user identity exists in this mode; "authenticated"
    // means a managed token is configured for the Devvit app.
    return {authenticated: Boolean(this.opts.token), username: ''}
  }

  async listPosts(req: ListPostsRequest): Promise<ListPostsResult> {
    const q = new URLSearchParams({
      subreddit: req.subreddit,
      sort: req.sort,
      after: req.after,
      limit: String(req.limit),
      timeframe: req.timeframe,
    })
    return this.getJson<ListPostsResult>(`/external/v1/posts?${q}`)
  }

  async getPost(id: string): Promise<ProtoPost> {
    const r = await this.getJson<{post: ProtoPost}>(
      `/external/v1/post?id=${encodeURIComponent(id)}`,
    )
    return r.post
  }

  async getComments(
    postId: string,
    sort: string,
    limit: number,
  ): Promise<CommentsResult> {
    const q = new URLSearchParams({
      post_id: postId,
      sort,
      limit: String(limit),
    })
    return this.getJson<CommentsResult>(`/external/v1/comments?${q}`)
  }

  async fetchImage(url: string, maxBytes: number): Promise<ImageResult> {
    return fetchImage(url, maxBytes, this.opts.userAgent)
  }

  private async getJson<T>(path: string): Promise<T> {
    if (!this.opts.token) {
      throw new DataSourceError(
        'UNAVAILABLE',
        'devvit-external: DEVVIT_MANAGED_TOKEN is not configured (create one in the Developer Portal and set it in backend/.env)',
      )
    }
    let rsp: Response
    try {
      rsp = await fetch(`${this.opts.baseUrl}${path}`, {
        headers: {
          Authorization: `Bearer ${this.opts.token}`,
          Accept: 'application/json',
          'User-Agent': this.opts.userAgent,
        },
      })
    } catch (err) {
      throw new DataSourceError(
        'UNAVAILABLE',
        `cannot reach Devvit app at ${this.opts.baseUrl}: ${err instanceof Error ? err.message : err}`,
      )
    }
    const serverError = async (): Promise<string> => {
      try {
        const body = (await rsp.clone().json()) as {error?: string}
        return body.error || `HTTP ${rsp.status}`
      } catch {
        return `HTTP ${rsp.status}`
      }
    }
    if (rsp.status === 404) {
      throw new DataSourceError('NOT_FOUND', await serverError())
    }
    if (rsp.status === 400) {
      throw new DataSourceError('INVALID_ARGUMENT', await serverError())
    }
    if (rsp.status === 401 || rsp.status === 403) {
      throw new DataSourceError(
        'UNAVAILABLE',
        `Devvit managed token rejected (HTTP ${rsp.status}; check DEVVIT_MANAGED_TOKEN and endpoint scopes)`,
      )
    }
    if (rsp.status === 429) {
      throw new DataSourceError(
        'UNAVAILABLE',
        'Devvit external endpoints rate limit (5 req/s) - retry shortly',
      )
    }
    if (!rsp.ok) {
      throw new DataSourceError(
        'UNAVAILABLE',
        `Devvit app returned HTTP ${rsp.status}: ${await serverError()}`,
      )
    }
    try {
      return (await rsp.json()) as T
    } catch {
      throw new DataSourceError(
        'UNAVAILABLE',
        'Devvit app returned invalid JSON',
      )
    }
  }
}

/**
 * Base URL of the deployed app's external endpoints.
 * Preferred: DEVVIT_EXTERNAL_BASE_URL (full URL, no trailing path).
 * Otherwise constructed as
 * https://<app-slug>-<subreddit-id>-external.devvit.net
 * from DEVVIT_APP_SLUG / DEVVIT_SUBREDDIT_ID (a leading t5_ is stripped).
 */
export function devvitExternalBaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const direct = env.DEVVIT_EXTERNAL_BASE_URL?.trim()
  if (direct) return direct.replace(/\/+$/, '')
  const slug = env.DEVVIT_APP_SLUG?.trim()
  const sub = env.DEVVIT_SUBREDDIT_ID?.trim().replace(/^t5_/, '')
  if (!slug || !sub) return ''
  return `https://${slug}-${sub}-external.devvit.net`
}
