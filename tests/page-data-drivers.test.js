/**
 * ⭐ THE TWO DRIVERS AGREE — the same plan, run both ways.
 *
 * `EntityStore.fetch` runs a block's plan by dispatching; `EntityStore.resolve` runs the SAME plan
 * against the cache, and that is what a server-side render reads. So the property this file pins is
 * the one every prerendered page depends on:
 *
 *   **after a fetch, a resolve finds everything, and delivers the same values.**
 *
 * ⛔ Nothing else notices when it breaks. In the browser a disagreement is invisible: `BlockRenderer`
 * renders what `fetch` returned, so the block shows its data whether or not `resolve` could find it
 * again. It shows up only where a render has no second chance — the HTML a crawler, a link preview or
 * an agent reads — which is exactly the class of failure this rule was made for.
 *
 * ⚖️ Every case is its own control: `resolve` is asked BEFORE the fetch and must be `pending`, so
 * "ready afterwards" cannot pass by the plan asking for nothing.
 */
import { describe, it, expect, vi } from 'vitest'
import EntityStore from '../src/entity-store.js'
import DataStore from '../src/datastore.js'
import FetcherDispatcher from '../src/fetcher-dispatcher.js'

function makeHarness({ answer, config = {} } = {}) {
  const dataStore = new DataStore()
  const defaultFetcher = { resolve: vi.fn((req) => Promise.resolve(answer(req))) }
  const fetcher = new FetcherDispatcher({ foundation: null, dataStore, defaultFetcher })
  const website = {
    dataStore,
    fetcher,
    config,
    getActiveLocale: () => 'en',
    getDefaultLocale: () => 'en',
  }
  const entityStore = new EntityStore({ website })
  website.entityStore = entityStore
  return { entityStore, website, asked: defaultFetcher.resolve }
}

const declaring = (...keys) => ({ data: Object.fromEntries(keys.map((key) => [key, null])) })
const page = (over = {}) => ({ route: '/posts/:slug', fetch: null, parent: null, dynamicContext: null, ...over })
const block = (over, website) => ({ fetch: null, dynamicContext: null, page: page(), website, ...over })
const on = (slug) => ({ paramName: 'slug', paramValue: slug, params: { slug, path: slug, dir: '' } })

const POSTS = [
  { slug: 'a', title: 'A', n: 1 },
  { slug: 'b', title: 'B', n: 2 },
  { slug: 'c', title: 'C', n: 3 },
]
const LIST = { query: 'posts', as: 'posts' }
const list = page({ route: '/posts', fetch: LIST })

/** A fetcher that answers a list, a per-record file, and a question door. */
const answers = (req) => {
  if (req.ask) return { data: [{ $uuid: 'u1', $name: 'c', slug: 'c', title: 'C', body: 'Full' }], meta: { whole: true } }
  if (req.path === '/data/posts/c.json') return { data: { slug: 'c', title: 'C', body: 'Full' }, meta: { whole: true } }
  return { data: POSTS }
}

/**
 * Each case: the site's config, the block, and what its component declares. The assertion is the
 * same for all of them, which is the point — one rule, two drivers.
 */
