/**
 * The dynamic-route matcher — a cross-boundary contract.
 *
 * This rule is implemented once and imported by everything that needs it: the
 * Website graph in the browser, the SSR renderer's 404 lane, and any host that
 * resolves a path to a page server-side. It was previously implemented twice
 * inside this repo with two different param-name patterns, which agreed on
 * every route anyone had tried and would have disagreed on `/blog/:post-id`.
 *
 * So these tests pin the *syntax*, not just the happy path: what a param may
 * match, what the language deliberately does not support, and the normalization
 * a caller can rely on. A host matching identically depends on all of it.
 */

import { recordHandle, routeFieldOf, recordKeyValues, recordTitle, recordDescription, recordMarks, routeParamValue, routeParamValues, matchesRouteParam, recordRouteBase,
  matchDynamicRoute,
  findPageForRoute,
  routePatternToRegex,
  normalizeRoute,
  isDynamicRoute,
  stripLocalePrefix,
  decodeRouteValue,
  fillRoutePattern,
  splitPathCapture,
  joinPathCapture,
  routeRecordKey,
  routeBinding,
  routeParamName,
  parentRouteOf,
} from '../src/route-match.js'

describe('matchDynamicRoute — what a param matches', () => {
  it('captures one segment by name', () => {
    expect(matchDynamicRoute('/blog/:slug', '/blog/my-post')).toEqual({
      params: { slug: 'my-post' },
    })
  })

  it('captures several params in one pattern', () => {
    expect(matchDynamicRoute('/:year/:month/:slug', '/2026/08/hello')).toEqual({
      params: { year: '2026', month: '08', slug: 'hello' },
    })
  })

  // The divergence that motivated the shared module: core matched the name with
  // `\w+`, so it consumed only `post` and left `-id` as a literal.
  it('accepts a hyphen in the param name', () => {
    expect(matchDynamicRoute('/blog/:post-id', '/blog/abc')).toEqual({
      params: { 'post-id': 'abc' },
    })
  })

  it('a param is exactly one segment — it cannot span a slash', () => {
    expect(matchDynamicRoute('/blog/:slug', '/blog/a/b')).toBeNull()
  })

  it('a param is non-empty', () => {
    expect(matchDynamicRoute('/blog/:slug', '/blog/')).toBeNull()
    expect(matchDynamicRoute('/blog/:slug', '/blog')).toBeNull()
  })

  it('decodes percent-encoding in the captured value', () => {
    expect(matchDynamicRoute('/blog/:slug', '/blog/caf%C3%A9')).toEqual({
      params: { slug: 'café' },
    })
  })

  // A path segment is attacker-controlled, and this runs inside the request
  // path on hosts that resolve routes server-side — so an unguarded decode is
  // a visitor-triggerable 500 on any site with a dynamic route. Keeping the raw
  // capture rather than returning null is deliberate: a malformed escape must
  // not turn into a 404 on a page that exists.
  it('does not throw on a malformed escape — keeps the raw capture', () => {
    expect(matchDynamicRoute('/blog/:slug', '/blog/%zz')).toEqual({
      params: { slug: '%zz' },
    })
    expect(matchDynamicRoute('/blog/:slug', '/blog/100%-guide')).toEqual({
      params: { slug: '100%-guide' },
    })
  })

  it('decodes what it can even when another param is malformed', () => {
    expect(matchDynamicRoute('/:a/:b', '/caf%C3%A9/%zz')).toEqual({
      params: { a: 'café', b: '%zz' },
    })
  })

  it('matches a literal suffix in the same segment', () => {
    expect(matchDynamicRoute('/files/:name.json', '/files/data.json')).toEqual({
      params: { name: 'data' },
    })
  })
})

describe('matchDynamicRoute — what the syntax deliberately is NOT', () => {
  it('a bare `*` is not a catch-all — it is the literal it always was', () => {
    expect(matchDynamicRoute('/docs/*', '/docs/a/b')).toBeNull()
    // `*` is escaped to a literal asterisk, not treated as a wildcard.
    expect(matchDynamicRoute('/docs/*', '/docs/*')).toEqual({ params: {} })
  })

  it('`:name*` anywhere but the final segment is literal too', () => {
    expect(matchDynamicRoute('/:path*/tail', '/a/b/tail')).toBeNull()
    expect(matchDynamicRoute('/:path*/tail', '/x*/tail')).toEqual({ params: { path: 'x' } })
  })

  it('has no optional segments', () => {
    expect(matchDynamicRoute('/blog/:slug?', '/blog')).toBeNull()
  })

  it('treats regex metacharacters as literals', () => {
    // A `.` matches a dot and nothing else.
    expect(matchDynamicRoute('/a.b', '/axb')).toBeNull()
    expect(matchDynamicRoute('/a.b', '/a.b')).toEqual({ params: {} })
  })

  it('is case-sensitive', () => {
    expect(matchDynamicRoute('/Blog/:slug', '/blog/x')).toBeNull()
  })

  it('is anchored at both ends', () => {
    expect(matchDynamicRoute('/blog/:slug', '/prefix/blog/x')).toBeNull()
    expect(matchDynamicRoute('/blog/:slug', '/blog/x/suffix')).toBeNull()
  })
})

