/**
 * WHAT A PAGE NEEDS — the one rule, and the two ways to run it.
 *
 * ⭐ *Which requests does rendering this block need, and what does its component receive?* The
 * answer has four parts, and this module is all four in one place:
 *
 *   - **(a) levels** — `fetchLevels`: which fetches reach a block at all.
 *   - **(b) fills** — `blockFills`: which of them fills each key the component declares
 *     (`fillDeclaredKeys`, `./data-keys.js`), and the resolved config of each.
 *   - **(c) requests** — `keyProgram`: what a filling fetch asks on THIS page, by `current:`.
 *   - **(d) assembly** — the same program: how each answer becomes the key's value.
 *
 * ⭐ **(c) is written in STEPS, because one request depends on an answer.** Off the records
 * service, a parametric page's record is FOUND in its query's set and only then asked for in full,
 * so the second request cannot be worked out before the first is answered. A flat list of configs
 * computed up front cannot express that — it has to guess, and the guess is wrong wherever the
 * record's own fields name the address (measured 2026-09-19: an `[id]` route with a `deferred:`
 * query asked for `{slug}` unfilled). A generator says it once, and both drivers get it.
 *
 * ⛔ **Two drivers, never two rules.** `runPlanSync` answers from the cache alone — SSR, and the
 * browser's first render — and stops at the first miss, which is what `pending` means. `runPlan`
 * dispatches. They differ in where an answer comes from and in nothing else, so a render cannot
 * look for something its fetch never asked for.
 *
 * It replaces several copies of this rule, each of which got something wrong, and a
 * contract test holds the import boundary that stops the next one.
 *
 * @module
 */

import { resolveFetchConfigs, fetchEntries, routeSelection, currentFor, othersView, othersOf, siteReaches, pageRouteQuery } from './fetch-config.js'
import { fillDeclaredKeys, declaredKeys } from './data-keys.js'
import { matchesRouteParam } from './route-match.js'
import { buildDetailConfig } from './detail-url.js'

/**
 * (a) The fetches that reach a block, most specific first: its own, its page's, its parent page's,
 * a nested page's route binding, and the site's where it reaches.
 *
 * ⭐ A page nested inside a parametric page receives its capturing page's route binding — the
 * cascade reaches one parent up, and the binding may sit above that. Its key only; the rest does
 * not cascade. The site's binding reaches a layout area and a top-level page's sections, and
 * nothing deeper (`siteReaches`, which is why this takes the parent PAGE and not its fetch).
 *
 * Plain data in and out, so a caller holding payload objects gets the same answer as one holding
 * the object graph.
 *
 * ⭐ `includeRoute` is for a caller looking for the PAGE'S OWN record rather than feeding a section:
 * the route query's declaration may sit on a section, and so be in no other level, and the page
 * still has to find the record it is about. A block sees that declaration only when it is nested,
 * because otherwise it is already among the levels above.
 *
 * @param {Object} where
 * @param {*} [where.own] - the block's own `fetch`
 * @param {*} [where.page] - its page's `fetch`
 * @param {Object|null} [where.parent] - its parent PAGE, or null
 * @param {{ config: *, nested: boolean }|null} [where.route] - the page's route query
 * @param {*} [where.site] - the site's `fetch`
 * @param {boolean} [where.includeRoute] - include the route query's declaration wherever it came from
 * @returns {Array<*>} one level each, falsy where a level declares nothing
 */
export function fetchLevels({ own = null, page = null, parent = null, route = null, site = null, includeRoute = false } = {}) {
  return [
    own,
    page,
    parent?.fetch ?? null,
    includeRoute || route?.nested ? route?.config ?? null : null,
    siteReaches(parent) ? site : null,
  ]
}

/**
 * (b) Each declared key paired with the fetch that fills it, resolved.
 *
 * ⭐ A declared key the block already HOLDS — a tagged data block, or its own fetch's prerendered
 * answer under that name — is not filled from a request. `held` carries it, and only for the first
 * fetch of that key reaching the block: the one whose answer a build put there.
 *
 * Each filling fetch is resolved on its own, so two fetches of one `as` can fill two keys.
 *
 * @param {Object} input
 * @param {Array<[string, string|null, boolean, boolean]>} input.declared - `declaredKeys(meta)`
 * @param {Array<*>} input.levels - `fetchLevels`
 * @param {Object} [input.holds] - what the block already holds, by key
 * @param {Object|null} [input.queries] - the site's `config.queries`
 * @param {Object} [input.options] - what each fetch is resolved with (`resolveFetchConfigs`)
 * @returns {Map<string, { cfg: Object, held: *, whole: boolean, single: boolean }>} declared key → its
 *   filling config, and its two flags — whether its component expects whole records, and one record —
 *   in the order `declared` lists the keys
 */
