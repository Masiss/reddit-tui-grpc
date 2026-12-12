import {randomBytes} from 'node:crypto'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import {
  type AuthStatus,
  type CommentsResult,
  DataSourceError,
  DEFAULT_LIMIT,
  type ImageResult,
  type ListPostsRequest,
  type ListPostsResult,
  MAX_COMMENTS_LIMIT,
  MAX_LIMIT,
  normalizePostId,
  type ProtoComment,
  type ProtoPost,
  type RedditCredentials,
  type RedditDataSource,
  type SortName,
} from './dataSource.ts'
import {fetchImage} from './imageProxy.ts'
import {deriveImageUrl} from './mapPost.ts'

/**
 * Reddit JSON API data source for running the gRPC backend next to the
 * TUI on a developer machine / VPS, where the Devvit sandbox (and thus
 * `@devvit/web/server`) is unreachable. See docs/ARCHITECTURE.md.
 *
 * Auth: unauthenticated .json works for light personal use but is
 * rate-limited and increasingly blocked; prefer a script-app OAuth
 * password grant via env (REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET /
 * REDDIT_USERNAME / REDDIT_PASSWORD). Always send a descriptive
 * User-Agent (REDDIT_USER_AGENT).
 */
interface RedditThing<T> {
  kind: string
  data: T
}
interface ListingData<T> {
  after: string | null
  children: Array<RedditThing<T>>
}

interface JsonPost {
  id: string
  title: string
  author: string
  subreddit: string
  selftext?: string
  url: string
  permalink: string
  score: number
  num_comments: number
  created_utc: number
  thumbnail?: string
  post_hint?: string
  is_self?: boolean
  over_18?: boolean
  stickied?: boolean
  preview?: {images?: Array<{source?: {url?: string}}>}
  gallery_data?: {items?: Array<{media_id?: string}>}
  media_metadata?: Record<string, {s?: {u?: string}}>
  secure_media?: {reddit_video?: {fallback_url?: string}}
}

interface JsonComment {
  id: string
  author?: string
  body?: string
  body_html?: string
  score: number
  created_utc: number
  stickied?: boolean
  replies?: {data: ListingData<JsonComment>} | string
}

export class LocalRedditDataSource implements RedditDataSource {
  readonly name = 'reddit-json'
  private token: {value: string; expiresAt: number} | null = null
  private pendingLogin: {
    state: string
    clientId: string
    clientSecret: string
    redirectUri: string
    server: Server
    serverClosed: boolean
    expiresAt: number
    result?: {username: string}
    error?: string
  } | null = null

  private readonly opts: {
    clientId?: string
    clientSecret?: string
    username?: string
    password?: string
    refreshToken?: string
    userAgent: string
    baseUrl?: string
    /** Loopback port for the OAuth redirect callback (default 8765). */
    authPort?: number
  }

  constructor(opts: LocalRedditDataSource['opts']) {
    this.opts = opts
  }

  authStatus(): AuthStatus {
    const {clientId, clientSecret, username, password, refreshToken} = this.opts
    const viaRefresh = Boolean(clientId && refreshToken)
    const viaPassword = Boolean(
      clientId && clientSecret && username && password,
    )
    return {
      authenticated: viaRefresh || viaPassword,
      username: username ?? '',
    }
  }

  /**
   * Password-grant login (script apps; NOT usable with 2FA accounts -
   * Reddit rejects it). Credentials are kept in memory only: nothing
   * is written to disk, and a backend restart requires logging in
   * again. The password is never logged or returned. It cannot be
   * stored hashed either: Reddit must receive the real password on
   * every token renewal, so a one-way hash would be unusable.
   */
  async login(
    creds: RedditCredentials,
  ): Promise<{username: string; expiresAtUnix: number}> {
    if (
      !creds.username ||
      !creds.password ||
      !creds.clientId ||
      !creds.clientSecret
    ) {
      throw new DataSourceError(
        'INVALID_ARGUMENT',
        'username, password, client_id and client_secret are all required',
      )
    }
    const backup = {...this.opts}
    this.opts.clientId = creds.clientId
    this.opts.clientSecret = creds.clientSecret
    this.opts.username = creds.username
    this.opts.password = creds.password
    this.opts.refreshToken = undefined
    this.token = null
    try {
      const token = await this.fetchToken()
      return {
        username: creds.username,
        expiresAtUnix: Math.floor(token.expiresAt / 1000),
      }
    } catch (err) {
      this.opts.clientId = backup.clientId
      this.opts.clientSecret = backup.clientSecret
      this.opts.username = backup.username
      this.opts.password = backup.password
      this.opts.refreshToken = backup.refreshToken
      this.token = null
      throw err
    }
  }