describe('normalizeRoute', () => {
  it('collapses a trailing slash but keeps the root', () => {
    expect(normalizeRoute('/about/')).toBe('/about')
    expect(normalizeRoute('/about')).toBe('/about')
    expect(normalizeRoute('/')).toBe('/')
    expect(normalizeRoute('')).toBe('/')
  })

  it('is applied to the path before matching', () => {
    expect(matchDynamicRoute('/blog/:slug', '/blog/x/')).toEqual({
      params: { slug: 'x' },
    })
  })
})

describe('isDynamicRoute', () => {
  it('is true only for a pattern carrying a param', () => {
    expect(isDynamicRoute('/blog/:id')).toBe(true)
    expect(isDynamicRoute('/blog')).toBe(false)
    expect(isDynamicRoute(undefined)).toBe(false)
  })

  it('a param starts a segment, and may carry a literal suffix', () => {
    expect(isDynamicRoute('/:slug')).toBe(true)
    expect(isDynamicRoute('/files/:name.json')).toBe(true)
  })

  it('a `:` anywhere else in a segment is text, since a route is plain text', () => {
    expect(isDynamicRoute('/Note:-a-thing')).toBe(false)
    expect(isDynamicRoute('/guide/Step-1:-install')).toBe(false)
    expect(isDynamicRoute('/a:b/c')).toBe(false)
  })
})

describe('a `:` inside a segment is the character itself', () => {
  it('compiles to a literal, so the route matches only itself', () => {
    expect(routePatternToRegex('/Note:-a-thing').paramNames).toEqual([])
    expect(matchDynamicRoute('/Note:-a-thing', '/Note:-a-thing')).toEqual({ params: {} })
    expect(matchDynamicRoute('/Note:-a-thing', '/Noteabc')).toBeNull()
  })

  it('beside a real param, only the param is filled', () => {
    expect(routePatternToRegex('/Step-1:-intro/:slug').paramNames).toEqual(['slug'])
    expect(matchDynamicRoute('/Step-1:-intro/:slug', '/Step-1:-intro/hello')).toEqual({ params: { slug: 'hello' } })
    expect(fillRoutePattern('/Step-1:-intro/:slug', { $name: 'hello' })).toBe('/Step-1:-intro/hello')
  })
})

describe('routePatternToRegex', () => {
  it('exposes the compiled regex and its param names', () => {
    const { regex, paramNames } = routePatternToRegex('/blog/:year/:slug')
    expect(paramNames).toEqual(['year', 'slug'])
    expect(regex.test('/blog/2026/hello')).toBe(true)
    expect(regex.test('/blog/2026')).toBe(false)
  })

  it('compiles once and is reusable across paths', () => {
    const { regex } = routePatternToRegex('/blog/:id')
    // A `g`-flagged regex would carry lastIndex between calls and alternate.
    expect([regex.test('/blog/a'), regex.test('/blog/b'), regex.test('/blog/c')]).toEqual([
      true,
      true,
      true,
    ])
  })
})

describe('decodeRouteValue', () => {
  it('decodes a well-formed escape', () => {
    expect(decodeRouteValue('caf%C3%A9')).toBe('café')
    expect(decodeRouteValue('/Sites-Web/Th%C3%A8me')).toBe('/Sites-Web/Thème')
  })

  it('returns the input for a malformed escape instead of throwing', () => {
    expect(decodeRouteValue('%zz')).toBe('%zz')
    expect(decodeRouteValue('/100%-Guide')).toBe('/100%-Guide')
    expect(decodeRouteValue('%')).toBe('%')
  })

  it('passes through anything without a percent, including non-strings', () => {
    expect(decodeRouteValue('/about')).toBe('/about')
    expect(decodeRouteValue(undefined)).toBeUndefined()
  })
})