export function blockFills({ declared, levels, holds = {}, queries = null, options = {} }) {
  const out = new Map()
  if (!declared || declared.length === 0) return out

  // A key the block holds is filled from what it holds (`@uniweb/runtime`'s prepare-props), except a key
  // that expects whole records and holds only briefs — a static build's prerendered list — which is
  // planned, so its records are completed whole (`keyProgram`).
  const wholeKeys = new Set(declared.filter(([, , whole]) => whole === true).map(([key]) => key))
  const fills = fillDeclaredKeys(declared, levels, {
    queries,
    held: declared.map(([key]) => key).filter((key) => holds[key] !== undefined && !(wholeKeys.has(key) && isBriefList(holds[key]))),
  })
  // where the first fetch of each key reaching the block sits — the one a held answer belongs to
  const firstOfKey = new Map()
  levels.forEach((level, at) => fetchEntries(level).forEach((fetch, index) => {
    if (!firstOfKey.has(fetch.as)) firstOfKey.set(fetch.as, `${at}:${index}`)
  }))

  const flags = new Map(declared.map(([key, , whole, single]) => [key, { whole: whole === true, single: single === true }]))
  for (const [key, { fetch, level, index }] of fills) {
    const cfg = resolveFetchConfigs([fetch], options).get(fetch.as)
    if (!cfg) continue
    const held = firstOfKey.get(fetch.as) === `${level}:${index}` ? holds[fetch.as] : undefined
    out.set(key, { cfg, held, ...flags.get(key) })
  }
  return out
}

/**
 * ⭐ (a) AND (b) READ OFF THE OBJECT GRAPH — a Block of a Website, where the two functions above take
 * plain data. The entity store fills a section by these (`EntityStore`), and a caller reporting what a
 * section received asks them too (`@uniweb/runtime`'s `section-records.js`, for a page's Markdown):
 * one reading of the graph, so the two cannot name different fetches. ⛔ Do not spell the levels out
 * anywhere else: every lane that has needed this answer has written its own list, and each list has
 * drifted.
 *
 * Each takes a Block, or an object shaped like one where it reads it (`fetch`, `page`, `website`,
 * `dynamicContext`, `heldData`): the store asks for a page's own record with such a probe.
 */

/**
 * The ROUTE QUERY of a block's page — the query its URL names one record of — worked out from the
 * same sources the levels read, at the page that captured the URL's variable (`pageRouteQuery`,
 * `./fetch-config.js`): its fetch, its parent's, the site's, and, when none of those declares one,
 * the key its sections share. So what a section receives and what the URL narrows are read off one
 * walk and cannot disagree.
 *
 * ⛔ This was `dynamicContext.schema`, stored on the page by whoever built it — the SPA from
 * `parentSchema`, the static build from the parent's first prerendered fetch — a stored copy of a
 * derived answer, computed by a different rule from the one sections are fed by. Deleted 2026-09-11
 * [Diego].
 *
 * @param {Object} block
 * @returns {{ key: string, config: Object, nested: boolean }|null} null off a parametric page, or when
 *   it has no route query
 */
export function blockRouteQuery(block) {
  const dynamicContext = block.dynamicContext || block.page?.dynamicContext
  if (!dynamicContext || !block.page) return null
  return pageRouteQuery(block.page, {
    // a concrete page carries its template's route; its ancestors are templates, or
    // pages the static build expanded, which carry theirs the same way
    routeOf: (p) => p?.dynamicContext?.templateRoute ?? p?.route,
    parentOf: (p) => p?.parent ?? null,
    fetchOf: (p) => p?.fetch,
    sectionsOf: (p) => p?._bodySections,
    site: block.website?.config?.fetch,
  })
}

/**
 * The options each fetch of a block is resolved with. The rule applied to a fetch (locale
 * normalization, route variables, the record files' pattern) lives in `./fetch-config.js`, shared
 * with every other host that has to answer the same question. Do not re-inline it — divergence
 * between copies is what the extraction exists to prevent.
 *
 * @param {Object} block
 * @returns {Object} what `resolveFetchConfigs` takes
 */