  /**
   * Browser OAuth login (authorization-code flow). Works for 2FA
   * accounts because the user authenticates on reddit.com itself.
   * Starts a loopback listener for the redirect callback, exchanges
   * the returned code for an access+refresh token pair, and keeps
   * the refresh token in memory only (never persisted, never a
   * password). Installed apps need only a client_id (no secret).
   */
  async beginLogin(creds: {
    clientId: string
    clientSecret: string
  }): Promise<{authUrl: string; state: string; expiresAtUnix: number}> {
    if (!creds.clientId) {
      throw new DataSourceError(
        'INVALID_ARGUMENT',
        'client_id is required (create an installed app at reddit.com/prefs/apps)',
      )
    }
    this.cancelPendingLogin()
    const state = randomBytes(16).toString('hex')
    const port = this.opts.authPort ?? 8765
    const redirectUri = `http://127.0.0.1:${port}/auth/callback`
    const server = createServer((req, res) => {
      void this.handleAuthCallback(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', err =>
        reject(
          new DataSourceError(
            'UNAVAILABLE',
            `could not listen on 127.0.0.1:${port} for OAuth callback (port in use?): ${err.message}`,
          ),
        ),
      )
      server.listen(port, '127.0.0.1', () => resolve())
    })
    const expiresAt = Date.now() + 5 * 60_000
    this.pendingLogin = {
      state,
      clientId: creds.clientId,
      clientSecret: creds.clientSecret,
      redirectUri,
      server,
      serverClosed: false,
      expiresAt,
    }
    const timer = setTimeout(() => {
      if (this.pendingLogin?.state === state) this.cancelPendingLogin()
    }, 5 * 60_000)
    timer.unref?.()
    const params = new URLSearchParams({
      client_id: creds.clientId,
      response_type: 'code',
      state,
      redirect_uri: redirectUri,
      duration: 'permanent',
      scope: 'identity read mysubreddits',
    })
    return {
      authUrl: `https://www.reddit.com/api/v1/authorize?${params}`,
      state,
      expiresAtUnix: Math.floor(expiresAt / 1000),
    }
  }

  async pollLogin(state: string): Promise<{
    done: boolean
    success: boolean
    username: string
    error: string
  }> {
    const p = this.pendingLogin
    if (!p || p.state !== state) {
      throw new DataSourceError(
        'INVALID_ARGUMENT',
        'unknown login state (login expired or was restarted)',
      )
    }
    if (p.result) {
      const username = p.result.username
      this.pendingLogin = null
      return {done: true, success: true, username, error: ''}
    }
    if (p.error) {
      const error = p.error
      this.pendingLogin = null
      return {done: true, success: false, username: '', error}
    }
    if (Date.now() > p.expiresAt) {
      this.cancelPendingLogin()
      return {
        done: true,
        success: false,
        username: '',
        error: 'login timed out waiting for browser approval',
      }
    }
    return {done: false, success: false, username: '', error: ''}
  }

  private cancelPendingLogin(): void {
    const p = this.pendingLogin
    this.pendingLogin = null
    if (p && !p.serverClosed) {
      p.serverClosed = true
      try {
        p.server.close()
      } catch {
        /* best effort */
      }
    }
  }

  private closePendingServer(p: NonNullable<typeof this.pendingLogin>): void {
    if (!p.serverClosed) {
      p.serverClosed = true
      try {
        p.server.close()
      } catch {
        /* best effort */
      }
    }
  }