describe('stripLocalePrefix', () => {
  it('strips a non-default locale prefix', () => {
    expect(stripLocalePrefix('/fr/about', 'fr', 'en')).toBe('/about')
  })

  it('maps the locale root to the site root', () => {
    expect(stripLocalePrefix('/fr', 'fr', 'en')).toBe('/')
    expect(stripLocalePrefix('/fr/', 'fr', 'en')).toBe('/')
  })

  it('leaves the default locale untouched — it carries no prefix', () => {
    expect(stripLocalePrefix('/en/about', 'en', 'en')).toBe('/en/about')
    expect(stripLocalePrefix('/about', 'en', 'en')).toBe('/about')
  })

  it('does not strip a path that merely starts with the same letters', () => {
    expect(stripLocalePrefix('/french-press', 'fr', 'en')).toBe('/french-press')
  })
})

describe('fillRoutePattern — the one encoder for a record\'s href', () => {
  it('fills each param from the record, percent-encoding the value', () => {
    expect(fillRoutePattern('/blog/:slug', { $name: 'a-post' })).toBe('/blog/a-post')
    expect(fillRoutePattern('/blog/:slug', { $name: 'b post' })).toBe('/blog/b%20post')
    expect(fillRoutePattern('/:year/:slug', { year: 2026, $name: 'x' })).toBe('/2026/x')
  })

  // A `/` in a value is the destructive case: raw, it makes a different route.
  it('encodes a slash, so a value never becomes an extra segment', () => {
    expect(fillRoutePattern('/team/:slug', { $name: 'members/ada' })).toBe('/team/members%2Fada')
  })

  it('reads a hyphenated param name — the same name class the matcher accepts', () => {
    expect(fillRoutePattern('/blog/:post-id', { 'post-id': 'abc' })).toBe('/blog/abc')
  })

  it('keeps a literal suffix in the same segment', () => {
    expect(fillRoutePattern('/files/:name.json', { name: 'data' })).toBe('/files/data.json')
  })

  it('returns null — never a partial href — when a param has no value', () => {
    expect(fillRoutePattern('/blog/:slug', { title: 'no slug' })).toBeNull()
    expect(fillRoutePattern('/blog/:slug', { $name: '' })).toBeNull()
    expect(fillRoutePattern('/blog/:slug', { $name: null })).toBeNull()
  })

  it('returns null on bad input rather than throwing', () => {
    expect(fillRoutePattern(undefined, { $name: 'x' })).toBeNull()
    expect(fillRoutePattern('/blog/:slug', null)).toBeNull()
  })

  it('round-trips through the matcher — what it emits, matchDynamicRoute captures back', () => {
    const href = fillRoutePattern('/team/:slug', { $name: 'Ada Lovelace' })
    expect(matchDynamicRoute('/team/:slug', href)).toEqual({ params: { slug: 'Ada Lovelace' } })
  })
})

describe('`:name*` — the ONE multi-segment construct (the [...path] route folder)', () => {
  // Admitted 2026-09-04 by ruling; announced to the consumer that imports this
  // leaf before it landed. Final segment only; the build emits `:path*` and no
  // other name.
  it('captures one or more segments, slashes intact', () => {
    expect(matchDynamicRoute('/blog/:path*', '/blog/my-post')).toEqual({ params: { path: 'my-post' } })
    expect(matchDynamicRoute('/blog/:path*', '/blog/rust/2025/my-post')).toEqual({ params: { path: 'rust/2025/my-post' } })
  })

  it('captures nothing empty — the bare parent is not a match, nor is an empty segment', () => {
    expect(matchDynamicRoute('/blog/:path*', '/blog')).toBeNull()
    expect(matchDynamicRoute('/blog/:path*', '/blog/')).toBeNull()
    expect(matchDynamicRoute('/blog/:path*', '/blog/a//b')).toBeNull()
  })

  it('decodes PER SEGMENT — an encoded slash inside a segment stays a value', () => {
    expect(matchDynamicRoute('/team/:path*', '/team/research/members%2Fada')).toEqual({
      params: { path: 'research/members/ada' },
    })
    expect(matchDynamicRoute('/team/:path*', '/team/caf%C3%A9/a%20b')).toEqual({ params: { path: 'café/a b' } })
  })

  it('composes with ordinary params before it', () => {
    expect(matchDynamicRoute('/:lang/docs/:path*', '/en/docs/a/b')).toEqual({ params: { lang: 'en', path: 'a/b' } })
  })

  it('routePatternToRegex names the catch-all and lists it among the params', () => {
    const { paramNames, catchAll, regex } = routePatternToRegex('/blog/:path*')
    expect(paramNames).toEqual(['path'])
    expect(catchAll).toBe('path')
    expect(regex.test('/blog/a/b')).toBe(true)
    expect(routePatternToRegex('/blog/:slug').catchAll).toBeNull()
  })

  it('CONTROL — every pattern without the construct compiles to exactly the regex it did before', () => {
    expect(routePatternToRegex('/blog/:slug').regex.source).toBe('^\\/blog\\/([^/]+)$')
    expect(routePatternToRegex('/files/:name.json').regex.source).toBe('^\\/files\\/([^/]+)\\.json$')
    expect(routePatternToRegex('/docs/*').regex.source).toBe('^\\/docs\\/\\*$')
  })

  it('isDynamicRoute is unchanged by it', () => {
    expect(isDynamicRoute('/blog/:path*')).toBe(true)
  })
})