export function blockFetchOptions(block) {
  const website = block.website
  const dynamicContext = block.dynamicContext || block.page?.dynamicContext
  // The route's variables, for a query that binds `:path` / `:dir` / `:slug` —
  // `routeBinding`'s, carried as `params` by every parametric page this runtime
  // or its build makes. A page that carries only its capture gets the same three
  // names from it: one segment is `:slug` and `:path`, with no `:dir`.
  const variables = dynamicContext
    ? (dynamicContext.params ?? (dynamicContext.paramValue !== undefined
        ? {
            [dynamicContext.paramName]: dynamicContext.paramValue,
            path: dynamicContext.paramValue,
            dir: '',
            slug: dynamicContext.paramValue,
          }
        : null))
    : null
  return {
    locale: website?.getActiveLocale?.() ?? null,
    defaultLocale: website?.getDefaultLocale?.() ?? null,
    // ⚠️ `queries`, matching `resolveFetchConfigs`. This passed `collections`
    // after the payload key was renamed — a dead option name, silently: the
    // resolver simply saw no queries and stopped injecting `detail:`.
    queries: website?.config?.queries ?? null,
    // The host's services; its `records` row is the live-records lane.
    // Absent on every static site and on local dev, which is why
    // `resolveQuerySource` treats absence as the ordinary case and reads
    // the compiled artifact without comment.
    services: website?.config?.services ?? null,
    variables,
  }
}

/**
 * ⭐ WHAT THIS SECTION RECEIVES, AND FROM WHICH FETCH — ruled 2026-09-14 [Diego]: (b) for a Block.
 * The keys its component declares and its foundation's (`website.declaredKeys`), each paired with the
 * fetch that fills it by the one rule (`fillDeclaredKeys`, automatic `as`) over the levels that reach
 * the block (`fetchLevels`). A declared key the block already holds — a tagged data block, or its own
 * fetch's prerendered answer under that name — is not filled from a request, and a fetch that fills no
 * declared key is not asked. Each filling fetch is resolved on its own, so two fetches of one `as` can
 * fill two keys.
 *
 * ⭐ `held` is the answer the block already holds for a filling fetch, under the fetch's own key: a
 * static build prerenders a section's own fetch into its content by `as`, so a component that names
 * the key differently still receives it without the browser asking again. Only for the first fetch of
 * that key reaching the block — the one whose answer a build put there.
 *
 * ⛔ Until 2026-09-14 every fetch reaching the block was resolved and delivered under its `as` — the
 * first per key — whether the component read it or not, and a component declaring its key under
 * another name received nothing.
 *
 * @param {Object} block
 * @param {Object|null} meta - its component's runtime meta
 * @param {{ key: string, config: Object, nested: boolean }|null} [route] - its page's route query,
 *   when the caller has worked it out already (`blockRouteQuery`)
 * @returns {Map<string, { cfg: Object, held: *, whole: boolean, single: boolean }>} `blockFills`'
 *   answer: declared key → the resolved config of the fetch that fills it (its `as` among it), and the
 *   answer the block holds for it (undefined when none)
 */
export function blockFillsOf(block, meta, route = blockRouteQuery(block)) {
  const website = block.website
  const page = block.page
  return blockFills({
    declared: website?.declaredKeys ? website.declaredKeys(meta) : declaredKeys(meta?.data),
    levels: fetchLevels({
      own: block.fetch,
      page: page?.fetch,
      parent: page?.parent ?? null,
      route,
      site: website?.config?.fetch,
    }),
    holds: block.heldData || {},
    queries: website?.config?.queries ?? null,
    options: blockFetchOptions(block),
  })
}

/**
 * The plan for a parametric page's OWN record — its route query's program under `current: only` —
 * read off the graph: the question the page's data step asks (`EntityStore#fetchPageRecord`), and the
 * one `heldPageRecord` answers from what is held.
 *
 * @param {Object} page - a concrete parametric page (it carries `dynamicContext`)
 * @param {Object} where
 * @param {Object} where.website
 * @param {Function} [where.peekRecord] - the record index, for the R1 gate
 * @returns {{ key: string, plan: Map<string, Generator> }|null} null off a parametric page, or when
 *   its route query resolves to nothing
 */