const CASES = {
  'a plain list': {
    config: { queries: { posts: { schema: '@/post' } } },
    block: (w) => block({ page: page({ route: '/posts', fetch: LIST }) }, w),
    meta: declaring('posts'),
  },
  'a page the record plays no part in — `include`': {
    config: { queries: { posts: { schema: '@/post' } } },
    block: (w) => block({ page: page({ parent: list, dynamicContext: on('b') }), fetch: { ...LIST, current: 'include' } }, w),
    meta: declaring('posts'),
  },
  '`exclude` — the others, one longer then cut': {
    config: { queries: { posts: { schema: '@/post' } } },
    block: (w) => block({ page: page({ parent: list, dynamicContext: on('b') }), fetch: { ...LIST, as: 'related', current: 'exclude', limit: 2 } }, w),
    meta: declaring('related'),
  },
  '`only` — the record found in its query’s set': {
    config: { queries: { posts: { schema: '@/post' } } },
    block: (w) => block({ page: page({ parent: list, dynamicContext: on('c') }) }, w),
    meta: declaring('posts'),
  },
  '`only` — a `deferred:` query, so the record is asked for in full AFTER the set answers': {
    config: { queries: { posts: { schema: '@/post', path: '/data/posts.json', deferred: ['body'] } } },
    block: (w) => block({ page: page({ parent: list, dynamicContext: on('c') }) }, w),
    meta: declaring('posts'),
  },
  '`only` — a question door asks the record alone': {
    config: { services: { records: '/_records/ask/{locale}' }, queries: { posts: { schema: '@/post', sort: 'title', limit: 50 } } },
    block: (w) => block({ page: page({ parent: list, dynamicContext: on('c') }) }, w),
    meta: declaring('posts'),
  },
  'a record that is not in the set — not found, which is a value': {
    config: { queries: { posts: { schema: '@/post' } } },
    block: (w) => block({ page: page({ parent: list, dynamicContext: on('zzz') }) }, w),
    meta: declaring('posts'),
  },
  'a key holding ONE record — the binding asked for its first': {
    config: { queries: { posts: { schema: '@/post' } } },
    block: (w) => block({ page: page({ route: '/posts', fetch: LIST }) }, w),
    meta: { data: { posts: { schema: '@/post', single: true } } },
  },
  'a key holding ONE record, `exclude` — the first of the others': {
    config: { queries: { posts: { schema: '@/post' } } },
    block: (w) => block({ page: page({ parent: list, dynamicContext: on('a') }), fetch: { ...LIST, as: 'related', current: 'exclude' } }, w),
    meta: { data: { related: { schema: '@/post', single: true } } },
  },
  'two keys at once — one filled by name, one by schema': {
    config: { queries: { posts: { schema: '@/post' } } },
    block: (w) => block({
      page: page({ route: '/posts', fetch: [LIST, { query: 'posts', as: 'featured', limit: 1 }] }),
    }, w),
    meta: declaring('posts', 'featured'),
  },
}

describe('the plan’s two drivers agree', () => {
  for (const [name, { config, block: makeBlock, meta }] of Object.entries(CASES)) {
    it(`${name}: after a fetch, a resolve finds it all and says the same`, async () => {
      const { entityStore, website } = makeHarness({ answer: answers, config })

      // the control: nothing is cached, so the render cannot answer this block yet
      expect(entityStore.resolve(makeBlock(website), meta).status).toBe('pending')

      const fetched = await entityStore.fetch(makeBlock(website), meta)
      expect(fetched.errors).toBeNull()
      expect(Object.keys(fetched.data).length).toBeGreaterThan(0)

      const resolved = entityStore.resolve(makeBlock(website), meta)
      expect(resolved.status).toBe('ready')
      expect(resolved.data).toEqual(fetched.data)
    })
  }

  it('a block whose component declares nothing asks for nothing, on both drivers', async () => {
    const { entityStore, website, asked } = makeHarness({
      answer: answers,
      config: { queries: { posts: { schema: '@/post' } } },
    })
    const declaresNothing = { data: {} }
    const target = () => block({ page: page({ route: '/posts', fetch: LIST }) }, website)

    expect(entityStore.resolve(target(), declaresNothing)).toEqual({ status: 'none', data: null })
    expect(await entityStore.fetch(target(), declaresNothing)).toEqual({ data: null, errors: null })
    expect(asked).not.toHaveBeenCalled()
  })

  it('⛔ a failed request is the one thing the drivers cannot share: the cache holds answers only', async () => {
    const { entityStore, website } = makeHarness({
      answer: () => ({ data: [], error: 'HTTP 502' }),
      config: { queries: { posts: { schema: '@/post' } } },
    })
    const target = () => block({ page: page({ route: '/posts', fetch: LIST }) }, website)

    const fetched = await entityStore.fetch(target(), declaring('posts'))
    expect(fetched.errors).toEqual({ posts: 'HTTP 502' })
    expect(fetched.data.posts).toBeUndefined() // absent, never `[]`
    // nothing was cached, so the render still has nothing to read — and says so
    expect(entityStore.resolve(target(), declaring('posts')).status).toBe('pending')
  })
})