  private async handleAuthCallback(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const reply = (code: number, text: string) => {
      res.writeHead(code, {'Content-Type': 'text/html; charset=utf-8'})
      res.end(
        `<!doctype html><title>reddit-tui login</title><p>${text}</p><script>setTimeout(()=>window.close(),1500)</script>`,
      )
    }
    const p = this.pendingLogin
    if (!p || p.serverClosed) {
      reply(404, 'No login in progress. Return to the terminal.')
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/auth/callback') {
      reply(404, 'not found')
      return
    }
    const errParam = url.searchParams.get('error')
    if (errParam) {
      p.error = `Reddit authorization failed: ${errParam}`
      reply(400, 'Login failed - return to the terminal.')
      this.closePendingServer(p)
      return
    }
    const code = url.searchParams.get('code')
    if (!code || url.searchParams.get('state') !== p.state) {
      reply(400, 'Invalid login state - return to the terminal and retry.')
      return
    }
    try {
      const tokens = await this.exchangeCode(p, code)
      const username = await this.fetchUsername(tokens.accessToken)
      this.opts.clientId = p.clientId
      this.opts.clientSecret = p.clientSecret || undefined
      this.opts.refreshToken = tokens.refreshToken
      this.opts.username = username
      this.opts.password = undefined
      this.token = {
        value: tokens.accessToken,
        expiresAt: Date.now() + tokens.expiresIn * 1000,
      }
      p.result = {username}
      reply(
        200,
        'Login complete - you can close this tab and return to the terminal.',
      )
    } catch (err) {
      p.error = err instanceof Error ? err.message : String(err)
      reply(502, 'Login failed - see the terminal for details.')
    }
    this.closePendingServer(p)
  }