export function pageRecordPlan(page, { website, peekRecord = null } = {}) {
  const dynamicContext = page?.dynamicContext
  if (!dynamicContext) return null
  // A block-shaped probe standing for the page itself: its levels, its route query.
  const probe = { fetch: null, page, website, dynamicContext: null }
  const route = blockRouteQuery(probe)
  const cfg = route && pageRecordConfig({
    pageFetch: page.fetch,
    parent: page.parent ?? null,
    route,
    site: website?.config?.fetch,
    options: blockFetchOptions(probe),
  })
  if (!cfg) return null
  return {
    key: route.key,
    plan: planFor(new Map([[route.key, { cfg }]]), {
      dynamicContext,
      route,
      // The page is about ONE record, whatever a section's `current:` says.
      current: 'only',
      peekRecord,
    }),
  }
}

/**
 * A parametric page's own record, from what is held: the answer `pageRecordPlan`'s question got,
 * read back after the page's data step. For a caller reporting what a page held, a record page's
 * Markdown among them (`@uniweb/runtime`'s `section-records.js`).
 *
 * @param {Object} page
 * @param {Object} where
 * @param {Object} where.website
 * @param {(request: Object) => ({ data: * }|null|undefined)} where.peek - the cache
 * @param {Function} [where.peekRecord] - the record index
 * @returns {Object|null|undefined} the record; null when the route names none (its answer is `[]`);
 *   undefined off a parametric page, or when nothing held answers the question
 */
export function heldPageRecord(page, { website, peek, peekRecord = null } = {}) {
  const asked = pageRecordPlan(page, { website, peekRecord })
  if (!asked) return undefined
  const out = runPlanSync(asked.plan, { peek })
  const found = out.status === 'ready' ? out.data?.[asked.key] : undefined
  if (found === undefined) return undefined
  return Array.isArray(found) ? (found[0] ?? null) : found
}

/**
 * The fetch a parametric page's OWN record is asked for with — its route query, resolved.
 *
 * ⭐ A page's existence is not a section's business: it is asked whether or not a section declares
 * the route key, which is why this is its own entry point and why the levels include the route
 * query's declaration wherever it came from (`includeRoute`). Its two callers — the page naming
 * itself from the cache, and a host's data step asking for it — cannot drift apart.
 *
 * @param {Object} where
 * @param {*} [where.pageFetch] - the parametric page's own `fetch`
 * @param {Object|null} [where.parent] - its parent page
 * @param {{ key: string, config: * }} where.route - its route query (`pageRouteQuery`)
 * @param {*} [where.site] - the site's `fetch`
 * @param {Object} [where.options] - what the fetch is resolved with (`resolveFetchConfigs`)
 * @returns {Object|undefined} the resolved config, or undefined when the page declares none
 */
export function pageRecordConfig({ pageFetch = null, parent = null, route, site = null, options = {} }) {
  if (!route?.key) return undefined
  return resolveFetchConfigs(
    fetchLevels({ page: pageFetch, parent, route, site, includeRoute: true }),
    { ...options, schemas: [route.key] },
  ).get(route.key)
}

/** The record a parametric page is about — the one `current: only` delivers. */
function isPageRecord({ paramName, paramValue }, field = null) {
  return (item) => matchesRouteParam(item, paramName, paramValue, field)
}

/**
 * The record held under an identity IN FULL, or null — the R1 gate. A record with no identity
 * (`$uuid`) is never indexed, so the answer for it is null and the detail request proceeds.
 */
function heldWhole(peekRecord, match) {
  const id = match?.$uuid
  if (typeof id !== 'string' || !id || typeof peekRecord !== 'function') return null
  const held = peekRecord(id)
  return held?.whole === true ? held.record : null
}