// ⭐ OFF THE RECORDS SERVICE, A PARAMETRIC PAGE'S RECORD IS LOOKED FOR IN WHAT IS HELD FIRST. A page
// listing the query keeps its set, so a post reached from its list finds its brief there, and its
// whole record when another question brought it. ⛔ Until 2026-10-27 the record's question was asked
// either way, where the file lane finds the record in the set.
describe('off the records service, a parametric page uses the record it holds', () => {
  const SERVICE = { services: { records: '/_records/ask/{locale}' }, queries: { posts: { schema: '@/post' } } }
  const BRIEFS = [
    { $uuid: 'u-a', $name: 'a', title: 'A' },
    { $uuid: 'u-b', $name: 'b', title: 'B' },
  ]
  const WHOLE = { a: { $uuid: 'u-a', $name: 'a', title: 'A', body: 'All of A' }, b: { $uuid: 'u-b', $name: 'b', title: 'B', body: 'All of B' } }
  /** The service: a record's question (`narrow.match`), a whole list, or the set's briefs. */
  const service = (req) => {
    const name = req.narrow?.match && Object.values(req.narrow.match)[0]
    if (name) return { data: WHOLE[name] ? [req.whole ? WHOLE[name] : BRIEFS.find((r) => r.$name === name)] : [], meta: { whole: !!req.whole } }
    return req.whole ? { data: Object.values(WHOLE), meta: { whole: true } } : { data: BRIEFS, meta: { whole: false } }
  }
  const brief = declaring('posts')
  const whole = { data: { posts: { schema: '@/post', whole: true } } }
  const listing = (w) => block({ page: page({ route: '/posts', fetch: LIST }) }, w)
  const post = (slug, w) => block({ page: page({ parent: list, dynamicContext: on(slug) }) }, w)

  it('a brief: found in the set the list holds, with no question', async () => {
    const { entityStore, website, asked } = makeHarness({ answer: service, config: SERVICE })
    await entityStore.fetch(listing(website), brief)
    expect(asked).toHaveBeenCalledTimes(1)

    const result = await entityStore.fetch(post('b', website), brief)
    expect(asked).toHaveBeenCalledTimes(1)
    expect(result.data.posts).toEqual([BRIEFS[1]])
    expect(entityStore.resolve(post('b', website), brief)).toMatchObject({ status: 'ready', data: { posts: [BRIEFS[1]] } })
  })

  it('whole: the record another question brought whole, with no question', async () => {
    const { entityStore, website, asked } = makeHarness({ answer: service, config: SERVICE })
    await entityStore.fetch(listing(website), brief)
    await entityStore.fetch(listing(website), whole)
    expect(asked).toHaveBeenCalledTimes(2)

    const result = await entityStore.fetch(post('a', website), whole)
    expect(asked).toHaveBeenCalledTimes(2)
    expect(result.data.posts).toEqual([WHOLE.a])
  })

  it('whole, held only as a brief: the record is asked for whole', async () => {
    const { entityStore, website, asked } = makeHarness({ answer: service, config: SERVICE })
    await entityStore.fetch(listing(website), brief)

    const result = await entityStore.fetch(post('a', website), whole)
    expect(asked).toHaveBeenCalledTimes(2)
    expect(asked.mock.calls[1][0]).toMatchObject({ whole: true, narrow: { match: { $name: 'a' } } })
    expect(result.data.posts).toEqual([WHOLE.a])
  })

  it.each([
    ['nothing is held', [], 'a'],
    ['the held set does not have the record, which proves nothing about the service', ['list'], 'zzz'],
  ])('CONTROL — %s: the record\'s question is asked', async (_, before, slug) => {
    const { entityStore, website, asked } = makeHarness({ answer: service, config: SERVICE })
    if (before.includes('list')) await entityStore.fetch(listing(website), brief)
    const calls = asked.mock.calls.length

    await entityStore.fetch(post(slug, website), brief)
    expect(asked).toHaveBeenCalledTimes(calls + 1)
    expect(asked.mock.calls.at(-1)[0].narrow).toMatchObject({ match: { $name: slug } })
  })
})

