/**
 * ⭐ **WHAT A URL NAMES — one function for every lane that asks.**
 *
 * A page, a redirect, a page proxied from elsewhere, or nothing: the SPA asks it on every
 * navigation, the static build asks it for every page it writes, a host rendering server-side
 * asks it before it fetches anything, and a server that runs no JS reproduces it from test
 * vectors generated from this code.
 *
 * ⛔ **Why it is a module rather than a method.** The rule used to live in `Website#getPage`
 * (the page), `PageRenderer.jsx` and `prerender.js` (the redirect, twice), and every host kept
 * a copy of its own around the renderer — a redirect target, a fallback matcher, a locale
 * redirect — each reading the same payload by a slightly different rule. Two copies that
 * disagree give two answers to one URL, and nothing fails: a container redirected to an empty
 * page on one lane and to its content on another. It reads only a locale's site content, so
 * every lane can call it and none needs a copy.
 *
 * What it does NOT decide: whether the record behind a parametric page exists. That is a data
 * question, answered by the render's data step (`Website#_createDynamicPage`); the question a
 * records service is asked for it is the other vector file (`record-miss`). Nor what a page shows
 * at an address below it: a page that says `subroutes: true` owns the path below its address, and
 * the code on it reads its part of the address from the answer (`subroute`) and draws that state.
 *
 * @module @uniweb/core/resolve-route
 */

import { decodeRouteValue, isDynamicRoute, matchDynamicRoute, parentRouteOf } from './route-match.js'
import { resolveDefaultLocale } from './locale-config.js'
import { siteAddress } from './site-address.js'

/** The not-found page's route. It is never a routable page of its own. */
export const NOT_FOUND_ROUTE = '/404'

/** The status a host that sends one sends for each answer. */
export const RESOLUTION_STATUS = Object.freeze({
  page: 200,
  notFound: 404,
  // A page's redirect — authored, or a page with no content going to its content. Temporary:
  // what a container lands on changes when its pages do.
  pageRedirect: 302,
  // A URL other than the locale's own, for the same page, for good: the unprefixed locale asked
  // for with its prefix, or a page asked for at another route than the locale shows it at.
  localeRedirect: 301,
})

const hasContent = (page) => (page.hasContent ?? (Array.isArray(page.sections) && page.sections.length > 0)) === true
const isIndex = (page) => page.isIndex === true
// A folder's index page published at the folder's own route, as a backend publishes one: its `parent`
// is that route, which another entry, the folder, holds. It is the folder's child, never the page's
// above the folder (`parentRouteOf` passes over a parent that is the page's own route).
const isFolderIndex = (page, entriesAt) => isIndex(page) && page.parent === page.route && entriesAt(page.route) > 1
// A page that owns the path below its address: it says `subroutes: true`. A catch-all's route
// (`/wiki/:path*`) already takes every address below its parent as its parameter, so it owns none.
const claimsSubroutes = (page) => page.subroutes === true && !page.route.endsWith('*')

/** An index page's own URL: `/articles/index` → `/articles`. */
function navRoute(page) {
  if (isIndex(page) && page.route.endsWith('/index')) return page.route.slice(0, -'/index'.length) || '/'
  return page.route
}

/**
 * What `resolveRoute` reads of one locale's site content — build it once per payload and pass
 * it instead of the content when resolving many paths.
 *
 * @param {Object} content - one locale's site content: `{ pages, config, notFound? }`
 * @returns {Object} the index
 */
