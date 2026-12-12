import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {mapJsonPost} from './localRedditDataSource.ts'
import {
  deriveImageUrl,
  flattenDevvitComments,
  mapDevvitPost,
} from './mapPost.ts'

describe('deriveImageUrl', () => {
  it('uses direct image URL', () => {
    assert.equal(
      deriveImageUrl({url: 'https://i.redd.it/abc.jpg'}),
      'https://i.redd.it/abc.jpg',
    )
  })
  it('rejects plain link posts', () => {
    assert.equal(deriveImageUrl({url: 'https://example.com/article'}), '')
  })
  it('uses first gallery item', () => {
    assert.equal(
      deriveImageUrl({
        url: 'https://reddit.com/r/x/g/1',
        gallery: [{url: 'https://i.redd.it/g1.png'}],
      }),
      'https://i.redd.it/g1.png',
    )
  })
})

describe('mapDevvitPost', () => {
  it('maps fields and strips t3_ prefix', () => {
    const p = mapDevvitPost(
      {
        id: 't3_abc',
        title: 'T',
        authorName: 'alice',
        subredditName: 'test',
        body: 'hello',
        url: 'https://www.reddit.com/r/test/comments/abc/t/',
        permalink: '/r/test/comments/abc/t/',
        score: 42,
        numberOfComments: 7,
        createdAt: new Date('2024-01-02T03:04:05Z'),
        nsfw: false,
        stickied: true,
      } as never,
      'self',
    )
    assert.equal(p.id, 'abc')
    assert.equal(p.score, 42)
    assert.equal(
      p.created_utc,
      Math.floor(Date.parse('2024-01-02T03:04:05Z') / 1000),
    )
    assert.equal(p.image_url, '')
    assert.equal(p.is_self, true)
  })
})

describe('flattenDevvitComments', () => {
  it('flattens depth-first with depth', async () => {
    const leaf = {
      id: 't1_c3',
      authorName: 'carol',
      body: 'nested',
      score: 1,
      createdAt: new Date(0),
    } as never
    const reply = {
      id: 't1_c2',
      authorName: 'bob',
      body: 'reply',
      score: 2,
      createdAt: new Date(0),
      replies: {all: async () => [leaf]},
    } as never
    const top = {
      id: 't1_c1',
      authorName: 'alice',
      body: 'top',
      score: 3,
      createdAt: new Date(0),
      replies: {all: async () => [reply]},
    } as never
    const flat = await flattenDevvitComments([top])
    assert.deepEqual(
      flat.map(c => [c.id, c.depth]),
      [
        ['c1', 0],
        ['c2', 1],
        ['c3', 2],
      ],
    )
  })
})

describe('mapJsonPost', () => {
  it('unescapes preview URL for image posts', () => {
    const p = mapJsonPost({
      id: 'x1',
      title: 'pic',
      author: 'a',
      subreddit: 'pics',
      url: 'https://i.redd.it/x1.jpg',
      permalink: '/r/pics/comments/x1/pic/',
      score: 9,
      num_comments: 2,
      created_utc: 1700000000,
      post_hint: 'image',
      is_self: false,
      preview: {
        images: [
          {
            source: {
              url: 'https://preview.redd.it/x1.jpg?width=1080&amp;format=pjpg',
            },
          },
        ],
      },
    } as never)
    assert.equal(p.image_url, 'https://i.redd.it/x1.jpg')
    assert.equal(p.hint, 'image')
  })
})