/**
 * (c) + (d) One declared key's program: the requests it needs, in order, and what its answers
 * become. Each `yield` is a request — or a list of requests asked together — and what comes back is
 * `{ data, error }` (a list of them for a list) — a driver dispatching may report an error, a driver
 * reading the cache never does, because the cache holds answers only.
 *
 * ⭐ **What is asked follows what the component expects** (`whole`, from its `data:` —
 * `{ schema, whole: true }`; ruled 2026-09-27 [Diego]). Briefs by default: the records service's
 * question as it is, a compiled file's list, and on a parametric page the record FOUND in its query's
 * set. Whole records when declared: the question carries `whole: true`, and a list off the service is
 * followed by each record's own request. A key declared whole that cannot be filled whole — its
 * source has no request for one record — is `null`: the contract cannot be met. An external query's
 * records have no data schema and so no brief: what its source answers is each record whole.
 *
 * ⭐ **And how many** (`single`, ruled 2026-10-07 [Diego]): a key that holds one record asks for one —
 * the binding's question cut to its first record (`narrow.limit: 1`), so a whole one is fetched whole
 * alone, never each record of the set. The answer is still a list, of one or none, which the runtime
 * makes the record or `null` (`runtime/src/prepare-props.js`). A parametric page's record is found in
 * the query's whole set as before: `current: only` asks for one already.
 *
 * ⛔ **A failed request delivers NOTHING under its key, and says so.** The key is absent from the
 * returned value and the message rides on `error`, because `[]` is a value: a request that failed
 * must not be indistinguishable from a query with no records. ⛔ Until 2026-09-27 a parametric
 * page's record was always asked whole, and a failed record request kept the brief the set held —
 * one shape standing in for the other.
 *
 * @param {Object} cfg - the filling fetch, resolved
 * @param {Object} where
 * @param {Object|null} where.dynamicContext - the route's param and value, off a parametric page
 * @param {{ key: string, config: Object, nested: boolean }|null} where.route - the page's route query
 * @param {*} [where.held] - what the block already holds for this key
 * @param {Function} [where.peekRecord] - the record index, for the R1 gate
 * @param {'only'|'exclude'|'include'|null} [where.current] - override how this page's record is
 *   used. ⭐ For a caller asking for the PAGE'S OWN record: a page is about one record whatever a
 *   section's declaration says about how that section uses it.
 * @param {boolean} [where.opportunistic] - answer from whatever is already cached and never
 *   report a miss. ⭐ For a caller that runs BEFORE any fetch and must not cause one: the page
 *   naming itself from its record. On a question door the record has its own answer, but a list
 *   page may already hold the set, and the record is in it — so a miss falls through to the set,
 *   and a record found there answers with the brief it holds. No value at all means *unknown*,
 *   which is not the same as `[]`, *not in the set*.
 * @param {boolean} [where.whole] - the component expects whole records
 * @param {boolean} [where.single] - the component expects one record
 * @returns {Generator<Object|Object[], { value?: *, error?: string, errorConfig?: Object }>}
 */