export function routeIndex(content = {}) {
  const all = Array.isArray(content?.pages) ? content.pages : []
  const config = content?.config || {}
  const pages = all.filter((p) => p && typeof p.route === 'string' && p.route !== NOT_FOUND_ROUTE)

  // The one parent rule (`parentRouteOf`), over the same relation `Website#buildPageHierarchy`
  // links: a page's children, in page order.
  // A route's page: the FIRST page holding it, as a lookup in page order finds it, but for a folder's
  // index page published at the folder's own route (its `parent` is that route): the folder has no
  // content of its own, so the index page is the page its address shows, and its config, such as
  // `subroutes`, is that address's.
  const byRoute = new Map()
  for (const page of pages) {
    const held = byRoute.get(page.route)
    if (!held || (isIndex(page) && page.parent === page.route && !isIndex(held))) byRoute.set(page.route, page)
  }
  const has = (route) => byRoute.has(route)
  const held = new Map()
  for (const page of pages) held.set(page.route, (held.get(page.route) || 0) + 1)
  const entriesAt = (route) => held.get(route) || 0
  const childrenOf = new Map()
  for (const page of pages) {
    const ofFolder = isFolderIndex(page, entriesAt)
    const parent = ofFolder ? page.route : parentRouteOf(page.route, { declared: page.parent || null, has })
    if (!parent || (parent === page.route && !ofFolder)) continue
    if (!childrenOf.has(parent)) childrenOf.set(parent, [])
    childrenOf.get(parent).push(page)
  }
  // Where an index page is shown: its folder's address (`/board` for `/board/home`).
  const shownAt = new Map()
  for (const [parent, children] of childrenOf) {
    const index = children.find(isIndex)
    if (index) shownAt.set(index, parent)
  }

  const translations = {}
  for (const [locale, routesOf] of Object.entries(config.i18n?.routeTranslations || {})) {
    const forward = new Map()
    const reverse = new Map()
    for (const [canonical, translated] of Object.entries(routesOf || {})) {
      forward.set(canonical, translated)
      reverse.set(translated, canonical)
    }
    translations[locale] = { forward, reverse }
  }

  const siteDefaultLocale = resolveDefaultLocale(config)
  const defaultLocale = config.domainLocale || siteDefaultLocale
  return {
    pages,
    byRoute,
    childrenOf,
    shownAt,
    // Whether any page owns the path below it (`claimAbove`): with none, no path asks.
    hasSubroutes: pages.some(claimsSubroutes),
    notFound: content?.notFound || all.find((p) => p?.route === NOT_FOUND_ROUTE) || null,
    translations,
    siteDefaultLocale,
    // The locale this host serves unprefixed: the host's own, else the site's default.
    defaultLocale,
    activeLocale: config.activeLocale || defaultLocale,
    locales: servedLocales(config, siteDefaultLocale),
    domainLocales: config.domainLocales || null,
    // The locale the site's address (`config.url`) serves unprefixed, whichever host serves this
    // copy: the address's domain's own, else the site's default.
    addressLocale: addressLocaleOf(config, siteDefaultLocale),
  }
}

function addressLocaleOf(config, siteDefaultLocale) {
  const address = siteAddress(config.url)
  const host = address ? new URL(address).host : null
  return (host && config.domainLocales?.[host]) || siteDefaultLocale
}

function servedLocales(config, siteDefaultLocale) {
  const codes = [siteDefaultLocale]
  for (const entry of Array.isArray(config.languages) ? config.languages : []) {
    const code = typeof entry === 'string' ? entry : entry?.code
    if (typeof code === 'string' && code && !codes.includes(code)) codes.push(code)
  }
  return codes
}

const indexOf = (site) => (site && site.byRoute instanceof Map ? site : routeIndex(site))

/**
 * The entry whose route is the LONGEST prefix of `route`, at a segment boundary — a page below
 * translated pages takes its nearest translated ancestor's URL. ⛔ Until 2026-10-01 the first entry
 * in page order won, so under `/docs` → `/documents` and `/docs/intro` → `/documents/introduction`,
 * `/docs/intro/step` became `/documents/intro/step`.
 */
function nearestPrefix(map, route) {
  let best = null
  for (const [from, to] of map) {
    if (route.startsWith(from + '/') && (!best || from.length > best[0].length)) best = [from, to]
  }
  return best ? best[1] + route.slice(best[0].length) : route
}

/** A canonical route → the route this locale shows it at (`/blog` → `/noticias`, by prefix too). */
export function translateRoute(site, canonicalRoute, locale) {
  const index = indexOf(site)
  if (!locale || locale === index.siteDefaultLocale) return canonicalRoute
  const entry = index.translations[locale]
  if (!entry) return canonicalRoute
  return entry.forward.get(canonicalRoute) || nearestPrefix(entry.forward, canonicalRoute)
}

/**
 * A route a locale shows → its canonical route. Decoded first: a browser percent-encodes a
 * translated slug, and the translations are authored as plain text.
 */
export function reverseTranslateRoute(site, displayRoute, locale) {
  const index = indexOf(site)
  if (!locale || locale === index.siteDefaultLocale) return displayRoute
  const entry = index.translations[locale]
  if (!entry) return displayRoute
  const route = decodeRouteValue(displayRoute)
  return entry.reverse.get(route) || nearestPrefix(entry.reverse, route)
}

/**
 * A page's canonical route, from its route canonical or as the active locale shows it: the
 * active locale's prefix comes off, then its display route is reverse-translated. How
 * `localeUrl` reads the route it is given.
 *
 * @param {Object} site - a locale's site content, or its `routeIndex`
 * @param {string} route - the page's route, canonical or as the active locale shows it
 * @param {{ activeLocale?: string, defaultLocale?: string }} [context]
 * @returns {string}
 */
export function canonicalRoute(site, route, context = {}) {
  const index = indexOf(site)
  const activeLocale = context.activeLocale ?? index.activeLocale
  const defaultLocale = context.defaultLocale ?? index.defaultLocale
  let target = route
  if (activeLocale && activeLocale !== defaultLocale) {
    const prefix = `/${activeLocale}`
    if (target === prefix || target === `${prefix}/`) target = '/'
    else if (target.startsWith(`${prefix}/`)) target = target.slice(prefix.length)
  }
  return reverseTranslateRoute(index, target, activeLocale)
}