// ⭐ A KEY DECLARED `single: true` ASKS FOR ONE RECORD (ruled 2026-10-07 [Diego]): the binding's
// question cut to its first record, so a whole one is fetched whole alone. The store still answers a
// list — of one, or none — and the runtime makes it the record (`runtime/src/prepare-props.js`).
describe('a `single` key asks for one record', () => {
  const NAMED = [
    { $name: 'a', slug: 'a', title: 'A' },
    { $name: 'b', slug: 'b', title: 'B' },
    { $name: 'c', slug: 'c', title: 'C' },
  ]
  const fileLane = (req) => {
    const own = /^\/data\/posts\/([a-z]+)\.json$/.exec(req.path || '')
    if (own) return { data: { $name: own[1], brief: { title: own[1].toUpperCase() }, body: { text: 'Full' } }, meta: { whole: true } }
    return { data: NAMED }
  }

  it('off the records service: one question, cut to one, asked whole when the key is whole', async () => {
    const { entityStore, website, asked } = makeHarness({
      answer: () => ({ data: [{ $uuid: 'u1', $name: 'a', brief: { title: 'A' } }], meta: { whole: true } }),
      config: { services: { records: '/_records/ask/{locale}' }, queries: { posts: { schema: '@/post', sort: 'title' } } },
    })
    const target = () => block({ page: page({ route: '/posts', fetch: LIST }) }, website)
    const result = await entityStore.fetch(target(), { data: { posts: { schema: '@/post', single: true, whole: true } } })
    expect(asked).toHaveBeenCalledTimes(1)
    expect(asked.mock.calls[0][0]).toMatchObject({ ask: '/_records/ask/en', whole: true, narrow: { limit: 1 } })
    expect(result.data.posts).toHaveLength(1)
  })

  it('off the file lane: the list, then ONE record\'s own file — never one per record of the set', async () => {
    const { entityStore, website, asked } = makeHarness({ answer: fileLane, config: { queries: { posts: { schema: '@/post' } } } })
    const target = () => block({ page: page({ route: '/posts', fetch: LIST }) }, website)
    const result = await entityStore.fetch(target(), { data: { posts: { schema: '@/post', single: true, whole: true } } })
    const paths = asked.mock.calls.map(([req]) => req.path)
    expect(paths).toEqual(['/data/posts.json', '/data/posts/a.json'])
    expect(result.data.posts).toEqual([{ $name: 'a', brief: { title: 'A' }, body: { text: 'Full' } }])
  })

  it('CONTROL — a list key declared whole asks for every record\'s own file', async () => {
    const { entityStore, website, asked } = makeHarness({ answer: fileLane, config: { queries: { posts: { schema: '@/post' } } } })
    const target = () => block({ page: page({ route: '/posts', fetch: LIST }) }, website)
    await entityStore.fetch(target(), { data: { posts: { schema: '@/post', whole: true } } })
    expect(asked.mock.calls.map(([req]) => req.path)).toEqual(['/data/posts.json', '/data/posts/a.json', '/data/posts/b.json', '/data/posts/c.json'])
  })

  it('a section\'s own fetch held as briefs (a static build): a whole key asks each record\'s own file', async () => {
    const { entityStore, website, asked } = makeHarness({ answer: fileLane, config: { queries: { posts: { schema: '@/post' } } } })
    const target = () => block({ fetch: LIST, heldData: { posts: NAMED }, page: page({ route: '/' }) }, website)
    const meta = { data: { posts: { schema: '@/post', single: true, whole: true } } }
    expect(entityStore.resolve(target(), meta).status).toBe('pending')
    const result = await entityStore.fetch(target(), meta)
    expect(asked.mock.calls.map(([req]) => req.path)).toEqual(['/data/posts/a.json'])
    expect(result.data.posts).toEqual([{ $name: 'a', brief: { title: 'A' }, body: { text: 'Full' } }])
    const again = entityStore.resolve(target(), meta)
    expect(again.status).toBe('ready')
    expect(again.data.posts).toEqual(result.data.posts)
  })

  it('CONTROL — a key that expects briefs is not planned: the section takes what it holds, with no request', async () => {
    const { entityStore, website, asked } = makeHarness({ answer: fileLane, config: { queries: { posts: { schema: '@/post' } } } })
    const target = () => block({ fetch: LIST, heldData: { posts: NAMED }, page: page({ route: '/' }) }, website)
    const result = await entityStore.fetch(target(), { data: { posts: { schema: '@/post', single: true } } })
    expect(asked).not.toHaveBeenCalled()
    expect(result.data?.posts).toBeUndefined()
  })

  it('a parametric page\'s record is still found in the query\'s whole set', async () => {
    const { entityStore, website, asked } = makeHarness({ answer: fileLane, config: { queries: { posts: { schema: '@/post' } } } })
    const target = () => block({ page: page({ parent: list, dynamicContext: on('c') }) }, website)
    const result = await entityStore.fetch(target(), { data: { posts: { schema: '@/post', single: true } } })
    expect(asked.mock.calls[0][0].narrow).toBeUndefined()
    expect(result.data.posts).toEqual([NAMED[2]])
  })
})