export function* keyProgram(cfg, { dynamicContext = null, route = null, held = undefined, peekRecord = null, current: forced = null, opportunistic = false, whole = false, single = false } = {}) {
  /** A step this caller can do without: a miss answers `{ missing: true }` instead of stopping. */
  const maybe = (request) => (opportunistic ? { request, optional: true } : request)
  /** A step answered from what is held, on both drivers: never dispatched, `{ missing: true }` when not held. */
  const fromHeld = (request) => ({ request, held: true })

  // ⭐ WHOLE OR BRIEF IS A QUESTION ABOUT RECORDS OF A DATA SCHEMA — the records service's, or a
  // compiled query's. An external query's records have none, so they have no brief: a list is what
  // its source answers, and a parametric page's record is its own request's answer (`record:`),
  // whatever the component expects — as the records service answers a Model with no brief whole,
  // even as a brief.
  const external = !cfg.ask && typeof cfg.path !== 'string'
  if (external) whole = false

  // How this fetch uses the page's record: by the query it names (`currentFor`).
  const current = forced ?? pageRecordUse(cfg, dynamicContext, route)

  // What a list of the binding's records is asked as — its first only, for a key holding one — and
  // the answer cut to it here too, since a source need not honour `narrow` (a foundation's transport).
  const listed = single ? firstOnly(cfg) : cfg
  const cut = (data) => (single && Array.isArray(data) ? data.slice(0, 1) : data)

  // The block holds this fetch's answer already — a static build prerendered it, as its compiled list
  // holds it: briefs. ⭐ A key that expects whole records takes those briefs as the set to complete,
  // each record asked for whole by its own request, as an answer fetched here is completed below; a
  // held answer that is not a list of briefs (records already whole, or anything without a handle) is
  // the answer as it is. ⛔ Until 2026-11-23 the held list was the answer whatever the key expected, so
  // a section showing one record whole by its own fetch got the record's card and no body, on a
  // static build only.
  if (held !== undefined) {
    if (whole && isBriefList(held)) return yield* wholeRecordsOf(cfg, cut(held))
    return { value: held }
  }

  if (current === 'exclude') {
    // The query's records without this page's, its `limit` counting the others.
    const view = othersView(listed)
    const asked = whole && cfg.ask ? { ...view, whole: true } : view
    const answer = yield asked
    if (answer.error) return { error: answer.error, errorConfig: asked }
    if (answer.data === undefined || answer.data === null) return {}
    const others = othersOf(answer.data, listed, isPageRecord(dynamicContext, cfg.routeField))
    if (!whole || cfg.ask) return { value: others }
    return yield* wholeRecordsOf(cfg, others)
  }

  if (current === 'only' && cfg.ask) {
    // ⭐ WHAT IS HELD, FIRST. A page that lists this query keeps its set, and the record is in it:
    // its brief, and — when another question brought it whole — the record itself, in the record
    // index. Either answers without a request. Only a positive match counts: a held set without the
    // record proves nothing, since the service may answer the set in pages, so the record is asked.
    // ⛔ Until 2026-10-27 this lane asked the record's question even with its query's set held, where
    // the file lane finds the record in the set and asks for it whole only when it is not held whole.
    const set = yield fromHeld(routeSelection(cfg))
    const found = Array.isArray(set.data)
      ? set.data.find(isPageRecord(dynamicContext, cfg.routeField)) ?? null
      : null
    if (found && !whole) return { value: [found] }
    const foundWhole = found ? heldWhole(peekRecord, found) : null
    if (foundWhole) return { value: [foundWhole] }

    // ⭐ THE RECORDS SERVICE needs no list to find the record: the record is the query's set
    // narrowed by the route's handle, so its one question answers the record if the set holds it
    // and `[]` if not — whole or its brief, as the component expects.
    const detailCfg = buildDetailConfig(cfg, dynamicContext, { whole })
    // No per-record source, or a route carrying no value: an unanswerable question, and asking it
    // is worse than leaving the key absent. ⚠️ `resolve` reported this as `pending` and `fetch`
    // dispatched a null config; neither was intended (unified 2026-09-19).
    if (!detailCfg && !opportunistic) return {}
    const answer = detailCfg ? yield maybe(detailCfg) : { missing: true }
    if (!answer.missing) {
      if (answer.error) return { error: answer.error, errorConfig: detailCfg }
      const list = Array.isArray(answer.data) ? answer.data : (answer.data ? [answer.data] : [])
      return { value: list.slice(0, 1) } // a route resolves to ONE; `[]` is not found
    }
    // Opportunistic, and the record's own answer is not held: the set may be, and the record is
    // in it. Falls through to the set below, which is where every other lane finds it.
  }

  if (current === 'only') {
    // Off the service the record is FOUND in the set — the query as saved, without the fetch's
    // `narrow` (`routeSelection`): a record past a fetch's `limit` still has its page, and one
    // past the query's has none.
    const selection = routeSelection(cfg)
    const answer = yield maybe(selection)
    // Opportunistic and nothing held: UNKNOWN, which is not `[]`. A caller naming a page from its
    // record leaves the name alone rather than calling the record missing.
    if (answer.missing) return {}
    if (answer.error) return { error: answer.error, errorConfig: selection }
    const items = Array.isArray(answer.data) ? answer.data : null
    const { paramName, paramValue } = dynamicContext
    const match = items?.find((item) => matchesRouteParam(item, paramName, paramValue, cfg.routeField)) ?? null
    if (!match) return { value: [] } // not found
    if (external) return yield* ownRecord(cfg, dynamicContext, match, peekRecord, maybe)
    // A brief is what the set holds: the record is found, and that is the answer.
    if (!whole) return { value: [match] }

    // ⭐ Held whole already? Then it IS the record — no second request.
    const wholeHeld = heldWhole(peekRecord, match)
    if (wholeHeld) return { value: [wholeHeld] }

    // ⭐ THE STEP THAT NEEDS THE ANSWER: the record's own address can name its own fields, so it
    // is built with the record in hand and never from the route's value alone.
    const detailCfg = buildDetailConfig(cfg, { ...dynamicContext, record: match })
    // No request for one record: it cannot be had whole.
    if (!detailCfg) return { value: null }
    const detail = yield maybe(detailCfg)
    if (detail.missing) return {}
    if (detail.error) return { error: detail.error, errorConfig: detailCfg }
    return { value: detail.data !== undefined && detail.data !== null ? [detail.data] : [] }
  }

  // A fetch the page's record plays no part in, and `current: include`: the records as the fetch
  // describes them, the page's among the rest.
  const asked = whole && cfg.ask ? { ...listed, whole: true } : listed
  const answer = yield asked
  if (answer.error) return { error: answer.error, errorConfig: asked }
  if (answer.data === undefined || answer.data === null) return {}
  if (!whole || cfg.ask) return { value: cut(answer.data) }
  return yield* wholeRecordsOf(cfg, cut(answer.data))
}