/**
 * ⭐ **A PAGE'S URL IN A LOCALE** — the one rule the language switcher, a redirect's destination
 * and the canonical form share. The locale served unprefixed shows the canonical route; a locale
 * with a domain of its own is that domain; any other is `/{code}` plus its translated route.
 *
 * @param {Object} site - a locale's site content, or its `routeIndex`
 * @param {string} localeCode - the locale the URL is for
 * @param {string} route - the page's route, canonical or as the active locale shows it
 * @param {{ activeLocale?: string, defaultLocale?: string }} [context]
 * @returns {string} a path, or an absolute URL on a locale's own domain
 */
export function localeUrl(site, localeCode, route, context = {}) {
  const index = indexOf(site)
  const defaultLocale = context.defaultLocale ?? index.defaultLocale
  const target = canonicalRoute(index, route, context)

  const designated = index.domainLocales && Object.entries(index.domainLocales).find(([, lang]) => lang === localeCode)
  if (designated) {
    const translated = translateRoute(index, target, localeCode)
    return `https://${designated[0]}${translated === '/' ? '/' : translated}`
  }
  // The locale served unprefixed: no prefix — and its own slugs, unless it is the site's default,
  // whose routes are the canonical ones. ⛔ Until 2026-09-30 this returned the canonical route for a
  // host's own locale too: on a French host a French reader was sent to `/docs/intro`, not
  // `/documents/introduction`.
  if (localeCode === defaultLocale) return translateRoute(index, target, localeCode)
  const translated = translateRoute(index, target, localeCode)
  return translated === '/' ? `/${localeCode}/` : `/${localeCode}${translated}`
}

/**
 * ⭐ **A PAGE'S URL IN A LOCALE, AS THE SITE'S ADDRESS SERVES IT** — what its canonical, `og:url`,
 * hreflang and sitemap entry join to `config.url` (`./site-address.js`). `localeUrl` made on the
 * address's host rather than on the host serving this copy: the route is read as this copy shows
 * it (`context`), and the URL is made with the locale the address serves unprefixed — its domain's
 * own (`config.domainLocales`), else the site's default. A locale with a domain of its own is that
 * domain, as `localeUrl` has it.
 *
 * ⛔ Until 2026-10-27 these URLs were made as the serving host shows the site. On a domain pinned
 * to French, an English page's canonical, and every page's `en` and `x-default` alternates, named
 * `/en/…` on an address that answers it with a 301 to the unprefixed URL.
 *
 * @param {Object} site - a locale's site content, or its `routeIndex`
 * @param {string} localeCode - the locale the URL is for
 * @param {string} route - the page's route, canonical or as the active locale shows it
 * @param {{ activeLocale?: string, defaultLocale?: string }} [context] - this copy's
 * @returns {string} a path from the address's root, or an absolute URL on a locale's own domain
 */
export function localeUrlOnAddress(site, localeCode, route, context = {}) {
  const index = indexOf(site)
  const target = canonicalRoute(index, route, context)
  return localeUrl(index, localeCode, target, { activeLocale: index.siteDefaultLocale, defaultLocale: index.addressLocale })
}

/**
 * The locale a path names by its prefix, and the path without it — for a host choosing which
 * locale's content to resolve a request against. A path with no served locale's prefix is the
 * locale served unprefixed: the host's own (`domainLocale`), else the site's default.
 *
 * @param {string} path - the request path, base removed
 * @param {Object} config - the site's config (`languages`, `defaultLanguage`, `domainLocale`)
 * @returns {{ locale: string, prefixed: boolean, path: string }}
 */
export function localeOfPath(path, config = {}) {
  const siteDefault = resolveDefaultLocale(config)
  const unprefixed = config.domainLocale || siteDefault
  const raw = typeof path === 'string' && path ? path : '/'
  const first = raw.split('/')[1] || ''
  if (first && servedLocales(config, siteDefault).includes(first)) {
    const rest = raw.slice(first.length + 1)
    return { locale: first, prefixed: true, path: rest || '/' }
  }
  return { locale: unprefixed, prefixed: false, path: raw }
}

/** The route a path asks for: decoded, the active locale's prefix off, no trailing slash. */
function askedRoute(path, activeLocale, defaultLocale) {
  let stripped = decodeRouteValue(path)
  if (activeLocale && activeLocale !== defaultLocale) {
    const prefix = `/${activeLocale}`
    if (stripped === prefix || stripped === `${prefix}/`) stripped = '/'
    else if (stripped.startsWith(`${prefix}/`)) stripped = stripped.slice(prefix.length)
  }
  return stripped === '/' ? '/' : stripped.replace(/\/$/, '')
}

