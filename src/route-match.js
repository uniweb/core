/**
 * Dynamic route patterns — the ONE home for how `/blog/:id` matches a path.
 *
 * Why this module exists. The rule was implemented twice and the two copies
 * disagreed. `Website#_matchDynamicRoute` built the pattern with `:(\w+)`;
 * `generate404Html` in `@uniweb/runtime`'s SSR renderer built it with
 * `:[^/]+` and allowed an optional trailing slash. For `:id` they agree, so
 * nothing failed — but for a param name carrying a non-word character
 * (`/blog/:post-id`) the first matched only `post` and left `-id` as a
 * literal, while the second consumed the whole name. Two answers to one
 * question, neither wrong on the routes anyone had tried.
 *
 * That is already bad inside one repo. It is worse across them, because the
 * matcher answers a question more than one program asks: *which page does this
 * path name?* A host that serves a site asks it too, before it renders anything,
 * which is why this leaf can be imported on its own. Two copies
 * that disagree by a single route give two answers to page identity, silently,
 * and only on the paths that have a pattern — which are exactly the interesting
 * ones. So this is a cross-boundary contract, not an implementation detail, and
 * it is exported rather than merely shared.
 *
 * ⛔ This paragraph used to justify itself with a server-rendering story — "the
 * server renders page A and hydration replaces it with page B". That premise is
 * wrong (Diego, 2026-09-04: *the server does not render*) and the argument never
 * needed it: two answers to page identity are a defect wherever the second
 * answer is formed. Do not reintroduce a rendering narrative here; what this
 * module guarantees is that everyone matching a path agrees on the page.
 *
 * Zero-dependency leaf, like `./data-paths.js` and `./locale-config.js`, so a
 * consumer that must not pull core's graph — an edge worker, a build step —
 * can import the subpath `@uniweb/core/route-match` directly.
 *
 * ## The syntax, in full
 *
 * `:param` captures exactly one non-empty path segment, and starts it: literal
 * text may follow the name in its segment (`/files/:name.json`), while a `:`
 * anywhere else in a segment is the character itself (`/Note:-a-thing` is a page,
 * not a pattern). `:param*` — the ONE
 * multi-segment construct, admitted 2026-09-04 by ruling [Diego] for the
 * `[...path]` route folder — captures one or more segments, slashes intact, and
 * only as the FINAL segment of a pattern; anywhere else the `*` is the literal it
 * always was. There are still **no** optional segments (`?`) and **no** regex
 * constraints — a pattern is not a regular expression, and regex metacharacters in
 * a route are escaped to literals before any substitution happens. Matching is
 * anchored and case-sensitive.
 *
 * ⚖️ This module said "deliberately no catch-alls" until 2026-09-04. The reversal
 * is considered, announced to the consumer that imports this leaf before it
 * landed, and narrow: one construct, final segment only, nothing author-named —
 * the build emits `:path*` and nothing else.
 *
 * ## What this module does NOT decide
 *
 * Matching a pattern means *the route exists*. It says nothing about whether
 * the record behind it exists — that is a data question the caller answers
 * later, and a matched pattern with no backing record is a rendered
 * not-found page rather than a route miss. Anything deciding a 404 purely from
 * this module can only answer the first question.
 */

/**
 * Characters allowed in a param NAME — word characters plus the hyphen, so a
 * `[post-id]` route folder round-trips.
 *
 * Deliberately not `[^/]+`: a greedy name would swallow a literal suffix in the
 * same segment, so `/files/:name.json` would capture `name.json` as the param
 * name and leave nothing to match the extension.
 */
const PARAM_NAME = '[A-Za-z0-9_-]+'

/** Regex metacharacters that must survive as literals. `-` is not one of them. */
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g

/**
 * Normalize a route for comparison: collapse a trailing slash, treat an empty
 * route as the root.
 *
 * `/about/` and `/about` are the same route; `/` stays `/`.
 *
 * @param {string} route
 * @returns {string}
 */
export function normalizeRoute(route) {
  if (typeof route !== 'string' || route === '') return '/'
  return route === '/' ? '/' : route.replace(/\/+$/, '') || '/'
}

/**
 * A parameter, wherever a pattern may hold one: `:name` at the START of a segment.
 * Literal text may follow the name in that segment (`/files/:name.json`), and a `:`
 * anywhere else in a segment is the character itself. `lead` is what precedes the
 * `:`, a `/` or the start of the pattern, kept by whoever replaces the parameter.
 */
const PARAM_SOURCE = `(^|/):(${PARAM_NAME})`