/**
 * How a filling fetch uses this page's record: on a parametric page, by the query it names
 * (`currentFor`); off one, not at all. One answer for the per-key program and for a caller asking
 * whether a key holds the page's record (`fillIsPageRecord`).
 */
function pageRecordUse(cfg, dynamicContext, route) {
  return dynamicContext ? currentFor(cfg, route) : null
}

/**
 * Whether a block's key is filled with its page's OWN record — a parametric page's record, which
 * the key's program gives under `current: only` (`keyProgram`) — for a caller that holds the record
 * already: a record page's Markdown writes it once, as the page's (`@uniweb/runtime`'s
 * `section-records.js`).
 *
 * @param {Object} block
 * @param {Object} cfg - the key's filling fetch, resolved (`blockFillsOf`)
 * @param {{ key: string, config: Object, nested: boolean }|null} [route] - the block's page's route
 *   query (`blockRouteQuery`)
 * @returns {boolean}
 */
export function fillIsPageRecord(block, cfg, route = blockRouteQuery(block)) {
  return pageRecordUse(cfg, block.dynamicContext || block.page?.dynamicContext, route) === 'only'
}

/**
 * A `single` key's question: the binding's own, cut to its first record. The fetch's `narrow` is
 * where a cut belongs — applied after the query's set on every lane — and a `limit` of its own is at
 * least one, so the first record is the same either way.
 */
function firstOnly(cfg) {
  return { ...cfg, narrow: { ...(cfg.narrow || {}), limit: 1 } }
}

/**
 * An external query's record: its own request's answer (`record:`), found first in the list. The list
 * already matched the record, so what it holds is a HELD value: a record with no request of its own,
 * a failed request — or, for an opportunistic caller, one not yet held — keeps it rather than
 * delivering `[[]]`.
 */
function* ownRecord(cfg, dynamicContext, match, peekRecord, maybe) {
  // ⭐ Held in full already? Then it IS the record — no second request.
  const held = heldWhole(peekRecord, match)
  if (held) return { value: [held] }
  // ⭐ THE STEP THAT NEEDS THE ANSWER: the record's own address can name its own fields, so it is
  // built with the record in hand and never from the route's value alone.
  const detailCfg = buildDetailConfig(cfg, { ...dynamicContext, record: match })
  if (!detailCfg) return { value: [match] }
  const detail = yield maybe(detailCfg)
  if (detail.missing) return { value: [match] }
  if (detail.error) return { value: [match], error: detail.error, errorConfig: detailCfg }
  return { value: [detail.data !== undefined && detail.data !== null ? detail.data : match] }
}

/**
 * A list's records WHOLE, each by its own request — a compiled file's per-record file, an external
 * query's `record:` — asked together, in one step. `null` when a record has no such request: the list
 * cannot be had whole, and a component expecting whole records is given none.
 *
 * @param {Object} cfg - the list's resolved config
 * @param {*} records - the list's answer
 * @returns {Generator<Object[], { value?: *, error?: string, errorConfig?: Object }>}
 */
/** A record as a list holds it: its card, with its handle, not yet asked for whole (`{ brief, body }`). */
function isBrief(record) {
  return !!record && typeof record === 'object' && !Array.isArray(record) &&
    record.$name !== undefined && record.$name !== null && record.$name !== '' &&
    record.brief === undefined && record.body === undefined
}

/**
 * Whether a held value is a list of briefs: what a static build prerenders for a fetch, which a key
 * expecting whole records completes rather than takes. Records already whole, a tagged data block, or
 * anything without a handle is not.
 *
 * @param {*} value
 * @returns {boolean}
 */
export function isBriefList(value) {
  return Array.isArray(value) && value.length > 0 && value.every(isBrief)
}

function* wholeRecordsOf(cfg, records) {
  if (!Array.isArray(records)) return { value: null }
  if (records.length === 0) return { value: [] }
  const requests = records.map((record) => recordRequest(cfg, record))
  if (requests.some((request) => !request)) return { value: null }
  const answers = yield requests
  for (let i = 0; i < answers.length; i++) {
    if (answers[i]?.error) return { error: answers[i].error, errorConfig: requests[i] }
  }
  if (answers.some((a) => a?.missing)) return {}
  return { value: answers.map((a) => a?.data).filter((record) => record !== undefined && record !== null) }
}

/** The request for one record of a list, by its handle — `buildDetailConfig` with the record in hand. */
function recordRequest(cfg, record) {
  const handle = record && typeof record === 'object' ? record.$name : undefined
  if (handle === undefined || handle === null || handle === '') return null
  return buildDetailConfig(cfg, { paramName: 'slug', paramValue: String(handle), record })
}