describe('splitPathCapture — the split rule', () => {
  it('yields the whole capture, the leading directory and the last segment', () => {
    expect(splitPathCapture('rust/2025/my-post')).toEqual({ path: 'rust/2025/my-post', dir: 'rust/2025', slug: 'my-post' })
  })

  it('a single segment has an empty dir, so `:slug` means the same in both route kinds', () => {
    expect(splitPathCapture('my-post')).toEqual({ path: 'my-post', dir: '', slug: 'my-post' })
  })

  it('tolerates stray slashes and non-strings', () => {
    expect(splitPathCapture('/a/b/')).toEqual({ path: 'a/b', dir: 'a', slug: 'b' })
    expect(splitPathCapture(undefined)).toEqual({ path: '', dir: '', slug: '' })
  })
})

describe('joinPathCapture — the split rule in reverse', () => {
  it('composes a record\'s path from its placement and its handle', () => {
    expect(joinPathCapture({ dir: 'rust/2025', slug: 'my-post' })).toBe('rust/2025/my-post')
    expect(joinPathCapture({ dir: '', slug: 'my-post' })).toBe('my-post')
    expect(joinPathCapture({ slug: 'my-post' })).toBe('my-post')
  })

  it('is null with no handle — no partial path', () => {
    expect(joinPathCapture({ dir: 'a' })).toBeNull()
    expect(joinPathCapture({})).toBeNull()
  })

  it('round-trips through the split', () => {
    const parts = splitPathCapture('a/b/c')
    expect(joinPathCapture(parts)).toBe('a/b/c')
  })
})

// ⛔ Ruled 2026-09-27 [Diego]: a record does not carry its branch, so its own URL under `[...path]`
// is the one it has under `[slug]`. Until then the catch-all prefixed the record's `path`.
describe('fillRoutePattern — a catch-all is filled from the handle alone', () => {
  it('fills `:path*` with `$name` — an authored `path` or `dir` is the record\'s data, never a directory', () => {
    expect(fillRoutePattern('/blog/:path*', { $name: 'my post' })).toBe('/blog/my%20post')
    expect(fillRoutePattern('/blog/:path*', { path: 'rust/2025', $name: 'my post' })).toBe('/blog/my%20post')
    expect(fillRoutePattern('/blog/:path*', { dir: 'a', $name: 'b' })).toBe('/blog/b')
    expect(fillRoutePattern('/blog/:path*', { $branch: 'rust', $name: 'b' })).toBe('/blog/b')
  })

  it('the handle is ONE segment: a slash inside it is encoded', () => {
    expect(fillRoutePattern('/team/:path*', { $name: 'members/ada' })).toBe('/team/members%2Fada')
  })

  it('returns null without a handle', () => {
    expect(fillRoutePattern('/blog/:path*', { path: 'a' })).toBeNull()
  })

  it('round-trips through the matcher', () => {
    const href = fillRoutePattern('/blog/:path*', { $name: 'my post' })
    expect(matchDynamicRoute('/blog/:path*', href)).toEqual({ params: { path: 'my post' } })
  })
})


