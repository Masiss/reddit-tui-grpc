import type {ProtoComment, ProtoPost} from './dataSource.ts'

/**
 * Structural views of the Devvit Reddit models (`@devvit/reddit`).
 * Keeping them structural makes the mapping unit-testable with plain
 * objects and immune to SDK-internal type churn. Verified against
 * @devvit/reddit@0.15.4 .d.ts (Post.d.ts / Comment.d.ts).
 */
export interface DevvitPostLike {
  id: string
  title: string
  authorName: string
  subredditName: string
  body?: string
  url: string
  permalink: string
  score: number
  numberOfComments: number
  createdAt: Date
  nsfw: boolean
  stickied: boolean
  thumbnail?: {url?: string} | string
  gallery?: ReadonlyArray<{url?: string; mediaId?: string}>
  secureMedia?: {redditVideo?: {fallbackUrl?: string}} | null
}

export interface DevvitCommentLike {
  id: string
  authorName?: string
  body: string
  score: number
  createdAt: Date
  stickied?: boolean
  replies?: {all(): Promise<DevvitCommentLike[]>}
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i

/** Derive a directly displayable image URL, or '' when the post has none. */
export function deriveImageUrl(post: {
  url: string
  hint?: string
  gallery?: ReadonlyArray<{url?: string}>
  secureMedia?: {redditVideo?: {fallbackUrl?: string}} | null
}): string {
  if (post.gallery && post.gallery.length > 0) {
    const first = post.gallery[0]?.url
    if (first) return first
  }
  if (post.secureMedia?.redditVideo?.fallbackUrl) {
    // Reddit-hosted video poster frame is the best still image we have;
    // animated/video playback in a TUI is out of scope.
    return post.secureMedia.redditVideo.fallbackUrl
  }
  const url = post.url ?? ''
  if (IMAGE_EXT.test(url)) return url
  if (/(^|\.)redd\.it\//.test(url) || /(^|\.)redd\.it\?/.test(url)) return url
  if (post.hint === 'image') return url
  return ''
}

export function mapDevvitPost(post: DevvitPostLike, hint = ''): ProtoPost {
  const thumb =
    typeof post.thumbnail === 'string'
      ? post.thumbnail
      : (post.thumbnail?.url ?? '')
  const url = post.url ?? ''
  return {
    id: post.id.replace(/^t3_/, ''),
    title: post.title ?? '',
    author: post.authorName ?? '',
    subreddit: post.subredditName ?? '',
    body: post.body ?? '',
    url,
    permalink: post.permalink ?? '',
    score: post.score ?? 0,
    num_comments: post.numberOfComments ?? 0,
    created_utc: Math.floor(post.createdAt.getTime() / 1000),
    image_url: deriveImageUrl({
      url,
      hint,
      gallery: post.gallery,
      secureMedia: post.secureMedia,
    }),
    thumbnail_url:
      thumb === 'self' || thumb === 'default' || thumb === 'nsfw' ? '' : thumb,
    hint,
    is_self: hint === 'self' || (post.body !== undefined && post.body !== ''),
    nsfw: post.nsfw ?? false,
    stickied: post.stickied ?? false,
  }
}

/** Depth-first flatten of a Devvit comment tree (replies are Listings). */
export async function flattenDevvitComments(
  comments: Iterable<DevvitCommentLike>,
  maxDepth = 10,
): Promise<ProtoComment[]> {
  const out: ProtoComment[] = []
  const walk = async (
    list: Iterable<DevvitCommentLike>,
    depth: number,
  ): Promise<void> => {
    for (const c of list) {
      out.push({
        id: c.id.replace(/^t1_/, ''),
        author: c.authorName ?? '[deleted]',
        body: c.body ?? '',
        score: c.score ?? 0,
        depth,
        created_utc: Math.floor(c.createdAt.getTime() / 1000),
        stickied: c.stickied ?? false,
      })
      if (depth < maxDepth && c.replies) {
        await walk(await c.replies.all(), depth + 1)
      }
    }
  }
  await walk(comments, 0)
  return out
}