/**
 * The page a path names — as `Website#getPage` has always found it — or null.
 *
 * In order: the active locale's prefix comes off; the page whose route is the path as given (a
 * published payload may carry a locale's own routes); else the path reverse-translated and the
 * page of that canonical route (a folder resolving to its `isIndex` child either way); else that
 * canonical route as this locale shows it, on a payload of the locale's own routes; else an index
 * page whose own URL is one of them; else the parametric pages in page order, against the
 * canonical route, the path as given and the locale's route; else the page that owns the path
 * (`claimAbove`). A static page always wins.
 *
 * ⭐ **A page that says `subroutes: true` owns the path below its address.** The site's part of an
 * address is the deepest page it reaches, and the rest is that page's: its state, its `subroute`,
 * which the code on it reads and draws, when the page says `subroutes: true`, and nothing when it
 * doesn't. A members' area at `/board` shows `/board/members/42` as its `/members/42`, a document
 * viewer its path, a map its position. So a page below it, static or parametric, still answers its
 * own address, and an address below that page is that page's to own or not: where it owns nothing,
 * the claim ends, and a root `/:path*` answers `/board/settings/x`. A parametric page that isn't
 * below it answers none of the addresses it owns: `/board/x` is the board's, though `/:section/:id`
 * matches it. A parametric page may own the path below it too:
 * `/projects/7/files/a` is project 7's page, showing `/files/a`. The answer's `route` is the path it
 * answers, as for a parametric page, so a render of it draws that state; the page's own route is
 * `route` less `subroute`, which is `/` at the page itself.
 *
 * @returns {{ page: Object, route: string, params: Object, template: string|null, subroute?: string } | null}
 */
function findPage(index, path, { activeLocale, defaultLocale }) {
  const asGiven = askedRoute(path, activeLocale, defaultLocale)

  const promoted = (page) => (index.childrenOf.get(page.route) || []).find(isIndex) || page
  const exactly = (route) => index.byRoute.get(route)
  const atItself = (page) => (claimsSubroutes(page) ? { subroute: '/' } : {})
  const at = (page) => ({ page, route: page.route, params: {}, template: null, ...atItself(page) })

  const direct = exactly(asGiven)
  if (direct) return at(promoted(direct))

  const reversed = reverseTranslateRoute(index, asGiven, activeLocale)
  const canonical = reversed === '/' ? '/' : reversed.replace(/\/$/, '')
  const exact = exactly(canonical)
  if (exact) return at(promoted(exact))

  // A canonical route asked for on a payload whose pages carry this locale's own routes.
  const shown = translateRoute(index, canonical, activeLocale)
  const translated = shown !== asGiven ? exactly(shown) : null
  if (translated) return at(promoted(translated))

  const indexPage = index.pages.find((p) => isIndex(p) && (navRoute(p) === canonical || navRoute(p) === shown))
  if (indexPage) return at(indexPage)

  const candidates = [...new Set([canonical, asGiven, shown])]
  const claim = index.hasSubroutes ? claimAbove(index, path, { activeLocale, defaultLocale }) : null
  for (const candidate of candidates) {
    for (const page of index.pages) {
      if (!isDynamicRoute(page.route)) continue
      if (claim && !isBelow(page.route, shownRoute(index, claim.page))) continue
      const hit = matchDynamicRoute(page.route, candidate)
      // A parametric folder shows its index page, as a static one does.
      if (hit) {
        const shown = promoted(page)
        return { page: shown, route: candidate, params: hit.params, template: page.route, ...atItself(shown) }
      }
    }
  }
  if (claim) return { page: claim.page, route: claim.path, params: claim.params, template: claim.template, subroute: claim.subroute }
  return null
}

/** Whether `route` is below `above`, at a segment boundary: every route but the root is below it. */
function isBelow(route, above) {
  return above === '/' ? route !== '/' : route.startsWith(`${above}/`)
}

/**
 * ⭐ THE PAGE THAT OWNS A PATH — the page the path's parent names, when it owns the path below it,
 * and the rest of the path, its subroute: `/members/42` under `/board`. The site's part of an
 * address is the deepest page it reaches, so the parent decides alone: a page there that owns the
 * path below it, at its own address or at one below it, owns this path too, and a page there that
 * owns none, or no page there, leaves it to no page. So a parametric page that owns the path below
 * it owns a prefix only where it is the page there: `/board/x` is not `/:section`'s while `/board`
 * is a page of its own. A subroute is never translated: the addresses below a page are not pages,
 * and have no slugs. Null when no page owns the path.
 *
 * @param {Object} index - a `routeIndex`
 * @param {string} path - the path `findPage` was asked for
 * @returns {{ page: Object, path: string, subroute: string, params: Object, template: string|null } | null}
 */