// ⭐ `$name` on every lane — a records service's, the static build's, an external query named by
// `name_field:`. ⛔ Until 2026-09-27 a record without it fell back to its `slug` FIELD [Diego:
// "remove any notion that we, runtime/core, read `slug` from a record's field as if it had any
// meaning to us"].
describe('the placement handle — `$name`, and nothing else', () => {
  it('recordHandle reads $name — a `slug` field is the author\'s data, never the handle', () => {
    expect(recordHandle({ $name: 'ada', slug: 'not-this' })).toBe('ada')
    expect(recordHandle({ slug: 'ada' })).toBeUndefined()
    expect(recordHandle({ $name: '', slug: 'ada' })).toBeUndefined()
    expect(recordHandle({ title: 'no handle' })).toBeUndefined()
    expect(recordHandle(null)).toBeUndefined()
  })

  // ⭐ A parametric page's record is its route query's to find (2026-09-27): a query that binds the
  // URL's last segment to a field — `where: { slug: ':slug' }` — is matched, keyed and linked by it.
  it('routeFieldOf — the field a route query binds `:slug` to, and nothing else', () => {
    expect(routeFieldOf({ where: { slug: ':slug' } })).toBe('slug')
    expect(routeFieldOf({ where: { status: 'live', code: ':slug' } })).toBe('code')
    // CONTROL — another variable, a nested clause, a scope, or no where binds nothing
    expect(routeFieldOf({ where: { tag: ':dir' } })).toBeNull()
    expect(routeFieldOf({ where: { or: [{ code: ':slug' }] } })).toBeNull()
    expect(routeFieldOf({ scope: ':slug' })).toBeNull()
    expect(routeFieldOf(null)).toBeNull()
  })

  it('a bound field is what `[slug]` reads — to match, to key the record question, to fill a link', () => {
    const record = { slug: 'hello', title: 'Hi' }
    expect(routeParamValue(record, 'slug', 'slug')).toBe('hello')
    expect(matchesRouteParam(record, 'slug', 'hello', 'slug')).toBe(true)
    expect(routeRecordKey('slug', 'slug')).toBe('slug')
    expect(fillRoutePattern('/blog/:slug', record, { field: 'slug' })).toBe('/blog/hello')
    expect(fillRoutePattern('/logbook/:path*', { ...record, path: 'field' }, { field: 'slug' })).toBe('/logbook/hello')
    // CONTROL — unbound, the same record has no name and so no link
    expect(fillRoutePattern('/blog/:slug', record)).toBeNull()
  })

  it('recordKeyValues reads a match key as a record key — a field called `slug` is that field', () => {
    expect(recordKeyValues({ $name: 'a', slug: 'b' }, '$name')).toEqual(['a'])
    expect(recordKeyValues({ $name: 'a', slug: 'b' }, 'slug')).toEqual(['b'])
    expect(recordKeyValues({ $uuid: 'u1' }, '$uuid')).toEqual(['u1'])
    expect(recordKeyValues({ tags: ['x', 'y'] }, 'tags')).toEqual(['x', 'y'])
  })

  it('recordTitle — `title`, then `name`, then the handle (ruled 2026-09-14)', () => {
    expect(recordTitle({ $name: 'ada', title: 'On Engines', name: 'Ada Lovelace' })).toBe('On Engines')
    expect(recordTitle({ $name: 'ada', name: 'Ada Lovelace' })).toBe('Ada Lovelace')
    expect(recordTitle({ $name: 'ada' })).toBe('ada')
    expect(recordTitle({ slug: 'ada' })).toBeUndefined()
    // a number is text a title can carry — `title: 2024` in YAML
    expect(recordTitle({ slug: 'y', title: 2024 })).toBe('2024')
  })

  it("recordTitle — its folder entry's label (`$label`) before the handle: a link's only name", () => {
    expect(recordTitle({ $name: 'launch-video', $label: 'Launch video', url: 'https://example.com/v' })).toBe('Launch video')
    expect(recordTitle({ $name: 'ada', name: 'Ada Lovelace', $label: 'Ada' })).toBe('Ada Lovelace')
    expect(recordTitle({ $name: 'ada', title: 'On Engines', $label: 'Ada' })).toBe('On Engines')
    expect(recordTitle({ $name: 'launch-video', $label: '  ' })).toBe('launch-video')
  })

  it('recordDescription — `description`, then `summary` (2026-12-28), then `excerpt`, text only (2026-11-06)', () => {
    expect(recordDescription({ description: 'Short.', summary: 'Nor this', excerpt: 'Not this' })).toBe('Short.')
    // ⛔ A `summary` was passed over until then, and the page kept its template's own words.
    expect(recordDescription({ summary: 'In a line.' })).toBe('In a line.')
    expect(recordDescription({ summary: 'In a line.', excerpt: 'Not this' })).toBe('In a line.')
    expect(recordDescription({ excerpt: 'From the excerpt' })).toBe('From the excerpt')
    // ⛔ A rich-text body named `description` was the page's meta description as `[object Object]`.
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }] }
    expect(recordDescription({ description: doc, summary: 'In a line.' })).toBe('In a line.')
    expect(recordDescription({ description: doc, summary: doc, excerpt: 'The excerpt' })).toBe('The excerpt')
    expect(recordDescription({ description: doc, summary: ['One', 'Two'] })).toBeUndefined()
    expect(recordDescription({ description: '  ', summary: ' ', excerpt: '' })).toBeUndefined()
    expect(recordDescription({ description: 42, summary: true })).toBeUndefined()
    expect(recordDescription({})).toBeUndefined()
    expect(recordDescription(null)).toBeUndefined()
  })

  it('recordMarks — what its type says, for a reader with no foundation, read before the usual names', () => {
    const marked = { $name: 'ada', name: 'A.', excerpt: 'From the excerpt', ...recordMarks({ title: 'Ada Lovelace', description: 'Engines', image: '/a.jpg' }) }
    expect(marked).toEqual({ $name: 'ada', name: 'A.', excerpt: 'From the excerpt', $title: 'Ada Lovelace', $description: 'Engines' })
    expect([recordTitle(marked), recordDescription(marked)]).toEqual(['Ada Lovelace', 'Engines'])
    // A part it says nothing of is left to them
    for (const nothing of [null, undefined, {}, { title: '', description: undefined }]) expect(recordMarks(nothing)).toEqual({})
  })

  it('recordTitle skips what is not text, and what is blank', () => {
    // A localized map or a rich document would render as `[object Object]`.
    expect(recordTitle({ $name: 'ada', title: { en: 'Map' }, name: 'Ada Lovelace' })).toBe('Ada Lovelace')
    expect(recordTitle({ $name: 'ada', title: '   ', name: '' })).toBe('ada')
    expect(recordTitle({ title: Number.NaN })).toBeUndefined()
    expect(recordTitle({})).toBeUndefined()
    expect(recordTitle(null)).toBeUndefined()
  })

  it('routeParamValue reads the handle for `slug` and the field for any other param', () => {
    const live = { $name: 'ada', id: 7, slug: 'model-field' }
    expect(routeParamValue(live, 'slug')).toBe('ada')
    expect(routeParamValue(live, 'id')).toBe(7)
    expect(routeParamValue({ slug: 'ada' }, 'slug')).toBeUndefined()
  })

  it('fillRoutePattern links a live record by its $name', () => {
    // Until 2026-09-04 a record served with `$name` and no `slug` produced no href
    // at all — a list on a live lane linked to nothing.
    expect(fillRoutePattern('/team/:slug', { $name: 'ada lovelace' })).toBe('/team/ada%20lovelace')
    expect(fillRoutePattern('/docs/:path*', { $name: 'intro', path: 'guides/start' })).toBe('/docs/intro')
    // a record with no `$name` has no href — a `slug` field is not its handle
    expect(fillRoutePattern('/team/:slug', { slug: 'ada' })).toBeNull()
    // a Model's own `slug` field does not override the placement
    expect(fillRoutePattern('/team/:slug', { $name: 'ada', slug: 'model-field' })).toBe('/team/ada')
  })
})

