import type {RedditDataSource} from './dataSource.ts'
import {
  devvitExternalBaseUrl,
  ExternalDevvitDataSource,
} from './externalDataSource.ts'
import {LocalRedditDataSource} from './localRedditDataSource.ts'

/**
 * Pick the data source. `devvit` is dynamically imported so that merely
 * loading this module outside the Devvit runtime (local gRPC serving,
 * unit tests) never touches `@devvit/web/server` context machinery.
 */
export async function createDataSource(
  kind: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RedditDataSource> {
  if (kind === 'devvit') {
    const {DevvitDataSource} = await import('./devvitDataSource.ts')
    return new DevvitDataSource()
  }
  if (kind === 'devvit-external') {
    return new ExternalDevvitDataSource({
      baseUrl: devvitExternalBaseUrl(env),
      token: env.DEVVIT_MANAGED_TOKEN || '',
      userAgent:
        env.REDDIT_USER_AGENT ||
        'reddit-tui-grpc/0.1 (devvit-external bridge; set REDDIT_USER_AGENT)',
    })
  }
  if (kind !== 'reddit-json' && kind !== '') {
    throw new Error(
      `unknown DATA_SOURCE "${kind}" (expected "devvit-external", "reddit-json" or "devvit")`,
    )
  }
  // Legacy fallback: direct Reddit Data API via prefs/apps OAuth.
  // Reddit closed self-service registration of new apps in Nov 2025,
  // so this only works for accounts with an already-approved app.
  // The supported path is devvit-external -> Devvit app.
  return new LocalRedditDataSource({
    clientId: env.REDDIT_CLIENT_ID || undefined,
    clientSecret: env.REDDIT_CLIENT_SECRET || undefined,
    username: env.REDDIT_USERNAME || undefined,
    password: env.REDDIT_PASSWORD || undefined,
    baseUrl: env.REDDIT_BASE_URL || undefined,
    refreshToken: env.REDDIT_REFRESH_TOKEN || undefined,
    authPort: env.REDDIT_AUTH_PORT ? Number(env.REDDIT_AUTH_PORT) : undefined,
    userAgent:
      env.REDDIT_USER_AGENT ||
      'reddit-tui-grpc/0.1 (local backend; set REDDIT_USER_AGENT)',
  })
}