function claimAbove(index, path, context) {
  const asked = path.replace(/\/+$/, '')
  const cut = asked.lastIndexOf('/')
  if (cut < 0 || asked === '') return null
  const parent = findPage(index, asked.slice(0, cut) || '/', context)
  if (typeof parent?.subroute !== 'string') return null
  const last = decodeRouteValue(asked.slice(cut))
  const subroute = parent.subroute === '/' ? last : parent.subroute + last
  const own = ownRoute(index, parent)
  return { page: parent.page, path: own === '/' ? subroute : own + subroute, subroute, params: parent.params, template: parent.template }
}

/**
 * The route of the page an answer names, at its own address: the path it answers less its subroute,
 * where an index page's address is its folder's (`shownRoute`).
 */
function ownRoute(index, { page, route, template, subroute }) {
  if (subroute && subroute !== '/') return route.slice(0, -subroute.length) || '/'
  return template ? route : shownRoute(index, page)
}

/** The address a page is shown at: an index page's folder's, else its own URL (`navRoute`). */
function shownRoute(index, page) {
  return index.shownAt?.get(page) ?? navRoute(page)
}

/**
 * Where a page with no content of its own lands: itself when it has an `isIndex` child, else its
 * first descendant with content, depth-first in page order — or null when nothing in it has
 * content. A landing is an address: a descendant whose route has a parameter of its own (a page
 * for a record, `/blog/:id` under `/blog`) is none, and neither is anything below it. A
 * parametric page lands where its own parameters fill the route (`/blog/:id/edit` for
 * `/blog/:id`), which `resolveRoute` writes with the address it was asked for. ⛔ Until 2026-12-22
 * a container of a parametric page landed on its pattern, and was redirected to `/blog/:id`.
 *
 * @param {Object} site - a locale's site content, or its `routeIndex`
 * @param {Object} page - a page of it
 * @returns {string|null}
 */
export function landingRoute(site, page, seen = new Set(), base = page?.route) {
  const index = indexOf(site)
  if (!page || seen.has(page.route)) return null
  seen.add(page.route)
  const own = typeof base === 'string' && page.route.startsWith(base) ? page.route.slice(base.length) : page.route
  if (isDynamicRoute(own)) return null
  if (hasContent(page)) return page.route
  const children = index.childrenOf.get(page.route) || []
  if (children.some(isIndex)) return page.route
  for (const child of children) {
    const route = landingRoute(index, child, seen, base)
    if (route) return route
  }
  return null
}

/**
 * ⭐ **RESOLVE A PATH** against one locale's site content.
 *
 * ```
 * { kind: 'page',     status: 200, page, route, params, template, subroute? }  — `route`: the path it answers; `subroute`: its part below a page that owns it
 * { kind: 'redirect', status: 302 | 301, location, reason: 'authored' | 'container' | 'locale', page?, … }
 * { kind: 'rewrite',  target, page, … }          — the page is served from `target`, by a host that proxies
 * { kind: 'notFound', status: 404, page }        — `page`: the site's not-found page, or null
 * ```
 *
 * In order:
 * 1. **The locale served unprefixed, asked for with its prefix** — `/en/docs` where `en` is the
 *    default (or the host's own locale) — is a `301` to the path without it, and when the rest names
 *    a page, to this locale's own URL for it: `/fr/about` on a French host is `/a-propos`, in one
 *    hop. Ruled 2026-09-30 [Diego]; until then no page matched it. ⛔ Until 2026-10-01 it went to the
 *    rest as written, and `/about` was a second `301`.
 * 2. **The page** (`findPage`), a page that owns the path below it for an address there included. None ⇒
 *    `notFound`, with the site's not-found page: its `notFound` content, else the page at `/404`.
 * 3. **An authored `redirect:`** ⇒ a `302` to it: a page of the site in this locale, anything
 *    else as written (`authoredRedirectLocation`).
 * 4. **An authored `rewrite:`** ⇒ the page is served from there; only a host that proxies can.
 * 5. **A page with no content** ⇒ a `302` to where it lands (`landingRoute`), in this locale
 *    (`localeUrl`) — when that is not the page itself.
 * 6. Otherwise the page. A parametric page's record may still not exist; that is the render's
 *    data step to say.
 *
 * ⭐ **One URL per page per language** (ruled 2026-10-01): a page asked for at another route than
 * this locale shows it at — `/fr/blog` where French shows `/fr/blogue` — is a `301` there
 * (`localeOwnUrl`), before 4 and 6, and folded into 1. A redirect (3) and a container (5) already
 * send the visitor to this locale's URL for their destination, in one hop. Only `301`s fold: a
 * `302` is temporary, so a prefixed path to one is two hops, the `302` its own.
 *
 * `status` is what a host that sends one sends. A static host has its own ways to say each kind.
 *
 * ⭐ **A redirect's `location` names nothing of the request's query or fragment** — a path in, a
 * location out. `carryQuery` adds them, as the runtime does before it navigates, so a link's
 * parameters reach the page the visitor lands on. A server that answers with an HTTP redirect sends
 * `redirectLocation`'s, which is `carryQuery`'s written as a URL.
 *
 * @param {Object} site - one locale's site content (`{ pages, config, notFound? }`), or its `routeIndex`
 * @param {string} path - the request path, with any deployment base removed
 * @param {{ activeLocale?: string, defaultLocale?: string }} [context] - defaults to the content's
 *   own (`config.activeLocale`, `config.domainLocale`)
 * @returns {Object} the resolution
 */