/**
 * Whether a route is a dynamic template rather than a concrete path: whether one
 * of its segments starts with a parameter (`/blog/:slug`, `/files/:name.json`,
 * `/docs/:path*`).
 *
 * A route is plain text, so a `:` an author typed into a slug is text too:
 * `/Note:-a-thing` is a page. Until 2026-11-02 this asked whether a route held a
 * `:` at all, so that page left every menu and `/Noteabc` resolved to it.
 *
 * @param {string} route
 * @returns {boolean}
 */
export function isDynamicRoute(route) {
  return typeof route === 'string' && new RegExp(PARAM_SOURCE).test(route)
}

/** The catch-all token, only as a pattern's final segment: `/:path*`. */
const CATCH_ALL = new RegExp(`/:(${PARAM_NAME})\\*$`)
/** A route whose LAST segment is a parameter — the page that addresses one record. */
const RECORD_ROUTE = new RegExp(`/:(${PARAM_NAME})\\*?$`)

/**
 * Compile a route pattern to an anchored regex plus its param names.
 *
 * Exported for callers that match one pattern against many paths and want to
 * compile once — an edge worker checking every request against a site's
 * patterns, for instance.
 *
 * `catchAll` names the `:name*` param when the pattern ends in one, else null —
 * a caller decoding captures needs to know which one may hold slashes.
 *
 * @param {string} pattern - e.g. `/blog/:id`, `/docs/:path*`
 * @returns {{ regex: RegExp, paramNames: string[], catchAll: string|null }}
 */
export function routePatternToRegex(pattern) {
  const paramNames = []
  let head = normalizeRoute(pattern)
  let catchAll = null
  const tail = head.match(CATCH_ALL)
  if (tail) {
    catchAll = tail[1]
    head = head.slice(0, tail.index)
  }
  let source = head
    // Escape first: a `.` in a route is a literal `.`, not "any character".
    .replace(REGEX_SPECIALS, '\\$&')
    // Then each `:name` that starts a segment becomes one non-empty segment capture.
    .replace(new RegExp(PARAM_SOURCE, 'g'), (_, lead, name) => {
      paramNames.push(name)
      return `${lead}([^/]+)`
    })
  if (catchAll) {
    paramNames.push(catchAll)
    // One or more segments; the segments are separated by literal slashes, and
    // an empty segment (`//`) is not a segment.
    source += '/([^/]+(?:/[^/]+)*)'
  }

  return { regex: new RegExp(`^${source}$`), paramNames, catchAll }
}

/**
 * Decode a value that arrived from a URL, falling back to the raw input.
 *
 * Guarded rather than bare, for two independent reasons:
 *
 * A `%` that is not an escape is legitimate content — `/100%-Guide` authored by
 * hand, or a value that has already been decoded once — and `decodeURIComponent`
 * throws `URIError` on those. Falling back to the input keeps such a route
 * matching exactly as well as it did before.
 *
 * And the input is attacker-controlled: `/blog/%zz` is a URL anyone can paste or
 * link. This module is called by hosts that resolve a path to a page *per
 * request*, where a throw out of the matcher is a visitor-triggerable 500 rather
 * than a client-side error. A malformed escape is not a reason to lose an
 * otherwise-good match, so the fallback is the raw capture rather than a miss —
 * a route miss would turn a typo'd escape into a 404 on a page that exists.
 *
 * @param {string} value
 * @returns {string}
 */