/**
 * A yielded step as `{ request, optional, held }` entries: one request, or several asked together.
 * `held` is answered from the cache on both drivers and never dispatched.
 */
function asSteps(value) {
  return (Array.isArray(value) ? value : [value]).map((step) =>
    step && step.request
      ? { request: step.request, optional: !!step.optional, held: !!step.held }
      : { request: step, optional: false, held: false }
  )
}

/** A held step's answer: what the cache holds, or `{ missing: true }` — never a request. */
function fromCache(peek, request) {
  const cached = typeof peek === 'function' ? peek(request) : null
  return cached ? { data: cached.data } : { missing: true }
}

/**
 * Every filling key's program, ready to run.
 *
 * @param {Map<string, { cfg: Object, held: *, whole?: boolean, single?: boolean }>} fills - `blockFills`
 * @param {Object} where - passed to each `keyProgram`
 * @returns {Map<string, Generator>}
 */
export function planFor(fills, where = {}) {
  const plan = new Map()
  for (const [key, { cfg, held, whole = false, single = false }] of fills) {
    plan.set(key, keyProgram(cfg, { ...where, held, whole, single }))
  }
  return plan
}

/**
 * Run a plan against the CACHE alone — SSR, and the browser's first render.
 *
 * Stops a key at its first miss and reports `pending` for the block, which is what the caller
 * falls through to `runPlan` for. A key whose program needs no request is answered here.
 *
 * @param {Map<string, Generator>} plan
 * @param {Object} io
 * @param {(request: Object) => ({ data: * }|null|undefined)} io.peek
 * @returns {{ status: 'ready'|'pending', data: Object|null }}
 */
export function runPlanSync(plan, { peek }) {
  const data = {}
  let complete = true

  for (const [key, program] of plan) {
    let sent
    for (;;) {
      const step = program.next(sent)
      if (step.done) {
        const out = step.value ?? {}
        if (out.value !== undefined) data[key] = out.value
        break
      }
      const answers = []
      let missed = false
      for (const { request, optional, held } of asSteps(step.value)) {
        const cached = peek(request)
        if (cached) answers.push({ data: cached.data })
        // The program can do without this one and says what it makes of that.
        else if (optional || held) answers.push({ missing: true })
        else {
          missed = true
          break
        }
      }
      if (missed) {
        // Not cached: this key is not answerable without a request, so the block is not ready.
        program.return()
        complete = false
        break
      }
      sent = Array.isArray(step.value) ? answers : answers[0]
    }
  }

  return complete ? { status: 'ready', data } : { status: 'pending', data: null }
}

/**
 * Run a plan by DISPATCHING — the browser filling a block, and a host's data step.
 *
 * ⭐ Every key's first request is issued in the same tick, which is what lets a question door batch
 * a page's questions into one POST. A key whose second request depends on its first answer takes a
 * later tick, and only that key waits; the requests of one step are issued together.
 *
 * A step the program marks held is answered from `peek` and never dispatched: what is already here
 * is used, and its absence asks nothing.
 *
 * @param {Map<string, Generator>} plan
 * @param {Object} io
 * @param {(request: Object) => Promise<{ data: *, error?: string }>} io.dispatch
 * @param {(request: Object) => ({ data: * }|null|undefined)} [io.peek] - what is held, for a held step
 * @param {(key: string, cfg: Object|null, message: string) => void} [io.onFailure]
 * @returns {Promise<{ data: Object, errors: Object|null }>}
 */
export async function runPlan(plan, { dispatch, peek = null, onFailure = null }) {
  const data = {}
  const errors = {}

  await Promise.all([...plan].map(async ([key, program]) => {
    let sent
    for (;;) {
      const step = program.next(sent)
      if (step.done) {
        const out = step.value ?? {}
        if (out.value !== undefined) data[key] = out.value
        if (out.error) {
          errors[key] = out.error
          onFailure?.(key, out.errorConfig ?? null, out.error)
        }
        return
      }
      const results = await Promise.all(
        asSteps(step.value).map(({ request, held }) => (held ? fromCache(peek, request) : dispatch(request)))
      )
      const answers = results.map((result) =>
        result?.missing ? { missing: true } : { data: result?.data, error: result?.error }
      )
      sent = Array.isArray(step.value) ? answers : answers[0]
    }
  }))

  return { data, errors: Object.keys(errors).length ? errors : null }
}