export function resolveRoute(site, path, context = {}) {
  const index = indexOf(site)
  const activeLocale = context.activeLocale ?? index.activeLocale
  const defaultLocale = context.defaultLocale ?? index.defaultLocale
  const raw = typeof path === 'string' && path ? path : '/'

  // 1 · the unprefixed locale, asked for with its prefix: to the locale's own URL for the page the
  // rest of the path names, in ONE 301 — `/fr/about` on a French host is `/a-propos`, never `/about`
  // first (ruled 2026-10-01 [Diego]: "fold them into a single 301"). The rest as written when it names
  // no page. Only 301s fold: a container's or an authored 302 is temporary, and stays its own hop.
  // The redirect names no page, as before.
  // ⛔ The rest keeps ONE leading slash, so the location is a path on this site: `/en//evil.com` goes
  // to `/evil.com`, never to `//evil.com`, which a browser reads as another host. Until 2026-12-01 it
  // went as written, and any server that sent this redirect sent a visitor wherever the path named.
  if (defaultLocale) {
    const prefix = `/${defaultLocale}`
    const rest = raw === prefix || raw === `${prefix}/` ? '/' : raw.startsWith(`${prefix}/`) ? raw.slice(prefix.length).replace(LEADING_SLASHES, '/') : null
    if (rest !== null) {
      const ctx = { activeLocale, defaultLocale }
      const own = findPage(index, rest, ctx) ? localeOwnUrl(index, rest, ctx) : null
      return redirect(own || rest, RESOLUTION_STATUS.localeRedirect, 'locale')
    }
  }

  // 2 · the page
  const found = findPage(index, raw, { activeLocale, defaultLocale })
  if (!found) return { kind: 'notFound', status: RESOLUTION_STATUS.notFound, page: index.notFound }
  const { page } = found

  // 3 · what an author wrote on the page: a redirect goes to its own destination, in one hop,
  // resolved against the page's own route, from any address below it too
  if (typeof page.redirect === 'string' && page.redirect) {
    const below = found.template && found.subroute && found.subroute !== '/'
    const own = found.template ? (below ? found.route.slice(0, -found.subroute.length) : found.route) : page.route
    const location = authoredRedirectLocation(index, own, page.redirect, { activeLocale, defaultLocale })
    return { ...redirect(location, RESOLUTION_STATUS.pageRedirect, 'authored'), ...found }
  }

  // 4 · 6 · asked for at another route than this locale shows the page at: there, for good. The
  // redirect still names the page, so a Website still finds it.
  const ownUrl = () => {
    const location = localeOwnUrl(index, raw, { activeLocale, defaultLocale })
    return location && { ...redirect(location, RESOLUTION_STATUS.localeRedirect, 'locale'), ...found }
  }
  if (typeof page.rewrite === 'string' && page.rewrite) {
    return ownUrl() || { kind: 'rewrite', target: page.rewrite, ...found }
  }

  // 5 · a page with no content goes to its content. The DECISION is canonical (`page.route`);
  // the DESTINATION is this locale's URL for it, in one hop.
  if (!hasContent(page)) {
    const landing = landingRoute(index, page)
    if (landing && landing !== page.route) {
      // A parametric page's landing, at the address it was asked for: `/blog/7/edit` for `/blog/:id/edit`.
      const below = found.subroute && found.subroute !== '/' ? found.subroute.length : 0
      const at = found.template ? found.route.slice(0, found.route.length - below) + landing.slice(found.template.length) : landing
      const location = localeUrl(index, activeLocale, at, { activeLocale, defaultLocale })
      return { ...redirect(location, RESOLUTION_STATUS.pageRedirect, 'container'), ...found }
    }
  }

  return ownUrl() || { kind: 'page', status: RESOLUTION_STATUS.page, ...found }
}

/**
 * ⭐ THE URL THIS LOCALE SHOWS A PAGE AT, when the path asked for it at another route — the
 * canonical route under a translated locale (`/fr/blog` where French shows `/fr/blogue`), or a
 * translated folder with an untranslated child (`/fr/documents/intro`). Null when the path is that
 * route already, which it always is in the site's default locale, whose routes are the canonical
 * ones. A trailing slash or a percent-encoding is not another route.
 *
 * Ruled 2026-10-01 [Diego]: one URL per page per language, a `301` like the unprefixed locale's
 * own prefix. ⛔ Until then `/fr/blog` was the French page on a payload of canonical routes and
 * not found on one whose pages carry the French routes.
 *
 * @returns {string|null}
 */