export function decodeRouteValue(value) {
  if (typeof value !== 'string' || !value.includes('%')) return value
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Match a concrete path against a route pattern.
 *
 * ```js
 * matchDynamicRoute('/blog/:slug', '/blog/my-post')  // → { params: { slug: 'my-post' } }
 * matchDynamicRoute('/blog/:slug', '/blog/a/b')      // → null  (a param is one segment)
 * matchDynamicRoute('/blog/:slug', '/blog/')         // → null  (a param is non-empty)
 * ```
 *
 * Captured values are decoded, so a path carries percent encoding and the param
 * does not. A malformed escape falls back to the raw capture rather than
 * throwing — see `decodeRouteValue`. This function does not throw.
 *
 * @param {string} pattern - Route pattern with `:param` placeholders
 * @param {string} path - Concrete path to match
 * @returns {{ params: Record<string,string> } | null}
 */
export function matchDynamicRoute(pattern, path) {
  const { regex, paramNames, catchAll } = routePatternToRegex(pattern)
  const match = normalizeRoute(path).match(regex)
  if (!match) return null

  const params = {}
  paramNames.forEach((name, i) => {
    const raw = match[i + 1]
    // A catch-all is decoded PER SEGMENT: an encoded slash inside one segment
    // (`members%2Fada`) stays a value, while the slashes between segments stay
    // structure. Decoding the whole capture at once would conflate the two.
    params[name] = name === catchAll
      ? raw.split('/').map(decodeRouteValue).join('/')
      : decodeRouteValue(raw)
  })
  return { params }
}

/**
 * The three standard variables a multi-segment capture yields — the split rule,
 * ruled 2026-09-04 [Diego]:
 *
 *     /blog/rust/2025/my-post  →  path = rust/2025/my-post   the whole capture
 *                                 dir  = rust/2025           everything before the last segment
 *                                 slug = my-post             the last segment — the record's handle
 *
 * `slug` means the same thing in both route kinds — in `[slug]` it is the whole
 * segment — and `dir` is empty for a single segment, so a query written against
 * one behaves the same under the other.
 *
 * @param {string} capture - a decoded `:path*` value
 * @returns {{ path: string, dir: string, slug: string }}
 */
export function splitPathCapture(capture) {
  const path = typeof capture === 'string' ? capture.replace(/^\/+|\/+$/g, '') : ''
  const segments = path ? path.split('/') : []
  return {
    path,
    dir: segments.slice(0, -1).join('/'),
    slug: segments.length ? segments[segments.length - 1] : '',
  }
}

/**
 * The inverse of `splitPathCapture` — a capture from its directory and its last
 * segment. `dir` may be empty. ⛔ Not a record's URL: a record carries no branch, so its
 * own URL under `[...path]` is its handle alone (`fillRoutePattern`). Until 2026-09-27 this
 * composed a record's placement and handle into one.
 *
 * @param {{ dir?: string|null, slug?: string|null }} parts
 * @returns {string|null} null when there is no slug to name the record by
 */
export function joinPathCapture({ dir, slug } = {}) {
  if (slug === undefined || slug === null || slug === '') return null
  const d = typeof dir === 'string' ? dir.replace(/^\/+|\/+$/g, '') : ''
  return d ? `${d}/${slug}` : String(slug)
}

/**
 * A record's PLACEMENT HANDLE — the segment its folder entry is named by, which is
 * what a `[slug]` route (or the last segment of a `[...path]` one) matches: `$name`,
 * and nothing else.
 *
 * ⭐ `$name` is the name of the record as an entry in its folder [Diego, 2026-09-27]: a
 * host's records service serves it, and the static build gives it as the record file's
 * name. `$`-namespaced because a record's own fields are the author's data, and no field —
 * `slug`, `name` — is the placement. A record that is an entry in no folder — an external
 * API's — has none; its page is found by the field its route query binds the URL to
 * (`routeFieldOf`, below).
 * ⛔ Until 2026-09-27 a record with no `$name` fell back to its `slug` field, which
 * gave one field name a meaning the framework must not assign [Diego, 2026-09-27:
 * "remove any notion that we, runtime/core, read `slug` from a record's field as if it
 * had any meaning to us"].
 *
 * @param {Object} record
 * @returns {string|undefined}
 */
export function recordHandle(record) {
  if (!record || typeof record !== 'object') return undefined
  const name = record.$name
  return typeof name === 'string' && name.length ? name : undefined
}

/**
 * A record's DISPLAY TITLE — what the page about it, and a search result for it, are called.
 *
 * ⭐ ONE RULE, read by every producer of that title (ruled 2026-09-14 [Diego]): the
 * parametric page (`Website._createDynamicPage`, so the SPA and a host's render), the
 * static build's page expansion, and the record search index (`@uniweb/projections`).
 *
 *     title  →  name  →  its folder entry's label (`$label`)  →  the record's handle (`recordHandle`: `$name`)
 *
 * ⭐ This reads the usual names, knowing nothing of the record's type. A type whose data schema says which
 * fields make its title is named by a function of its foundation's, which comes first (`previewFor`,
 * `./data-keys.js`). `$title` is that function's answer, set on a record by what ran beside the
 * foundation for a reader that has none: a search index, `llms.txt` (`recordMarks`, 2026-12-26).
 *
 * ⛔ Until 2026-09-14 a page read `title` alone while the search index read `title || name`,
 * so a record with a `name` and no `title` — a person — titled its search result and
 * left its page carrying the template's own title, which on the site where this was
 * measured was the route token itself: `:slug` (2026-09-14).
 *
 * The label is a link's or a file's display text, and its only name: an `@uniweb/link` record
 * holds its `url` alone, and what it is called is its folder entry's `label`, answered beside it
 * as `$label` (since 2026-09-27). ⛔ Until 2026-12-12 the rule went from `name` to the handle, so
 * the page about a link was titled by its file's name.
 *
 * Only a non-empty string (or a finite number — `title: 2024` in YAML) names a record.
 * A localized map or a rich document is structure this rule cannot render, and
 * `String()` of one is `[object Object]`.
 *
 * @param {Object} record
 * @returns {string|undefined}
 */
export function recordTitle(record) {
  if (!record || typeof record !== 'object') return undefined
  for (const value of [record.$title, record.title, record.name, record.$label, recordHandle(record)]) {
    if (typeof value === 'string' && value.trim() !== '') return value
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return undefined
}

/**
 * A record's SHARED IMAGE — what a link to the page about it shows (its `og:image`).
 *
 * ONE RULE, read where `recordTitle` is: the parametric page (`Website._createDynamicPage`)
 * and the static build's page expansion. It is the record's `image` — the card's picture,
 * which a page names itself from as it does from the card's title — and it takes the
 * place of the page's own `seo.image`, which then serves a record that has none. A site's
 * `seo.image` comes last (`Page.getHeadMeta`).
 *
 * A picture is held as its address, or as a file's details, `{ url, mime, size }`. ⛔ Until 2026-12-27
 * the second was passed over, so a page whose picture was uploaded where its details are kept was
 * shared with the site's. Anything else, such as a localized map, is no address to write in a meta tag.
 *
 * @param {Object} record
 * @returns {string|undefined}
 */
export function recordImage(record) {
  const held = record?.image
  const image = held?.url ?? held?.src ?? held
  return typeof image === 'string' && image.trim() !== '' ? image : undefined
}

/**
 * A record's DESCRIPTION — the line the page about it is described by (its meta description),
 * and the line under it in a search result and in `llms.txt`.
 *
 * ONE RULE, read where `recordTitle` is: the parametric page (`Website._createDynamicPage`), the
 * static build's page expansion, and the record search index (`@uniweb/projections`).
 *
 *     description  →  summary  →  excerpt
 *
 * `$description` comes first, as `$title` does in `recordTitle`: what the record's type says of it.
 * A type that has both a `description` and a `summary` keeps the first for search engines and link
 * previews, and the second for its card. `excerpt` comes last, since a static build can make one from
 * the start of the record's text. ⛔ Until 2026-12-28 a `summary` was passed over, so every page about
 * a record that had one was described by the same words, its template page's own [Diego, 2026-12-28].
 *
 * ⚠️ `describedBy` (`foundation/entity-previews.js`, @uniweb/build) takes the same names in this order,
 * for a type with a function; `build/tests/entity-previews.test.js` holds the two together.
 *
 * Only a non-empty string describes a record. A rich-text field named `description` is a
 * document, which this rule cannot write into a meta tag, so it is passed over for the next.
 * ⛔ Until 2026-11-06 the page and the build took either field as it came, so a rich-text
 * `description` described the page as `[object Object]`, and the search index never read
 * either: its excerpt was the record's strings run together, icon names and colours included,
 * and `llms.txt` described each record's page with it.
 *
 * @param {Object} record
 * @returns {string|undefined}
 */
export function recordDescription(record) {
  if (!record || typeof record !== 'object') return undefined
  for (const value of [record.$description, record.description, record.summary, record.excerpt]) {
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return undefined
}

/**
 * ⭐ THE HEAD OF A PAGE ABOUT ONE RECORD — what the page is called, the line it is described by and the
 * picture a link to it shows — written on the page's data. ONE RULE for both that make such a page: the
 * browser and a host (`Website._createDynamicPage`), and a static build (`expandDynamicPages`).
 *
 * The record's type speaks first (`preview`, what the foundation's function for it answers: `previewFor`,
 * `./data-keys.js`). A title or a picture it leaves empty goes by the usual names (`recordTitle`,
 * `recordImage`). Its line is the function's alone, since that has read those names too: it knows which of
 * them holds Markdown, and `recordDescription`, for a type with no function, takes any as it is. A part left
 * empty stays the page's own.
 *
 * `seo.narrowImage` marks a picture that a wide frame would cut, so a link preview shows it small, beside
 * the text (`twitter:card`, `Page#getHeadMeta`).
 *
 * @param {Object} page - the page's data, changed in place
 * @param {Object} record
 * @param {{ title?: string, description?: string, image?: string, thumbnail?: string }|null} [preview]
 */
export function applyRecordHead(page, record, preview) {
  const title = preview?.title || recordTitle(record)
  const description = preview ? preview.description : recordDescription(record)
  const wide = preview?.image
  const small = !wide && preview?.thumbnail
  const image = wide || small || recordImage(record)
  if (title) page.title = title
  if (description) page.description = description
  // `undefined`, so that a page of a static site's payload carries the mark only where it says something.
  if (image) page.seo = { ...page.seo, image, narrowImage: small ? true : undefined }
}

/**
 * What a record leaves with for a reader that runs with no foundation, such as a search index or
 * `llms.txt`: its title and its line as its type says them, for `recordTitle` and `recordDescription`
 * to read first. A part the type says nothing of is left out.
 *
 * @param {{ title?: string, description?: string }|null|undefined} preview
 * @returns {{ $title?: string, $description?: string }}
 */
export function recordMarks(preview) {
  return { ...(preview?.title && { $title: preview.title }), ...(preview?.description && { $description: preview.description }) }
}

/**
 * The record field a route param is matched on — ONE MAP, read by the local match
 * (`routeParamValue`, below) and by the records service's record question (`match`,
 * `./detail-url.js`), so the two lanes cannot disagree about what a folder's name
 * means. Ruled 2026-09-11 [Diego]:
 *
 *     [slug], [...path]  →  $name   the record's handle (a `[...path]` page's param is `slug`)
 *     [uuid]             →  $uuid   the record's identity
 *     [anything]         →  anything, the record's own field of that name
 *
 * @param {string} paramName
 * @returns {string}
 */
export function routeRecordKey(paramName, field = null) {
  if (paramName === 'slug') return typeof field === 'string' && field ? field : '$name'
  if (paramName === 'uuid') return '$uuid'
  return paramName
}

/**
 * The value a record carries for a route param, by `routeRecordKey`'s map. The handle
 * is `$name` alone (`recordHandle`); the identity falls back to the plain `uuid` field a
 * source without `$uuid` carries — so a remote API that routes `[uuid]` on its own
 * `uuid` field keeps matching (ruled 2026-09-11).
 *
 * ⛔ Every reader that matches a delivered record to a route param goes through
 * this — the entity store, the website's parametric page, the static build's
 * expansion, the kit's detail hook, the href encoder below. Until 2026-09-04 each
 * read `item[paramName]` directly, so a record served with `$name` and no `slug`
 * matched nothing: a template page on a live lane rendered `[]` and a list linked
 * to no record.
 *
 * @param {Object} record
 * @param {string} paramName
 * @returns {*}
 */
export function routeParamValue(record, paramName, field = null) {
  if (!record || typeof record !== 'object') return undefined
  if (paramName === 'slug') return typeof field === 'string' && field ? record[field] : recordHandle(record)
  if (paramName === 'uuid') {
    const id = record.$uuid
    return typeof id === 'string' && id.length ? id : record.uuid
  }
  return record[paramName]
}

/**
 * Every value a record offers for a route's param, as strings — one for a scalar,
 * one per member for a `multi` field.
 *
 * ⭐ A `multi` FIELD MATCHES MEMBER-WISE (ruled 2026-09-12 [Diego]: *"if the code is
 * natural for backend, I think it can be useful to match member-wise"*), and the
 * case it is for is not tag pages: it is a Model field TYPED `multi` that holds one
 * value — `department: ['biology']` — which an author routes as `[department]` and
 * thinks of as a scalar. Matched whole, that page silently renders not-found.
 *
 * ⛔ A ROUTE FIELD THAT IS NOT UNIQUE MAKES TIES NORMAL. Two records holding `'a'`
 * both claim `/tags/a`; the first wins, and *which* is first is this lane's order —
 * the build's record order here, the service's storage order on a hosted site. They
 * can differ, with no error on either. The static build warns when two records claim
 * one route; `docs/reference/dynamic-routes.md` says it plainly.
 *
 * Empty and duplicate members drop, so a record can never claim `/tags/` or the same
 * route twice. ⚠️ `undefined` drops too — it used to stringify to `'undefined'` and
 * match a URL segment spelled that way.
 *
 * @param {Object} record
 * @param {string} paramName
 * @returns {string[]} the values, in the record's own order
 */
export function routeParamValues(record, paramName, field = null) {
  return stringValues(routeParamValue(record, paramName, field))
}

/**
 * Every value a record holds under a record KEY — `$name`, `$uuid`, or a field of its own —
 * as strings, member-wise: what a `narrow.match` key (`routeRecordKey`'s output) is compared
 * with. ⛔ Not `routeParamValues` over a param name: a field called `slug` is the author's data,
 * while the param `slug` names the record's `$name`.
 *
 * @param {Object} record
 * @param {string} key
 * @returns {string[]}
 */
export function recordKeyValues(record, key) {
  if (!record || typeof record !== 'object') return []
  if (key === '$name') return stringValues(recordHandle(record))
  if (key === '$uuid') return stringValues(routeParamValue(record, 'uuid'))
  return stringValues(record[key])
}

function stringValues(raw) {
  const out = []
  for (const value of Array.isArray(raw) ? raw : [raw]) {
    if (value === undefined || value === null || value === '') continue
    const text = String(value)
    if (text === '' || out.includes(text)) continue
    out.push(text)
  }
  return out
}

/**
 * Does this record answer to this value for the route's param? The one comparison
 * every lane makes — the SPA, the prefetch, the static build — so a URL that finds a
 * record in one cannot miss it in another. Compared as STRINGS: a URL segment is
 * text, so `'42'` matches a field holding `42`.
 *
 * @param {Object} record
 * @param {string} paramName
 * @param {string|number} value - the URL segment
 * @param {string|null} [field] - the field the route query binds `:slug` to (`routeFieldOf`)
 * @returns {boolean}
 */
export function matchesRouteParam(record, paramName, value, field = null) {
  const target = String(value)
  return routeParamValues(record, paramName, field).some((held) => held === target)
}

/**
 * The record field a route query binds the URL's last segment to — `where: { code: ':slug' }`
 * → `code` — or null when it binds none.
 *
 * ⭐ A PARAMETRIC PAGE'S RECORD IS ITS ROUTE QUERY'S TO FIND [Diego, 2026-09-27: "it's put to a
 * parametric query to choose"]. By default a `[slug]` page (and a `[...path]` page's last segment)
 * names a record by its `$name`, the name it has as an entry in its folder. A query whose records
 * are named otherwise — an external API's, which are entries in no folder — says which of their
 * fields the URL names by binding the segment in its own `where`; the page then matches that
 * field, its records link by it, and a static build expands over it. On the query's own page the
 * clause drops, since no URL binds it. Only a top-level clause whose whole value is `:slug` counts.
 *
 * @param {Object|null} decl - a query declaration (`config.queries[<name>]`)
 * @returns {string|null}
 */
export function routeFieldOf(decl) {
  const where = decl && typeof decl === 'object' ? decl.where : null
  if (!where || typeof where !== 'object' || Array.isArray(where)) return null
  for (const [key, value] of Object.entries(where)) {
    if (value === ':slug' && key !== 'and' && key !== 'or' && key !== 'not' && !key.startsWith('$')) return key
  }
  return null
}

/**
 * A parametric page's route binding — the param the record is matched on, its
 * value, and the route VARIABLES a query may reference. ONE implementation, for
 * the SPA (`Website._createDynamicPage`), the prefetch and the static build.
 *
 * The variables are always the three standard names (ruled 2026-09-04 and
 * 2026-09-11 [Diego]; no others):
 *
 *   - `[...path]` splits its capture — `:path` the whole of it, `:dir` all but the
 *     last segment, `:slug` the last (`splitPathCapture`);
 *   - any other param is ONE segment used as is: `:slug` holds it, `:path` equals
 *     it, and `:dir` is empty — which drops a clause that binds it.
 *
 * The raw params ride along under their own names, for a component reading
 * `block.dynamicContext.params`; a query cannot reference them.
 *
 * `paramName` is the page's declared one when it has it. A page nested inside a
 * parametric page (`/members/:slug/cv`) has no bracket of its own and binds the
 * DEEPEST param of its route — its nearest parametric ancestor's.
 *
 * @param {string} pattern - the page's route pattern (`/members/:slug`, `/docs/:path*`)
 * @param {Record<string,string>} params - what `matchDynamicRoute` captured
 * @param {string|null} [paramName] - the page's declared param
 * @returns {{ paramName: string|null, paramValue: string|undefined, variables: Object }}
 */
export function routeBinding(pattern, params = {}, paramName = null) {
  const { catchAll } = routePatternToRegex(pattern)
  const name = routeParamName(pattern, paramName)
  if (catchAll && params[catchAll] !== undefined) {
    const parts = splitPathCapture(params[catchAll])
    return { paramName: name, paramValue: parts.slug, variables: { ...params, ...parts } }
  }
  const value = name ? params[name] : undefined
  if (value === undefined) return { paramName: name, paramValue: undefined, variables: { ...params } }
  return { paramName: name, paramValue: value, variables: { ...params, path: value, dir: '', slug: value } }
}

/**
 * The param a parametric page's record is matched on: the page's declared one;
 * else `slug` under `[...path]` (the record is its handle, the capture's last
 * segment); else the route's DEEPEST param — a page nested inside a parametric
 * page binds its nearest parametric ancestor's.
 *
 * @param {string} pattern
 * @param {string|null} [declared]
 * @returns {string|null}
 */
export function routeParamName(pattern, declared = null) {
  const { paramNames, catchAll } = routePatternToRegex(pattern)
  if (declared && paramNames.includes(declared)) return declared
  if (catchAll) return declared || 'slug'
  if (declared && !paramNames.length) return declared
  return paramNames.length ? paramNames[paramNames.length - 1] : (declared || null)
}

/**
 * The page a page's data inherits from — THE ONE RULE for a page's parent, used by
 * the object graph (`Website.buildPageHierarchy`), the prefetch and the static
 * build, so what a section inherits and what a parametric page's URL narrows are
 * read off the same parent in every lane.
 *
 * The declared parent (`pages[].parent`, which our collector writes) when it names
 * a page; otherwise the route minus its last segment — a `:param` or `:path*` token
 * included — when a page holds that route. A top-level page has none: the homepage
 * is not everyone's parent.
 *
 * ⛔ Measured 2026-09-11, before this existed: the prefetch read the declared field
 * only, so on a payload without it `/members/alice` resolved no configs at all,
 * while the SPA inferred `/members` and fetched the list and the record itself.
 *
 * @param {string} route
 * @param {Object} options
 * @param {string|null} [options.declared] - the parent route the payload declares
 * @param {(route: string) => boolean} options.has - whether a page holds a route
 * @returns {string|null} the parent's route, or null
 */
export function parentRouteOf(route, { declared = null, has } = {}) {
  if (typeof has !== 'function' || typeof route !== 'string') return null
  if (typeof declared === 'string' && declared && declared !== route && has(declared)) return declared
  const r = normalizeRoute(route)
  const cut = r.lastIndexOf('/')
  if (cut <= 0) return null
  const up = r.slice(0, cut)
  return has(up) ? up : null
}

/**
 * The base route a record's URL composes onto, for a page that ADDRESSES ONE RECORD —
 * or null when the page is not one.
 *
 * `/blog/:slug` → `/blog` · `/docs/:path*` → `/docs` · `/:slug` → `/`.
 *
 * ⭐ **The selection is the point, not the slicing.** A page addresses a record only
 * when its route ENDS in a parameter. ⛔ A page nested inside a parametric one —
 * `/members/:slug/cv` — does not, and returns null: composing a record onto it would
 * produce `/members/:slug/alice`, a URL that ranks in an index and 404s on click
 * (the failure a host measured in its own fixture, 2026-09-12). A static page
 * returns null too, so a page that merely fetches to render itself contributes
 * nothing to a record index.
 *
 * Written for `@uniweb/projections`' `recordRoutes`, which pairs it with
 * `routeQuery` to answer *which of a site's queries become detail pages, and at what
 * base URL* — one mapping a consumer can call instead of re-deriving from page data.
 *
 * @param {string} route - a page's route, parametric or not
 * @returns {string|null} the base route, or null when the page addresses no record
 */
export function recordRouteBase(route) {
  if (typeof route !== 'string') return null
  const r = normalizeRoute(route)
  if (!RECORD_ROUTE.test(r)) return null
  const cut = r.lastIndexOf('/')
  return cut <= 0 ? '/' : r.slice(0, cut)
}

/**
 * Fill a route pattern's params from a record — the ONE encoder for a record's href.
 *
 * `/blog/:slug` + `{ slug: 'a post' }` → `/blog/a%20post`. Every value is
 * `encodeURIComponent`-ed, because the output is a URL: it is compared against
 * `location.pathname` (`isActive(item.$route)`) and matched back through
 * `matchDynamicRoute`, which decodes what it captures. A raw interpolation and an
 * encoded one compare unequal on the first slug with a space — and they used to
 * both exist: the build baked `${base}/${item.slug}` raw into `/data/*.json` while
 * the runtime interpolated with encoding, and which one a site got was
 * lane-dependent (measured 2026-09-04). The build bakes no link since 2026-09-14;
 * the runtime's `$route` and a search index's record URL both call this.
 *
 * ⛔ NOT for a file path. The SSG writes `dist/<route>/index.html` from the DECODED
 * value on purpose — a server decodes the request path before looking a file up,
 * so `Ada%20Lovelace` on disk would 404 for `/team/Ada%20Lovelace`. A URL and a
 * filesystem path are different jobs that are supposed to encode differently.
 *
 * Returns `null` — never a partial href — when a param has no value on the
 * record, so a caller degrades to "no link" rather than emitting a broken one.
 *
 * @param {string} pattern - a route pattern with `:param` placeholders
 * @param {Object} values - a record, read by param name
 * @param {{ field?: string|null }} [options] - `field`: the record field `:slug` is filled from
 *   when the route query binds it (`routeFieldOf`); by default the record's `$name`
 * @returns {string|null}
 */
export function fillRoutePattern(pattern, values, { field = null } = {}) {
  if (typeof pattern !== 'string' || !values || typeof values !== 'object') return null
  let missing = false
  let head = pattern
  let tailHref = ''
  const tail = pattern.match(CATCH_ALL)
  if (tail) {
    // ⭐ A catch-all is filled with the record's handle ALONE — one segment, whatever it
    // contains (a `/` inside it is a value). A record carries no branch [Diego,
    // 2026-09-27], so its own URL under `[...path]` is the one it has under `[slug]`:
    // `/logbook/<name>`. A URL that names a directory still reaches the page, and
    // `scope: :dir` is what makes the directory count. ⛔ Until 2026-09-27 this prefixed the
    // record's `path`, so one record was linked at `/logbook/field/river-survey` on a static
    // site and at `/logbook/river-survey` where a records service, which answers no branch,
    // served it.
    const [handle] = routeParamValues(values, 'slug', field)
    if (handle === undefined) return null
    tailHref = '/' + encodeURIComponent(String(handle))
    head = pattern.slice(0, tail.index)
  }
  const href = head.replace(new RegExp(PARAM_SOURCE, 'g'), (_, lead, name) => {
    // ⭐ THE FIRST MEMBER of a `multi` field — a record has ONE canonical href, and
    // every member routes to it (`routeParamValues`). Baked whole, a `['a','b']`
    // field produced `/tags/a%2Cb`, a URL no lane matches.
    const [value] = routeParamValues(values, name, name === 'slug' ? field : null)
    if (value === undefined) {
      missing = true
      return lead
    }
    return lead + encodeURIComponent(value)
  })
  return missing ? null : href + tailHref
}

/**
 * Strip a locale prefix from a route.
 *
 * Pages are stored with unprefixed routes — the locale is a URL concern, not
 * part of a page's identity — so a lookup has to remove it first. The default
 * locale carries no prefix, which is why it is a no-op there.
 *
 * `/fr` and `/fr/` both mean the locale's home page.
 *
 * @param {string} route
 * @param {string|null} activeLocale
 * @param {string|null} defaultLocale
 * @returns {string}
 */
export function stripLocalePrefix(route, activeLocale, defaultLocale) {
  if (typeof route !== 'string') return '/'
  if (!activeLocale || activeLocale === defaultLocale) return route

  const prefix = `/${activeLocale}`
  if (route === prefix || route === `${prefix}/`) return '/'
  if (route.startsWith(`${prefix}/`)) return route.slice(prefix.length)
  return route
}

/**
 * ⭐ **THE PAGE A ROUTE NAMES — one rule, for every lane that asks the question.**
 *
 * Exact match first, then the parametric pages in page order, which is the order
 * `Website#getPage` uses in the SPA. Captured params are decoded by
 * `matchDynamicRoute` (a catch-all per segment), so the values are what a site's
 * query binds against.
 *
 * ⛔ **Why this is a leaf rather than a thing each lane composes.** More than one
 * lane asks *which page does this path name* — the SPA, the runtime's server-side
 * prefetch, and a host's router. Our leaves (`normalizeRoute`, `isDynamicRoute`,
 * `routePatternToRegex`) were importable and the RULE was not, so a consumer
 * imported the parts and wrote the composition itself. **A renamed export breaks
 * loudly; a re-implemented rule drifts silently.** A hand-written matcher spelled
 * `:(\w+)` accepts a different param alphabet than our `[A-Za-z0-9_-]+`, so a
 * hyphenated slug resolves in one copy and 404s in the other, with nothing failing
 * anywhere. Import this; do not rebuild it.
 *
 * ⚠️ **A trailing slash is the same route, on BOTH branches** (`normalizeRoute`),
 * which is what `Website#getPage` has always done. The runtime's own prefetch copy
 * compared raw strings until 2026-09-12 and so disagreed with the SPA about
 * `/about/` — the exact class of split this function exists to end.
 *
 * ⚖️ Matching is not resolving: a hit means the ROUTE exists. Whether the record
 * behind a parametric page exists is a data question answered later.
 *
 * ⚠️ **It is a SUBSET of `Website#getPage`, not the whole rule.** It strips no locale
 * prefix, reverse-translates no route (`config.i18n.routeTranslations`), matches no
 * index page by its nav route, and promotes no folder to its `isIndex` child —
 * `getPage` does all four. So for a localized URL, or a folder with an index child,
 * the two can name different pages. *(This comment called it "one rule, for every
 * lane" without that caveat until 2026-09-30.)*
 *
 * @param {Array<Object>|{pages?: Array<Object>}} source - the pages, or a payload holding them
 * @param {string} route - the concrete path
 * @returns {{ page: Object|null, params: Record<string,string> }} `page` is null when nothing matches
 */
export function findPageForRoute(source, route) {
  const pages = Array.isArray(source) ? source : source?.pages
  const list = Array.isArray(pages) ? pages : []
  const wanted = normalizeRoute(route)

  for (const page of list) {
    if (typeof page?.route === 'string' && normalizeRoute(page.route) === wanted) return { page, params: {} }
  }
  for (const page of list) {
    if (typeof page?.route !== 'string' || !isDynamicRoute(page.route)) continue
    const hit = matchDynamicRoute(page.route, wanted)
    if (hit) return { page, params: hit.params }
  }
  return { page: null, params: {} }
}