describe('what a folder name matches — one map for both lanes (ruled 2026-09-11)', () => {
  it('[slug] and [...path] are the handle, [uuid] the identity, any other the field', () => {
    expect(routeRecordKey('slug')).toBe('$name')
    expect(routeRecordKey('uuid')).toBe('$uuid')
    expect(routeRecordKey('id')).toBe('id')
    expect(routeRecordKey('username')).toBe('username')
  })

  it('[uuid] matches $uuid, else a plain uuid field — a remote source keeps routing', () => {
    expect(routeParamValue({ $uuid: '019e', uuid: 'other' }, 'uuid')).toBe('019e')
    expect(routeParamValue({ uuid: 'abc' }, 'uuid')).toBe('abc')
    expect(routeParamValue({}, 'uuid')).toBeUndefined()
  })

  it('[slug] matches $name — and any other name its own field', () => {
    expect(routeParamValue({ $name: 'ada', slug: 'x' }, 'slug')).toBe('ada')
    expect(routeParamValue({ slug: 'x' }, 'slug')).toBeUndefined()
    expect(routeParamValue({ id: 7 }, 'id')).toBe(7)
  })
})

describe('routeBinding — the three variables under every folder form', () => {
  it('[...path] splits its capture', () => {
    expect(routeBinding('/blog/:path*', { path: 'rust/2025/my-post' }, 'slug')).toEqual({
      paramName: 'slug',
      paramValue: 'my-post',
      variables: { path: 'rust/2025/my-post', dir: 'rust/2025', slug: 'my-post' },
    })
  })

  it('[slug] is one segment — :slug and :path hold it, :dir is empty', () => {
    expect(routeBinding('/blog/:slug', { slug: 'hello' }, 'slug')).toEqual({
      paramName: 'slug',
      paramValue: 'hello',
      variables: { slug: 'hello', path: 'hello', dir: '' },
    })
  })

  it('[id] keeps its capture under its own label beside the three — a query cannot reference it', () => {
    expect(routeBinding('/products/:id', { id: '7' }, 'id').variables).toEqual({ id: '7', slug: '7', path: '7', dir: '' })
  })

  it('a page nested inside a parametric page binds its ancestor\'s param, the deepest one', () => {
    expect(routeBinding('/members/:slug/cv', { slug: 'alice' })).toMatchObject({ paramName: 'slug', paramValue: 'alice' })
    expect(routeParamName('/orgs/:org/members/:slug')).toBe('slug')
  })

  it('a declared param wins; [...path]\'s is slug', () => {
    expect(routeParamName('/blog/:path*', 'slug')).toBe('slug')
    expect(routeParamName('/blog/:path*')).toBe('slug')
    expect(routeParamName('/orgs/:org/members/:slug', 'org')).toBe('org')
  })
})