function localeOwnUrl(index, path, { activeLocale, defaultLocale }) {
  const asked = askedRoute(path, activeLocale, defaultLocale)
  const canonical = reverseTranslateRoute(index, asked, activeLocale)
  if (translateRoute(index, canonical, activeLocale) === asked) return null
  return localeUrl(index, activeLocale, canonical, { activeLocale, defaultLocale })
}

function redirect(location, status, reason) {
  return { kind: 'redirect', status, location, reason }
}

/**
 * ⭐ **WHAT THE VISITOR ASKED WITH RIDES ALONG.** A redirect's `location` with the query and the
 * fragment of the URL the visitor arrived at, as an HTTP redirect keeps them: the request's query
 * unless the location names its own, and its fragment unless the location names one. So a link's
 * parameters reach the page the visitor lands on — a campaign's tags, or a token a site's backend
 * mails to the site's root (`/?verify=…`).
 *
 * ⛔ **Never onto another origin.** A query can carry a token minted for this site, so a location
 * on another origin — another site, a locale's own domain — goes as written. Without an `origin`,
 * every location with a scheme, or protocol-relative, is taken to be elsewhere.
 *
 * ⛔ Until 2026-10-11 the runtime navigated to the location alone, so on a root that redirects — an
 * authored `redirect:`, a page with no content of its own — a mailed link lost its token before any
 * code could read it.
 *
 * The location comes back as given, a route's characters included, since a browser writes the URL
 * itself when it navigates. What a server sends as a `Location` header is `redirectLocation`'s.
 *
 * @param {string} location - a redirect's `location`
 * @param {{ search?: string, hash?: string }} [request] - the request's query (`?…`) and fragment
 *   (`#…`) — a `Location` will do
 * @param {string|null} [origin] - the site's origin (`https://example.com`)
 * @returns {string}
 */
export function carryQuery(location, { search = '', hash = '' } = {}, origin = null) {
  const query = search && search !== '?' ? (search.startsWith('?') ? search : `?${search}`) : ''
  const fragment = hash && hash !== '#' ? (hash.startsWith('#') ? hash : `#${hash}`) : ''
  if (typeof location !== 'string' || !location || (!query && !fragment)) return location
  if (location.startsWith('//') || HAS_SCHEME.test(location)) {
    let target = null
    try {
      target = origin ? new URL(location, origin) : null
    } catch {
      target = null
    }
    if (!target || target.origin !== origin) return location
  }
  const cut = location.indexOf('#')
  const path = cut < 0 ? location : location.slice(0, cut)
  const own = cut < 0 ? '' : location.slice(cut)
  return path + (path.includes('?') ? '' : query) + (own || fragment)
}

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i

/** The slashes a path's rest starts with, with a backslash, a tab or a newline among them, which a
 * browser's URL parser reads as a slash or drops. */
const LEADING_SLASHES = /^[/\\\t\n\r]+/

/**
 * ⭐ **THE `Location` A SERVER SENDS FOR A REDIRECT** — `carryQuery`'s result, written as a URL, as
 * every address framework writes is (`pageUrl`, `@uniweb/core/site-address`). A route's characters
 * a URL cannot hold are percent-encoded, so `/fr/À-propos-d'Uniweb` goes out as
 * `/fr/%C3%80-propos-d'Uniweb`, as the page's canonical link and the sitemap write it. An escape
 * already there is kept (`/c%C5%93ur`). A location on another origin is written as a URL too, with
 * nothing carried onto it. A `Location` header holds a URI reference (RFC 9110 § 10.2.2).
 *
 * A function of its own, and not in core's index, so that no page carries it: the runtime calls
 * `carryQuery` before it navigates, and a browser writes the URL itself. ⛔ Until 2026-12-01 a host
 * sent `carryQuery`'s, and a route's UTF-8 went out raw in the header, where the page's canonical
 * link wrote it encoded.
 *
 * @param {string} location - a redirect's `location`
 * @param {{ search?: string, hash?: string }} [request] - the request's query (`?…`), as for
 *   `carryQuery`; a server receives no fragment
 * @param {string|null} [origin] - the site's origin (`https://example.com`)
 * @returns {string}
 */
export function redirectLocation(location, request, origin = null) {
  const carried = carryQuery(location, request, origin)
  return typeof carried === 'string' && carried ? asUrl(carried) : carried
}

/**
 * A location as the URL parser writes it, which is what a browser makes of it: a path from the
 * root, a protocol-relative URL and one with a scheme each stay that kind, and a path a browser
 * reads as another host (`/\elsewhere.org`) is written as the protocol-relative URL it reads.
 * Anything else, and what the parser refuses, goes as written.
 */