  private async exchangeCode(
    p: NonNullable<typeof this.pendingLogin>,
    code: string,
  ): Promise<{accessToken: string; refreshToken: string; expiresIn: number}> {
    const basic = Buffer.from(`${p.clientId}:${p.clientSecret}`).toString(
      'base64',
    )
    const rsp = await fetch('https://www.reddit.com/api/v1/access_token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': this.opts.userAgent,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: p.redirectUri,
      }),
    }).catch(err => {
      throw new DataSourceError(
        'UNAVAILABLE',
        `token exchange failed: ${err instanceof Error ? err.message : err}`,
      )
    })
    if (!rsp.ok) {
      throw new DataSourceError(
        'UNAVAILABLE',
        `token exchange rejected by Reddit (HTTP ${rsp.status})`,
      )
    }
    const json = (await rsp.json()) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
    }
    if (!json.access_token || !json.refresh_token) {
      throw new DataSourceError(
        'UNAVAILABLE',
        'Reddit did not return an access+refresh token pair',
      )
    }
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresIn: json.expires_in ?? 3600,
    }
  }

  private async fetchUsername(accessToken: string): Promise<string> {
    const rsp = await fetch('https://oauth.reddit.com/api/v1/me', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': this.opts.userAgent,
      },
    }).catch(err => {
      throw new DataSourceError(
        'UNAVAILABLE',
        `fetching username failed: ${err instanceof Error ? err.message : err}`,
      )
    })
    if (!rsp.ok) {
      throw new DataSourceError(
        'UNAVAILABLE',
        `fetching username rejected by Reddit (HTTP ${rsp.status})`,
      )
    }
    const json = (await rsp.json()) as {name?: string}
    if (!json.name) {
      throw new DataSourceError(
        'UNAVAILABLE',
        'Reddit /me response had no username',
      )
    }
    return json.name
  }

  async logout(): Promise<{wasAuthenticated: boolean}> {
    const wasAuthenticated = this.authStatus().authenticated
    this.cancelPendingLogin()
    this.opts.clientId = undefined
    this.opts.clientSecret = undefined
    this.opts.username = undefined
    this.opts.password = undefined
    this.opts.refreshToken = undefined
    this.token = null
    return {wasAuthenticated}
  }

  async listPosts(req: ListPostsRequest): Promise<ListPostsResult> {
    const sub = (req.subreddit.trim() || 'popular').replace(/^r\//i, '')
    if (!/^[\w+]+$/i.test(sub)) {
      throw new DataSourceError(
        'INVALID_ARGUMENT',
        `invalid subreddit: ${req.subreddit}`,
      )
    }
    const limit = clamp(req.limit, DEFAULT_LIMIT, MAX_LIMIT)
    const path = `/r/${sub}/${req.sort === 'best' ? 'best' : req.sort}.json`
    const query = new URLSearchParams({limit: String(limit), raw_json: '1'})
    if (req.after) query.set('after', req.after)
    if ((req.sort === 'top' || req.sort === 'controversial') && req.timeframe) {
      query.set('t', req.timeframe)
    }
    const raw = await this.getJson<{data: ListingData<JsonPost>}>(
      `${path}?${query}`,
    )
    const listing = raw.data
    const posts = listing.children.map(c => mapJsonPost(c.data))
    return {posts, after: listing.after ?? ''}
  }

  async getPost(id: string): Promise<ProtoPost> {
    const {post} = await this.getComments(id, 'hot', 1)
    return post
  }

  async getComments(
    postId: string,
    sort: SortName,
    limit: number,
  ): Promise<CommentsResult> {
    const id = normalizePostId(postId)
    const cap = clamp(limit, 200, MAX_COMMENTS_LIMIT)
    const query = new URLSearchParams({
      raw_json: '1',
      sort: sort === 'rising' || sort === 'best' ? 'hot' : sort,
      limit: String(cap),
      depth: '10',
    })
    const payload = await this.getJson<
      Array<{data: ListingData<JsonPost>} | {data: ListingData<JsonComment>}>
    >(`/comments/${id}.json?${query}`, {notFoundId: id})
    const postThing = payload[0]?.data.children[0] as
      | RedditThing<JsonPost>
      | undefined
    if (!postThing)
      throw new DataSourceError('NOT_FOUND', `post not found: ${id}`)
    const post = mapJsonPost(postThing.data)
    const flat: ProtoComment[] = []
    const walk = (
      list: ListingData<JsonComment> | undefined,
      depth: number,
    ): void => {
      if (!list) return
      for (const child of list.children) {
        if (child.kind === 'more') continue
        const c = child.data
        flat.push({
          id: c.id,
          author: c.author ?? '[deleted]',
          body: c.body ?? '',
          score: c.score ?? 0,
          depth,
          created_utc: Math.floor(c.created_utc ?? 0),
          stickied: c.stickied ?? false,
        })
        if (flat.length >= cap) return
        if (depth < 10 && c.replies && typeof c.replies !== 'string') {
          walk(c.replies.data, depth + 1)
        }
      }
    }
    walk(payload[1]?.data as ListingData<JsonComment> | undefined, 0)
    return {post, comments: flat.slice(0, cap)}
  }

  async fetchImage(url: string, maxBytes: number): Promise<ImageResult> {
    return fetchImage(url, maxBytes, this.opts.userAgent)
  }

  private async getJson<T>(
    path: string,
    opts?: {notFoundId?: string},
  ): Promise<T> {
    const base = this.opts.baseUrl ?? 'https://www.reddit.com'
    const url = `${base}${path}`
    const headers: Record<string, string> = {'User-Agent': this.opts.userAgent}
    const token = await this.accessToken()
    if (token) headers.Authorization = `Bearer ${token}`
    let rsp: Response
    try {
      rsp = await fetch(url, {headers})
    } catch (err) {
      throw new DataSourceError(
        'UNAVAILABLE',
        `reddit request failed: ${err instanceof Error ? err.message : err}`,
      )
    }
    if (rsp.status === 404) {
      throw new DataSourceError(
        'NOT_FOUND',
        opts?.notFoundId
          ? `post not found: ${opts.notFoundId}`
          : `not found: ${path}`,
      )
    }
    if (rsp.status === 403 || rsp.status === 429) {
      throw new DataSourceError(
        'UNAVAILABLE',
        `reddit returned HTTP ${rsp.status} (rate-limited/blocked; configure OAuth credentials)`,
      )
    }
    if (!rsp.ok) {
      throw new DataSourceError(
        'UNAVAILABLE',
        `reddit returned HTTP ${rsp.status}`,
      )
    }
    return (await rsp.json()) as T
  }

  private async accessToken(): Promise<string | null> {
    if (!this.authStatus().authenticated) return null
    if (this.token && this.token.expiresAt > Date.now() + 30_000)
      return this.token.value
    try {
      return (await this.fetchToken()).value
    } catch {
      return null
    }
  }

  private async fetchToken(): Promise<{value: string; expiresAt: number}> {
    const {clientId, clientSecret, username, password, refreshToken} = this.opts
    const useRefresh = Boolean(refreshToken)
    if (
      !clientId ||
      (!useRefresh && !(clientSecret && username && password)) ||
      (useRefresh && !refreshToken)
    ) {
      throw new DataSourceError(
        'UNAVAILABLE',
        'not logged in (run: reddit-tui login)',
      )
    }
    const basic = Buffer.from(`${clientId}:${clientSecret ?? ''}`).toString(
      'base64',
    )
    const body = useRefresh
      ? new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken as string,
        })
      : new URLSearchParams({
          grant_type: 'password',
          username: username as string,
          password: password as string,
        })
    let rsp: Response
    try {
      rsp = await fetch('https://www.reddit.com/api/v1/access_token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': this.opts.userAgent,
        },
        body,
      })
    } catch (err) {
      throw new DataSourceError(
        'UNAVAILABLE',
        `Reddit token request failed: ${err instanceof Error ? err.message : err}`,
      )
    }
    if (!rsp.ok) {
      throw new DataSourceError(
        'UNAVAILABLE',
        useRefresh
          ? `Reddit rejected the refresh token (HTTP ${rsp.status}; run: reddit-tui login again)`
          : `Reddit rejected the credentials (HTTP ${rsp.status}; check client_id/client_secret/username/password - accounts with 2FA cannot use the password grant, use the browser login instead)`,
      )
    }
    const json = (await rsp.json()) as {
      access_token?: string
      expires_in?: number
    }
    if (!json.access_token) {
      throw new DataSourceError(
        'UNAVAILABLE',
        'Reddit token response had no access_token',
      )
    }
    this.token = {
      value: json.access_token,
      expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    }
    return this.token
  }
}

