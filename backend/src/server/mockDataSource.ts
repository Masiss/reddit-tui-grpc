import type {
  CommentsResult,
  ImageResult,
  ListPostsRequest,
  ListPostsResult,
  ProtoPost,
  RedditDataSource,
} from './dataSource.ts'

export const MOCK_POST: ProtoPost = {
  id: 'abc123',
  title: 'Mock post',
  author: 'alice',
  subreddit: 'test',
  body: 'hello world',
  url: 'https://www.reddit.com/r/test/comments/abc123/mock/',
  permalink: '/r/test/comments/abc123/mock/',
  score: 42,
  num_comments: 2,
  created_utc: 1700000000,
  image_url: 'https://i.redd.it/abc123.jpg',
  thumbnail_url: '',
  hint: 'image',
  is_self: false,
  nsfw: false,
  stickied: false,
}

export class MockDataSource implements RedditDataSource {
  readonly name = 'mock'
  lastListReq: ListPostsRequest | undefined
  async listPosts(req: ListPostsRequest): Promise<ListPostsResult> {
    this.lastListReq = req
    return {posts: [MOCK_POST], after: 't3_abc123'}
  }
  async getPost(): Promise<ProtoPost> {
    return MOCK_POST
  }
  async getComments(): Promise<CommentsResult> {
    return {
      post: MOCK_POST,
      comments: [
        {
          id: 'c1',
          author: 'bob',
          body: 'top',
          score: 5,
          depth: 0,
          created_utc: 1700000100,
          stickied: false,
        },
        {
          id: 'c2',
          author: 'carol',
          body: 'nested',
          score: 1,
          depth: 1,
          created_utc: 1700000200,
          stickied: false,
        },
      ],
    }
  }
  async login(creds: {
    username: string
    password: string
    clientId: string
    clientSecret: string
  }): Promise<{username: string; expiresAtUnix: number}> {
    if (
      !creds.username ||
      !creds.password ||
      !creds.clientId ||
      !creds.clientSecret
    ) {
      throw new Error('missing credentials')
    }
    this.mockUser = creds.username
    return {username: creds.username, expiresAtUnix: 4102444800}
  }
  async beginLogin(creds: {
    clientId: string
    clientSecret: string
  }): Promise<{authUrl: string; state: string; expiresAtUnix: number}> {
    if (!creds.clientId) throw new Error('missing client_id')
    this.pendingState = 'mock-state'
    return {
      authUrl: `https://www.reddit.com/api/v1/authorize?state=mock-state`,
      state: 'mock-state',
      expiresAtUnix: 4102444800,
    }
  }
  async pollLogin(state: string): Promise<{
    done: boolean
    success: boolean
    username: string
    error: string
  }> {
    if (state !== this.pendingState) throw new Error('unknown state')
    this.pendingState = undefined
    this.mockUser = 'oauthuser'
    return {done: true, success: true, username: 'oauthuser', error: ''}
  }
  private pendingState: string | undefined
  async logout(): Promise<{wasAuthenticated: boolean}> {
    const was = this.mockUser !== undefined
    this.mockUser = undefined
    return {wasAuthenticated: was}
  }
  authStatus(): {authenticated: boolean; username: string} {
    return {
      authenticated: this.mockUser !== undefined,
      username: this.mockUser ?? '',
    }
  }
  private mockUser: string | undefined
  async fetchImage(): Promise<ImageResult> {
    return {
      data: Buffer.from('fake-image-bytes'),
      mimeType: 'image/jpeg',
      finalUrl: 'https://i.redd.it/abc123.jpg',
    }
  }
}