describe('parentRouteOf — the one rule for a page\'s parent', () => {
  const routes = new Set(['/', '/members', '/members/:slug', '/docs'])
  const has = (r) => routes.has(r)

  it('the declared parent when it names a page', () => {
    expect(parentRouteOf('/members/:slug', { declared: '/members', has })).toBe('/members')
  })

  it('otherwise the route minus its last segment, a :param or :path* token included', () => {
    expect(parentRouteOf('/members/:slug', { has })).toBe('/members')
    expect(parentRouteOf('/members/:slug/cv', { has })).toBe('/members/:slug')
    expect(parentRouteOf('/docs/:path*', { has })).toBe('/docs')
  })

  it('a declared parent that names no page falls back to the route', () => {
    expect(parentRouteOf('/members/:slug', { declared: '/gone', has })).toBe('/members')
  })

  it('a top-level page has none — the homepage is not everyone\'s parent', () => {
    expect(parentRouteOf('/members', { has })).toBeNull()
    expect(parentRouteOf('/:slug', { has })).toBeNull()
    expect(parentRouteOf('/', { has })).toBeNull()
  })

  it('no page at the stripped route is no parent', () => {
    expect(parentRouteOf('/blog/:slug', { has })).toBeNull()
  })

  // A version folder is a page like any other, so nothing here knows the word.
  it('a page in a version folder hangs from that folder', () => {
    const versioned = new Set(['/docs', '/docs/start', '/docs/v1', '/docs/v1/start'])
    const inDocs = (r) => versioned.has(r)
    expect(parentRouteOf('/docs/start', { has: inDocs })).toBe('/docs')
    expect(parentRouteOf('/docs/v1', { has: inDocs })).toBe('/docs')
    expect(parentRouteOf('/docs/v1/start', { has: inDocs })).toBe('/docs/v1')
    expect(parentRouteOf('/docs/v1/start/install', { has: inDocs })).toBe('/docs/v1/start')
  })

  it('a segment that looks like a version, under no page, is no parent', () => {
    expect(parentRouteOf('/docs/v1/start', { has: () => false })).toBeNull()
    expect(parentRouteOf('/docs/v1/start', { has: (r) => r === '/docs' })).toBeNull()
  })
})

describe('a `multi` field matches member-wise (ruled 2026-09-12 [Diego])', () => {
  // ⭐ The case the rule is for is NOT tag pages: it is a Model field TYPED `multi`
  // holding one value — `department: ['biology']` — which an author routes as
  // `[department]` and thinks of as a scalar. Matched whole it renders not-found,
  // silently.
  it('every value a record answers to — one for a scalar, one per member', () => {
    expect(routeParamValues({ tag: 'x' }, 'tag')).toEqual(['x'])
    expect(routeParamValues({ tag: ['x', 'y'] }, 'tag')).toEqual(['x', 'y'])
    expect(routeParamValues({ department: ['biology'] }, 'department')).toEqual(['biology'])
    expect(routeParamValues({ id: 42 }, 'id')).toEqual(['42'])
  })

  it('empty and duplicate members drop — a record cannot claim `/tags/`, or one route twice', () => {
    expect(routeParamValues({ tag: ['x', '', null, 'x', undefined] }, 'tag')).toEqual(['x'])
    expect(routeParamValues({}, 'tag')).toEqual([])
  })

  it('⛔ a missing field no longer matches the literal segment "undefined"', () => {
    // `String(undefined)` is `'undefined'`, so /tags/undefined used to find a record
    // that has no such field at all.
    expect(matchesRouteParam({}, 'tag', 'undefined')).toBe(false)
  })

  it('matches a member, a scalar, and compares as strings', () => {
    expect(matchesRouteParam({ tag: ['x', 'y'] }, 'tag', 'y')).toBe(true)
    expect(matchesRouteParam({ tag: ['x', 'y'] }, 'tag', 'z')).toBe(false)
    expect(matchesRouteParam({ id: 42 }, 'id', '42')).toBe(true)
    expect(matchesRouteParam({ $name: 'ada' }, 'slug', 'ada')).toBe(true)
  })

  it('a record still has ONE canonical href — the first member', () => {
    expect(fillRoutePattern('/tags/:tag', { tag: ['x', 'y'] })).toBe('/tags/x')
    expect(fillRoutePattern('/tags/:tag', { tag: [] })).toBe(null)
  })
})