export function mapJsonPost(p: JsonPost): ProtoPost {
  const thumb =
    p.thumbnail && !['self', 'default', 'nsfw'].includes(p.thumbnail)
      ? p.thumbnail
      : ''
  let imageUrl = ''
  const galleryFirst = p.gallery_data?.items?.[0]?.media_id
  if (galleryFirst) {
    const meta = p.media_metadata?.[galleryFirst]?.s?.u
    imageUrl = unescapeHtml(meta ?? `https://i.redd.it/${galleryFirst}`)
  } else {
    const preview = p.preview?.images?.[0]?.source?.url
    const fallback = p.secure_media?.reddit_video?.fallback_url
    imageUrl = deriveImageUrl({
      url: p.url ?? '',
      hint: p.post_hint,
      secureMedia: fallback
        ? {redditVideo: {fallbackUrl: fallback}}
        : undefined,
    })
    if (
      !imageUrl &&
      preview &&
      (p.post_hint === 'image' || /\.(png|jpe?g|gif|webp)/i.test(p.url ?? ''))
    ) {
      imageUrl = unescapeHtml(preview)
    }
  }
  return {
    id: p.id,
    title: p.title ?? '',
    author: p.author ?? '',
    subreddit: p.subreddit ?? '',
    body: p.selftext ?? '',
    url: p.url ?? '',
    permalink: p.permalink ?? '',
    score: p.score ?? 0,
    num_comments: p.num_comments ?? 0,
    created_utc: Math.floor(p.created_utc ?? 0),
    image_url: imageUrl,
    thumbnail_url: thumb,
    hint: p.post_hint ?? '',
    is_self: p.is_self ?? false,
    nsfw: p.over_18 ?? false,
    stickied: p.stickied ?? false,
  }
}

function unescapeHtml(s: string): string {
  return s.replace(/&amp;/g, '&')
}

function clamp(v: number, fallback: number, max: number): number {
  if (!Number.isFinite(v) || v <= 0) return fallback
  return Math.min(Math.floor(v), max)
}
