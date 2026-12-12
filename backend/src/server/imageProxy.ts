import {
  DataSourceError,
  DEFAULT_IMAGE_MAX_BYTES,
  type ImageResult,
} from './dataSource.ts'

/**
 * Shared image fetch for both data sources.
 *
 * Reddit CDN hosts serve post media; direct download by the frontend is
 * preferred (less traffic through gRPC), this proxy is the fallback and
 * doubles as test/dev fixture. Hosts are allowlisted so GetImage cannot
 * be abused as an open proxy / SSRF oracle.
 */
const ALLOWED_HOSTS = new Set([
  'i.redd.it',
  'v.redd.it',
  'preview.redd.it',
  'external-preview.redd.it',
  'styles.redditmedia.com',
])

export function assertImageUrlAllowed(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new DataSourceError('INVALID_ARGUMENT', `invalid image url: ${raw}`)
  }
  if (url.protocol !== 'https:') {
    throw new DataSourceError('INVALID_ARGUMENT', 'image url must be https')
  }
  if (!ALLOWED_HOSTS.has(url.hostname)) {
    throw new DataSourceError(
      'INVALID_ARGUMENT',
      `image host not allowed: ${url.hostname}`,
    )
  }
  return url
}

export async function fetchImage(
  rawUrl: string,
  maxBytes: number,
  userAgent: string,
): Promise<ImageResult> {
  const url = assertImageUrlAllowed(rawUrl)
  const cap = maxBytes > 0 ? maxBytes : DEFAULT_IMAGE_MAX_BYTES
  let rsp: Response
  try {
    rsp = await fetch(url, {
      headers: {'User-Agent': userAgent},
      redirect: 'follow',
    })
  } catch (err) {
    throw new DataSourceError(
      'UNAVAILABLE',
      `image fetch failed: ${err instanceof Error ? err.message : err}`,
    )
  }
  if (rsp.status === 404) {
    throw new DataSourceError('NOT_FOUND', `image not found: ${url.hostname}`)
  }
  if (!rsp.ok) {
    throw new DataSourceError(
      'UNAVAILABLE',
      `image fetch returned HTTP ${rsp.status}`,
    )
  }
  // Read with a hard cap instead of trusting Content-Length.
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = rsp.body?.getReader()
  if (!reader)
    throw new DataSourceError('UNAVAILABLE', 'empty image response body')
  for (;;) {
    const {done, value} = await reader.read()
    if (done) break
    total += value.length
    if (total > cap) {
      await reader.cancel()
      throw new DataSourceError(
        'INVALID_ARGUMENT',
        `image exceeds ${cap} byte cap`,
      )
    }
    chunks.push(value)
  }
  return {
    data: Buffer.concat(chunks),
    mimeType:
      rsp.headers.get('content-type')?.split(';')[0]?.trim() ||
      'application/octet-stream',
    finalUrl: rsp.url || url.toString(),
  }
}