describe('recordRouteBase — which page addresses ONE record, and at what base', () => {
  // The selection is the point: a base that still holds a `:param` composes a URL
  // that ranks in a search index and 404s on click.
  it('a route ending in a parameter — the base is that route minus the segment', () => {
    expect(recordRouteBase('/blog/:slug')).toBe('/blog')
    expect(recordRouteBase('/docs/:path*')).toBe('/docs')
    expect(recordRouteBase('/a/b/:id')).toBe('/a/b')
  })

  it('⛔ a page NESTED inside a parametric one addresses no record', () => {
    expect(recordRouteBase('/members/:slug/cv')).toBe(null)
    expect(recordRouteBase('/docs/:path*/edit')).toBe(null)
  })

  it('a static page addresses none either — a page that only fetches to render itself', () => {
    expect(recordRouteBase('/blog')).toBe(null)
    expect(recordRouteBase('/')).toBe(null)
  })

  it('a root-level parametric page composes onto /', () => {
    expect(recordRouteBase('/:slug')).toBe('/')
  })

  it('normalizes first, and refuses a non-string', () => {
    expect(recordRouteBase('/blog/:slug/')).toBe('/blog')
    expect(recordRouteBase(null)).toBe(null)
    expect(recordRouteBase(undefined)).toBe(null)
  })
})

describe('findPageForRoute — the resolution rule itself, not its parts', () => {
  // ⭐ Lifted out of `@uniweb/runtime`'s prefetch 2026-09-12 so a caller imports the RULE
  // instead of composing our leaves into a copy of it. The drift it prevents: a matcher
  // hand-spelled `:(\w+)` accepts a different param alphabet than `[A-Za-z0-9_-]+`, so a
  // hyphenated slug resolves in one copy and 404s in the other, silently.
  const PAGES = [
    { route: '/' },
    { route: '/about' },
    { route: '/blog' },
    { route: '/blog/:slug' },
    { route: '/blog/:slug/cv' },
    { route: '/docs/:path*' },
  ]

  it('takes the pages array, or a payload that holds them', () => {
    expect(findPageForRoute(PAGES, '/about').page.route).toBe('/about')
    expect(findPageForRoute({ pages: PAGES }, '/about').page.route).toBe('/about')
  })

  it('an exact route beats a pattern that would also match it', () => {
    expect(findPageForRoute(PAGES, '/blog').page.route).toBe('/blog')
  })

  it('a parametric page matches, and yields its params decoded', () => {
    expect(findPageForRoute(PAGES, '/blog/my-post')).toMatchObject({
      page: { route: '/blog/:slug' },
      params: { slug: 'my-post' },
    })
    expect(findPageForRoute(PAGES, '/blog/caf%C3%A9').params).toEqual({ slug: 'caf\u00e9' })
  })

  it('a page NESTED under a parameter matches by its route, never by a flag', () => {
    expect(findPageForRoute(PAGES, '/blog/ada/cv').page.route).toBe('/blog/:slug/cv')
  })

  it('a catch-all takes the rest of the URL', () => {
    expect(findPageForRoute(PAGES, '/docs/a/b/c').params).toEqual({ path: 'a/b/c' })
  })

  it('⭐ a trailing slash is the SAME route, on both branches', () => {
    // `Website#getPage` has always normalized this; the prefetch copy compared raw
    // strings and so disagreed with the SPA about `/about/`.
    expect(findPageForRoute(PAGES, '/about/').page.route).toBe('/about')
    expect(findPageForRoute(PAGES, '/blog/my-post/').page.route).toBe('/blog/:slug')
  })

  it('CONTROL — an unknown route resolves to nothing, without throwing', () => {
    expect(findPageForRoute(PAGES, '/nope')).toEqual({ page: null, params: {} })
    expect(findPageForRoute(null, '/about')).toEqual({ page: null, params: {} })
    expect(findPageForRoute({}, '/about')).toEqual({ page: null, params: {} })
  })

  it('CONTROL — a param is ONE segment, so a deeper URL is not that page', () => {
    expect(findPageForRoute(PAGES, '/blog/a/b').page).toBe(null)
  })

  it('CONTROL — an empty route is the root, per `normalizeRoute`', () => {
    expect(findPageForRoute(PAGES, '').page.route).toBe('/')
  })
})