function asUrl(location) {
  try {
    if (location.startsWith('//')) return new URL(`https:${location}`).href.slice('https:'.length)
    if (HAS_SCHEME.test(location)) return new URL(location).href
    if (location.startsWith('/')) {
      const url = new URL(location, SOME_ORIGIN)
      return url.href.slice(url.origin === SOME_ORIGIN ? url.origin.length : 'https:'.length)
    }
  } catch {
    // not a URL the parser takes: as written
  }
  return location
}

const SOME_ORIGIN = 'https://site.invalid'

/**
 * An authored `redirect:` resolved against the page that carries it, as a browser resolves a
 * relative URL with the page as a FOLDER: a URL with a scheme, or a protocol-relative one, as
 * written; `academic` on `/solutions` is `/solutions/academic`; `./x` and `../x` step as they do
 * in a URL, on a relative target and on a path from the root alike. A trailing slash and an empty
 * segment are kept, as a URL keeps them — the page a path names is matched with a trailing slash
 * or without. Any query or fragment rides along untouched.
 *
 * The build resolves a site's redirects by this rule, and `resolveRoute` resolves a payload's that
 * were not (a pushed page carries its target as written). ⛔ Until 2026-09-30 a relative target was
 * joined to the page's route and no `.` or `..` was resolved, so `../pricing` stayed in the path.
 *
 * @param {string} route - the page's own route
 * @param {string} target - its `redirect:`
 * @returns {string}
 */
export function authoredRedirectTarget(route, target) {
  if (typeof target !== 'string' || !target) return target
  if (target.startsWith('//') || HAS_SCHEME.test(target)) return target
  const cut = target.search(/[?#]/)
  const path = cut < 0 ? target : target.slice(0, cut)
  const suffix = cut < 0 ? '' : target.slice(cut)
  const base = route === '/' ? '/' : `${route}/`
  return removeDotSegments(path.startsWith('/') ? path : base + path) + suffix
}

/** RFC 3986 § 5.2.4 for a path from the root: `.` and `..` segments resolved, nothing else changed. */
function removeDotSegments(path) {
  const segments = path.split('/').slice(1)
  const out = []
  segments.forEach((segment, i) => {
    const last = i === segments.length - 1
    if (segment === '.' || segment === '..') {
      if (segment === '..') out.pop()
      if (last) out.push('')
      return
    }
    out.push(segment)
  })
  return '/' + out.join('/')
}

/**
 * ⭐ WHERE AN AUTHORED REDIRECT SENDS A VISITOR OF THIS LOCALE — a page of the site in their
 * language, as a page with no content sends them (ruled for containers 2026-09-30 [Diego]; for an
 * authored redirect the same day, asked by the host that serves it).
 *
 * - A URL with a scheme, a protocol-relative one, or a path that already carries a served locale's
 *   prefix: as written — the author named where.
 * - A path the site answers in this locale, a page or a path a page owns (`subroutes`): its URL in
 *   this locale (`localeUrl`) — its prefix and its translated slugs — with any query or fragment kept.
 * - Any other path — a file, a route the site does not hold: as written.
 *
 * The author wrote the target against the CANONICAL routes, whatever routes the payload's pages
 * carry: a relative one resolves against the page's canonical route. Whether the site answers it is
 * the lookup's answer for the target as this locale shows it, asked in this locale, as a visitor
 * sent there would ask it. So both kinds of payload give one answer, and a page that owns the path
 * below it counts exactly where the lookup counts it.
 *
 * ⛔ Until 2026-09-30 every authored redirect went as written, so a French visitor was sent to the
 * English page, and a relative target was left for the browser to resolve against the URL it had
 * asked for rather than the page. ⛔ Until 2026-10-01 the target was looked up only as a route of
 * the payload, so on a payload of French routes `/blog` named no page and the French visitor was
 * still sent to the English one. ⛔ Until 2026-12-22 the target as this locale shows it was looked
 * up in the site's default locale, where a translated slug names no page. On a site whose home page
 * owns the path below it, the home page then took any such path, and a redirect to `/b/x` sent a
 * French visitor to `/fr/x-b/x`, which no page answers, where it goes as written.
 *
 * @returns {string}
 */
function authoredRedirectLocation(index, route, target, { activeLocale, defaultLocale }) {
  const resolved = authoredRedirectTarget(reverseTranslateRoute(index, route, activeLocale), target)
  if (!resolved.startsWith('/') || resolved.startsWith('//')) return resolved
  const cut = resolved.search(/[?#]/)
  const path = cut < 0 ? resolved : resolved.slice(0, cut)
  const suffix = cut < 0 ? '' : resolved.slice(cut)
  const first = path.split('/')[1] || ''
  if (first && index.locales.includes(first)) return resolved
  const canonical = path === '/' ? '/' : path.replace(/\/$/, '')
  const context = { activeLocale, defaultLocale }
  if (!findPage(index, translateRoute(index, canonical, activeLocale), context)) return resolved
  return localeUrl(index, activeLocale, canonical, context) + suffix
}
