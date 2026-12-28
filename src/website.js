/**
 * Website
 *
 * Manages pages, themes, and localization for a website instance.
 */

import Page from './page.js'
import DataStore from './datastore.js'
import EntityStore from './entity-store.js'
import FetcherDispatcher from './fetcher-dispatcher.js'
import ObservableState from './observable-state.js'
import { normalizeSeo } from './seo.js'
import { siteAddress, pageUrl } from './site-address.js'
import { resolveDefaultLocale, localeLabel } from './locale-config.js'
import { isDynamicRoute, matchDynamicRoute, applyRecordHead, routeBinding, routeFieldOf, routeParamName, parentRouteOf } from './route-match.js'
import { resolveFetchConfigs, pageRouteQuery, recordPages } from './fetch-config.js'
import { declaredKeys, previewFor } from './data-keys.js'
import { pageRecordConfig, planFor, runPlanSync } from './page-data.js'
import { findLayoutEntry } from './layout-name.js'
import { defaultSectionType } from './section-type.js'
import { resolveService } from './services.js'
import {
  routeIndex,
  resolveRoute as resolveRouteIn,
  localeUrl,
  localeUrlOnAddress,
  canonicalRoute,
  translateRoute as translateRouteIn,
  reverseTranslateRoute as reverseTranslateRouteIn,
} from './resolve-route.js'
import { applyBasePath } from './base-path.js'

/**
 * Services whose provider is not simply an address, keyed by name.
 *
 * ⭐ **Only `search` is here, and only because it has a LOCAL provider** — the
 * prebuilt index answers with no address at all. Everything else resolves to
 * `resolveService(website, name).url !== null`, so an entry here is the
 * exception rather than the pattern. Read by `Website.isServiceEnabled`.
 */
const SERVICE_RESOLVERS = {
  search: (website) => website.isSearchEnabled(),
}

/**
 * A value's entry for a language: by its tag, then each shorter tag, ignoring case (RFC 4647 §3.4
 * lookup). `zh-Hant-TW` tries `zh-Hant-TW`, `zh-Hant`, `zh`. Returns the first non-empty entry.
 *
 * @param {Object} obj - entries keyed by language tag
 * @param {string} lang - a language tag
 * @returns {*} the entry, or undefined
 */
function entryForLanguage(obj, lang) {
  if (!obj || !lang) return undefined
  const keys = Object.keys(obj)
  for (let tag = String(lang); tag; tag = tag.slice(0, Math.max(tag.lastIndexOf('-'), 0))) {
    const key = Object.hasOwn(obj, tag) ? tag : keys.find((k) => k.toLowerCase() === tag.toLowerCase())
    if (key !== undefined && obj[key]) return obj[key]
  }
  return undefined
}

/**
 * A payload's pages, each at its own route: the one its folder gives it, in every language. It is
 * what a component compares with the route being read (`normalizeRoute`) and with the links an
 * author wrote, and what a static build's payload holds.
 *
 * A host may publish a language's pages at the addresses that language shows (`/domaines` for
 * `/practice`), naming each pair in `config.i18n.routeTranslations`. They get their own routes back
 * here, before anything reads them, and every address is still written as the language shows it
 * (`translateRoute`). ⛔ Until 2026-12-23 `page.route` was the address shown, on such a site alone: a
 * menu marked no page as the one being read, and a docs page had no previous or next.
 *
 * Which of the two a payload holds is read from the pairs: a page at the address shown for it, with
 * none at its own route, and no pair the other way around. A page's own route is what its address
 * reads back to, so a parametric page's comes from what precedes its parameter, as the address of
 * one of its records does: read off a pair for the whole pattern, it could differ from theirs, and
 * the app would find no page where the host served one.
 *
 * @param {Array<Object>} pages
 * @param {Object} config - the site config the pages came with
 * @returns {Array<Object>} the same array when its pages are at their own routes already
 */
function pagesAtOwnRoutes(pages, config) {
  const locale = config.activeLocale
  const pairs = Object.entries(config.i18n?.routeTranslations?.[locale] || {})
  const at = new Set(pages.map((page) => page.route))
  const only = (here, there) => at.has(here) && !at.has(there)
  if (!pairs.some(([own, shown]) => only(shown, own)) || pairs.some(([own, shown]) => only(own, shown))) return pages
  const index = routeIndex({ config })
  // `/:` set aside, so that no pair for a pattern is taken for it.
  const own = (route) =>
    typeof route === 'string'
      ? reverseTranslateRouteIn(index, route.replaceAll('/:', '/\0'), locale).replaceAll('/\0', '/:')
      : route
  return pages.map((page) => ({ ...page, route: own(page.route), parent: own(page.parent) }))
}

/**
 * Website — orchestration root for a single site instance.
 *
 * Accepts the site content payload plus the primary foundation and any
 * extensions. Owns the DataStore (pure cache), EntityStore (cascade resolver),
 * FetcherDispatcher (route walker + cache+in-flight wiring), and `state`
 * (site-wide observable slots). Pages are constructed from the content payload;
 * each page owns its own ObservableState.
 *
 * Content-only rebuilds keep the dispatcher and state in place. Foundation
 * swaps reassemble the dispatcher but preserve the DataStore and state so the
 * editor's live-edit path doesn't wipe either between keystrokes.
 *
 *   new Website({ content, foundation?, extensions?, defaultFetcher?, dev?, uniweb? })
 */
export default class Website {
  constructor({
    content = {},
    foundation = null,
    extensions = [],
    defaultFetcher = null,
    transport = null,
    dev = false,
    uniweb = null,
  } = {}) {

    // ─── Foundation / dispatcher state (not re-derived on rebuild) ───
    this._foundation = foundation
    this._extensions = extensions
    this._defaultFetcher = defaultFetcher
    // Runtime-level transport override (editor preview bridge). Stored so
    // rebuild() reassembles the dispatcher with the same override in place.
    this._transport = transport
    this._dev = dev
    // The Uniweb that made this Website, if one did — what `makeCurrent` points the global at.
    this._uniweb = uniweb

    this.dataStore = new DataStore()
    this.fetcher = new FetcherDispatcher({
      foundation,
      extensions,
      dataStore: this.dataStore,
      defaultFetcher,
      transport,
      dev,
    })
    this.entityStore = new EntityStore({ website: this, dev })

    // Observable site-wide state — allocated on first access via the `state`
    // getter, survives content rebuilds. Read-only prop (no `website.state = X`
    // reassignment) so callers can only mutate slots via website.state.set(...).
    this._state = null

    // ─── Fields populated by _applyContent (declared up front so Object.seal works) ───
    this.name = ''
    this.description = ''
    // The site's address and how its pages are addressed, as whoever serves it states them
    // (`config.url`, `config.trailingSlash`; `./site-address.js`). Null: unknown.
    this.url = null
    this.trailingSlash = false
    this._layoutSets = {}
    this.notFoundPage = null
    this._dynamicPageData = new Map()
    this._dynamicPageCache = new Map()
    // query name → the page its records link to (`recordPageFor`), worked out on first ask
    this._recordPages = null
    this.pages = []
    this.activePage = null
    this.pageRoutes = []
    this.themeData = {}
    this.config = {}
    this.seo = {} // site-level SEO/social defaults (normalized; cascade to pages)
    this.keywords = null // site-level default keywords (localized list or null)
    this.siteDefaultLocale = 'en'
    this.defaultLocale = 'en'
    this.activeLocale = 'en'
    this.locales = []
    this.activeLang = 'en'
    this.langs = []
    // What a URL names — the one rule, over this content (`./resolve-route.js`).
    this._routeIndex = null
    // A payload page → its Page, for the pages `resolveRoute` names.
    this._pageOfData = new Map()
    this.basePath = ''
    this.assets = {}
    this._pageIdMap = new Map()

    this._applyContent(content)

    Object.seal(this)
  }

  /**
   * Populate content-derived fields from a site-content payload. Called once
   * from the constructor and again from `rebuild({ content })`. All state that
   * belongs on the Website but derives from the content payload lives here.
   *
   * @private
   */
  _applyContent(content) {
    const {
      pages: carried = [],
      theme = {},
      config = {},
      layouts,
      notFound,
      assets = {},
    } = content || {}
    const pages = pagesAtOwnRoutes(carried, config)

    this.name = config.name || ''
    this.description = config.description || ''
    this.url = siteAddress(config.url)
    this.trailingSlash = config.trailingSlash === true

    // Layout areas (header/footer/left/right pages scoped per named layout).
    this._layoutSets = {}
    if (layouts && typeof layouts === 'object') {
      for (const [name, areaData] of Object.entries(layouts)) {
        this._layoutSets[name] = {}
        for (const [areaName, pageData] of Object.entries(areaData)) {
          if (pageData) {
            this._layoutSets[name][areaName] = new Page(pageData, `layout-${name}-${areaName}`, this)
          }
        }
      }
    }

    // 404 / not-found page (content payload or /404 route).
    const notFoundData = notFound || pages.find((p) => p.route === '/404') || null
    this.notFoundPage = notFoundData ? new Page(notFoundData, 'notFound', this) : null

    const regularPages = pages.filter((page) => page.route !== '/404')

    // Dynamic route templates — retained in original form so the Website can
    // materialize concrete pages on demand (/blog/:slug → /blog/my-post).
    this._dynamicPageData = new Map()
    for (const pageData of regularPages) {
      if (pageData.isDynamic || isDynamicRoute(pageData.route)) {
        this._dynamicPageData.set(pageData.route, pageData)
      }
    }
    this._dynamicPageCache = new Map()
    this._recordPages = null

    this._pageOfData = new Map()
    this.pages = regularPages.map((page, index) => {
      const instance = new Page(page, index, this)
      this._pageOfData.set(page, instance)
      return instance
    })
    this._routeIndex = routeIndex({ ...content, pages })
    this.buildPageHierarchy()

    this.activePage =
      this.pages.find((page) => page.isIndex && page.getNavRoute() === '/') ||
      this.pages[0] ||
      null

    this.pageRoutes = this.pages.map((page) => page.route)
    this.themeData = theme
    this.config = config

    // Site-level SEO/social metadata — defaults that cascade to every page's
    // effective head meta (Page.getHeadMeta). `config.seo` / `config.keywords`
    // ride the raw site.yml spread; normalize seo to the canonical shape here.
    this.seo = normalizeSeo(config.seo)
    this.keywords = config.keywords || null

    this.siteDefaultLocale = resolveDefaultLocale(config)
    this.defaultLocale = config.domainLocale || this.siteDefaultLocale
    this.activeLocale = config.activeLocale || this.defaultLocale

    this.locales = this.buildLocalesList(config)
    this.activeLang = this.activeLocale
    this.langs = this.locales.map((l) => ({ label: l.label || l.code, value: l.code }))

    this.assets = assets
  }

  /**
   * ⭐ A DISPATCHER OF THIS SITE'S TRANSPORTS OVER A CACHE OF THE CALLER'S — for a caller that
   * fetches this site's data without touching what the page is rendering from, and with a
   * transport of its own.
   *
   * The one caller is a host's data step: it is handed the transport per request (a function does
   * not survive every isolate boundary, so it cannot be wired in at construction), and it must
   * fetch fresh rather than serve whatever an earlier request left in the graph's cache. What it
   * must NOT do is answer with the framework default where the site chose a foundation transport,
   * which is what building a plain fetcher of its own would do — hence this.
   *
   * @param {Object} options
   * @param {import('./datastore.js').default} options.dataStore - the caller's cache
   * @param {{ resolve: Function }|null} [options.defaultFetcher] - its transport, for every
   *   request the site routes to no named transport
   * @returns {FetcherDispatcher}
   */
  dispatcherFor({ dataStore, defaultFetcher = null }) {
    return new FetcherDispatcher({
      foundation: this._foundation,
      extensions: this._extensions,
      dataStore,
      defaultFetcher,
      transport: this._transport,
      dev: this._dev,
    })
  }

  /**
   * Forget the answers this Website holds, and the parametric pages made from them.
   *
   * ⭐ For a caller that renders many pages or requests on one Website, so that each render
   * starts from the answers its own page carries (`render(target, { fetchedData })` in
   * `@uniweb/runtime/ssr`). ⛔ Emptying the store alone is not enough: a parametric page takes
   * its title, description and not-found state from the store when it is first made, and is
   * then kept by route (`_pageFor`), so it would go on showing what an earlier request found.
   * The store is emptied in place, so every dispatcher built on it sees the same.
   */
  forgetData() {
    this.dataStore.clear()
    this._dynamicPageCache.clear()
  }

  /**
   * Point `globalThis.uniweb` at the Uniweb that made this Website.
   *
   * ⭐ Code that reaches the site through the global reads THAT, not the Website it was handed:
   * a block resolving its component (`Block#initComponent`, kept on the block), the props
   * pipeline, this class's own foundation config, and kit in every foundation
   * (`getUniweb().activeWebsite`). Every `createUniweb` points the global at the newest instance,
   * so a caller holding several in one process (a host serving many sites, publishes or locales)
   * must point it back before it uses another. The render door and the data step do
   * (`@uniweb/runtime/ssr`). A Website built without a Uniweb has none to point at, and leaves
   * the global as it is.
   */
  makeCurrent() {
    if (this._uniweb) globalThis.uniweb = this._uniweb
  }

  /**
   * Rebuild in place. Content-only rebuilds preserve the dispatcher and all
   * state (site and per-page). Passing `foundation` or `extensions` reassembles
   * the dispatcher; the DataStore cache survives so warm entries aren't lost.
   *
   * The returned value is `this` for chaining.
   *
   * @param {Object} options
   * @param {Object} [options.content] - New site-content payload.
   * @param {Object} [options.foundation] - New primary foundation module.
   * @param {Array}  [options.extensions] - New extensions array.
   * @returns {Website}
   */
  rebuild({ content, foundation, extensions } = {}) {
    const foundationChanged = foundation !== undefined
    const extensionsChanged = extensions !== undefined
    if (foundationChanged) this._foundation = foundation
    if (extensionsChanged) this._extensions = extensions

    if (foundationChanged || extensionsChanged) {
      this.fetcher = new FetcherDispatcher({
        foundation: this._foundation,
        extensions: this._extensions,
        dataStore: this.dataStore,
        defaultFetcher: this._defaultFetcher,
        transport: this._transport,
        dev: this._dev,
      })
    }

    if (content !== undefined) this._applyContent(content)
    return this
  }

  /**
   * Observable site-wide state. Foundations write cross-page values here
   * (authenticated user, appearance preference, a filter set on /search
   * that other pages honor); fetchers read it via ctx.website.state when
   * handling site-level fetch configs. Lazily allocated on first read —
   * sites that never touch state never build one.
   */
  get state() {
    if (!this._state) this._state = new ObservableState()
    return this._state
  }

  /**
   * Build locales list from config
   * Supports both string codes and objects: ['es', 'fr'] or [{code: 'es', label: 'Español'}]
   * Every returned locale carries a resolved `label`: an explicitly configured
   * one wins, otherwise it comes from LOCALE_DISPLAY_NAMES, otherwise the code
   * uppercased. It used to be passed through only when configured, which made
   * the common foundation idiom `locale.label || locale.code` render "fr"
   * instead of "Français" for a plain-string `languages:` entry — i.e. the form
   * locale-config tells authors to migrate to was the one that read worse.
   * @private
   */
  buildLocalesList(config) {
    const defaultLocale = resolveDefaultLocale(config)
    const languages = config.languages || []

    // Normalize input: convert strings to objects, keep objects as-is
    const normalizeLocale = (locale) => {
      if (typeof locale === 'string') {
        return { code: locale }
      }
      // Object with code and optional label
      return { code: locale.code, ...(locale.label && { label: locale.label }) }
    }

    // Start with default locale (may not be in languages list)
    const localeMap = new Map()
    localeMap.set(defaultLocale, { code: defaultLocale })

    // Add configured languages (may include objects with labels)
    for (const locale of languages) {
      const normalized = normalizeLocale(locale)
      // Merge with existing (to preserve labels if default locale also in languages with label)
      if (localeMap.has(normalized.code)) {
        const existing = localeMap.get(normalized.code)
        localeMap.set(normalized.code, { ...existing, ...normalized })
      } else {
        localeMap.set(normalized.code, normalized)
      }
    }

    // Build final array with isDefault flag
    return Array.from(localeMap.values()).map(locale => ({
      ...locale,
      label: localeLabel(locale),
      isDefault: locale.code === defaultLocale
    }))
  }

  /**
   * Translate a canonical route to a locale-specific display route
   * Supports exact match and prefix match (e.g., /blog → /noticias also applies to /blog/my-post)
   *
   * One rule with the resolver's (`./resolve-route.js`), over the same content.
   *
   * @param {string} canonicalRoute - Internal route (e.g., '/about')
   * @param {string} [locale] - Target locale (defaults to active locale)
   * @returns {string} Translated route or original if no translation exists
   */
  translateRoute(canonicalRoute, locale = this.activeLocale) {
    return translateRouteIn(this._routeIndex, canonicalRoute, locale)
  }

  /**
   * Reverse-translate a display route back to the canonical route
   * Used when resolving incoming URLs to find the matching page
   *
   * ⭐ It DECODES first (`./resolve-route.js`): a browser percent-encodes a translated slug —
   * `/Sites-Web/Th%C3%A8me-du-site-Web` — and the translations are authored as plain text.
   * Without it every translated route carrying a non-ASCII character or an apostrophe resolved
   * to nothing, while the same route with an all-ASCII slug worked.
   *
   * @param {string} displayRoute - Display route (e.g., '/acerca-de')
   * @param {string} [locale] - Source locale (defaults to active locale)
   * @returns {string} Canonical route or original if no translation exists
   */
  reverseTranslateRoute(displayRoute, locale = this.activeLocale) {
    return reverseTranslateRouteIn(this._routeIndex, displayRoute, locale)
  }

  /**
   * Build parent-child relationships between pages based on route structure
   * E.g., /getting-started/installation is a child of /getting-started
   * Also builds page ID map for makeHref() resolution
   * @private
   */
  buildPageHierarchy() {
    // Build a map of route to page for parent lookup: the first page at a route, as the resolver's
    // lookup finds it, but never a folder's index page where its folder shares the route (below).
    const pageMap = new Map()
    const entriesAt = new Map()
    for (const page of this.pages) entriesAt.set(page.route, (entriesAt.get(page.route) || 0) + 1)
    // A folder's index page published at the folder's own route, as a backend publishes one: its
    // declared parent is that route, which its folder holds too. It is the folder's child, never
    // the page's above the folder (`isFolderIndex` in `./resolve-route.js`, the resolver's rule).
    // ⛔ Until 2026-12-22 it was the page above's, so a menu listed it beside its own folder.
    const ofFolder = (page) => page.isIndex && page.parentRoute === page.route && entriesAt.get(page.route) > 1
    for (const page of this.pages) {
      if (!pageMap.has(page.route) || (ofFolder(pageMap.get(page.route)) && !ofFolder(page))) pageMap.set(page.route, page)
    }

    // ⭐ THE ONE PARENT RULE (`parentRouteOf`, `./route-match.js`): the declared
    // parent route (`pages[].parent`, set by our build) when it names a page, else
    // the route minus its last segment when a page holds that route. A top-level
    // page (e.g. /Features) is NOT a child of the homepage. The prefetch and the
    // static build call the same rule, so the parent a section inherits from and
    // the parent a parametric page's route query is read from are one page in
    // every lane — a payload that omits `parent` (published payloads may) changes
    // nothing. Children arrays are needed for nav filtering and getNavigableRoute.
    const has = (route) => pageMap.has(route)
    for (const page of this.pages) {
      const parentRoute = ofFolder(page) ? page.route : parentRouteOf(page.route, { declared: page.parentRoute, has })
      const parent = parentRoute ? pageMap.get(parentRoute) : null
      if (parent && parent !== page) {
        parent.children.push(page)
        page.parent = parent
      }
    }

    // ⭐ What a `page:` link names a page BY — its stable id, else its route, and nothing else
    // [Diego, 2026-10-29]: every site's data carries both, a static build's and a hosted site's
    // alike. The homepage's route is the empty name, registered like any other, so `page:/`
    // names it (`_pageByRef`). ⛔ Until 2026-10-29 a page's folder under `pages/` was a third
    // name, added because the homepage had no route name — and a hosted site's data carries no
    // folder, so `page:home` resolved in a static build and nowhere a backend served the site.
    this._pageIdMap = new Map()
    for (const page of this.pages) {
      // Explicit stableId takes priority (survives page reorganization)
      if (page.stableId) {
        this._pageIdMap.set(page.stableId, page)
      }
      // Route-based lookup (normalized, without leading/trailing slashes; the homepage's is '')
      if (typeof page.route !== 'string') continue
      const routeId = this.normalizeRoute(page.route)
      if (!this._pageIdMap.has(routeId)) {
        this._pageIdMap.set(routeId, page)
      }
    }
  }

  /**
   * The page a `page:` reference names (`_pageIdMap`): by stable id, else by route, a target read
   * the way a route is — `page:/` the homepage, `page:/docs/` the page `page:docs` names.
   *
   * @param {string} ref - what follows `page:`, before any `#`
   * @returns {Page|undefined}
   */
  _pageByRef(ref) {
    if (typeof ref !== 'string') return undefined
    return this._pageIdMap.get(ref) ?? this._pageIdMap.get(ref.replace(/^\/+/, '').replace(/\/+$/, ''))
  }

  /**
   * Get page by route — the page a URL names, or undefined.
   *
   * ⭐ **The rule is `resolveRoute`** (`./resolve-route.js`), the one every lane calls: the
   * active locale's prefix, the page as given or by its translated route (a folder resolving to
   * its `isIndex` child), an index page by its own URL, then the parametric pages in page order.
   * This maps what it names to this Website's Page — a parametric page's concrete Page made here,
   * with its record looked up (`_createDynamicPage`).
   *
   * A page that redirects is still returned: it is the page the URL names, and what to do about
   * its redirect is `resolveRoute`'s to say. A URL naming no page — the locale served unprefixed,
   * asked for with its prefix, included — returns undefined.
   *
   * @param {string} route - The route to find
   * @returns {Page|undefined}
   */
  getPage(route) {
    const result = resolveRouteIn(this._routeIndex, route, this._routeContext())
    return result.kind !== 'notFound' && result.page ? this._pageFor(result) : undefined
  }

  /**
   * ⭐ **WHAT A URL NAMES, on this Website** — `resolveRoute` (`./resolve-route.js`), with its
   * page as this Website's Page: a page, a redirect (`location`, `status`, `reason`), a page
   * served from elsewhere (`rewrite`), or not found (`page`: the site's not-found page, or null).
   *
   * @param {string} route - a path, with any deployment base removed
   * @returns {Object} the resolution
   */
  resolveRoute(route) {
    const result = resolveRouteIn(this._routeIndex, route, this._routeContext())
    if (result.kind === 'notFound') return { ...result, page: this.notFoundPage }
    if (!result.page) return result
    return { ...result, page: this._pageFor(result) ?? null }
  }

  /** The locale context a route is resolved in: this Website's, which a host may have set. */
  _routeContext() {
    return { activeLocale: this.activeLocale, defaultLocale: this.defaultLocale }
  }

  /**
   * The Page of a resolution: the payload page's own, or — for a parametric page — the concrete
   * page at the resolved route, from the cache or made now.
   *
   * @private
   */
  _pageFor({ page, route, params, template, subroute }) {
    if (!template) return this._pageOfData.get(page)
    // The concrete page's own route: the path matched, less the part below it that is the page's
    // own state (`subroute`, on a page that says `subroutes: true` — `resolve-route.js`).
    const own = subroute && subroute !== '/' ? route.slice(0, -subroute.length) : route
    if (this._dynamicPageCache.has(own)) return this._dynamicPageCache.get(own)
    const templatePage = this._pageOfData.get(page)
    const result = templatePage ? this._createDynamicPage(templatePage, own, params) : null
    if (!result) return undefined
    const { page: dynamicPage, recordsLoaded } = result
    // Only cache when the records were available at creation time. If DataStore was empty,
    // skip caching so the next render recreates the page with fresh data (correct title,
    // not-found state, etc.).
    if (recordsLoaded) this._dynamicPageCache.set(own, dynamicPage)
    return dynamicPage
  }

  /**
   * Match a dynamic route pattern against a concrete path
   * E.g., /blog/:slug matches /blog/my-post => { params: { slug: 'my-post' } }
   *
   * @private
   * @param {string} pattern - Route pattern with :param placeholders
   * @param {string} path - Actual path to match
   * @returns {Object|null} Match result with params, or null if no match
   */
  _matchDynamicRoute(pattern, path) {
    // Delegates to the exported matcher so a host rendering this site
    // server-side can reach the identical rule — see ./route-match.js for why
    // that is a contract rather than an implementation detail.
    return matchDynamicRoute(pattern, path)
  }

  /**
   * Create a dynamic page instance with concrete route and params
   *
   * @private
   * @param {Page} templatePage - The template page with :param route
   * @param {string} concreteRoute - The actual route (e.g., /blog/my-post)
   * @param {Object} params - Matched params (e.g., { slug: 'my-post' })
   * @returns {Page|null} New page instance or null
   */
  _createDynamicPage(templatePage, concreteRoute, params) {
    // Get the original page data
    const originalData = this._dynamicPageData.get(templatePage.route)
    if (!originalData) return null

    // Deep clone the page data
    const pageData = JSON.parse(JSON.stringify(originalData))

    // Update with concrete route and dynamic context
    pageData.route = concreteRoute
    pageData.isDynamic = false // No longer a template

    // ⭐ The route's binding — the param the record is matched on, its value, and
    // the variables a query may reference — by the ONE implementation the prefetch
    // and the static build call too (`routeBinding`, `./route-match.js`). The
    // variables are the three standard names under every folder form (ruled
    // 2026-09-04 and 2026-09-11 [Diego]): `[...path]` splits its capture;
    // `[name]` is one segment, `:slug` and `:path` equal to it and `:dir` empty.
    // A page nested inside a parametric page binds its ancestor's param.
    const { paramName, paramValue, variables } = routeBinding(templatePage.route, params, originalData.paramName)

    // Store dynamic context for components to access. ⛔ No `schema`: the key the
    // URL narrows is worked out where it is read (`blockRouteQuery`, `./page-data.js`), from
    // the page, never stored beside it (deleted 2026-09-11).
    pageData.dynamicContext = {
      templateRoute: templatePage.route,
      params: variables,
      paramName,
      paramValue,
    }

    // Set dynamic context on sections so Block instances receive it
    if (pageData.sections && Array.isArray(pageData.sections)) {
      for (const section of pageData.sections) {
        section.dynamicContext = pageData.dynamicContext
      }
    }

    // Try to resolve page metadata from DataStore: the record the page is about,
    // from its ROUTE QUERY — the page's own query, its parent's, the site's, or its
    // sections' shared key, chosen at the page that captured the URL's variable
    // (`pageRouteQuery`; a nested page's is its parametric ancestor's) — read off the
    // same parents the entity store reads (`page.parent`, linked by the one parent
    // rule). ⛔ Until 2026-09-11 this probed only a parent found by stripping the
    // route down to `/` (so a top-level page probed the homepage) and only that
    // parent's fetch, so a page whose route query was its own or the site's never
    // got its title.
    const parentPage = templatePage.parent
    const route = pageRouteQuery(templatePage, {
      routeOf: (p) => p?.route,
      parentOf: (p) => p?.parent ?? null,
      fetchOf: (p) => (p === templatePage ? originalData.fetch : p?.fetch),
      sectionsOf: (p) => (p === templatePage ? originalData.sections : p?._bodySections),
      site: this.config?.fetch,
    })

    if (route && paramValue !== undefined) {
      // Find the record the page is ABOUT via the dispatcher's peek (a sync
      // cache probe), to set the page title / description / notFound flag
      // before the page instance is constructed.
      //
      // ⛔ RESOLVED THE WAY THE ENTITY STORE RESOLVES IT, not the raw declaration.
      // Until 2026-09-04 this peeked `parentPage.fetch` as authored — `{ query,
      // path, as }` — while the store writes under the RESOLVED config: on the
      // asked lane that carries `ask` and no `path`, and on a non-default locale a
      // `/fr/data/…` path. Two different keys for one dataset, so the probe
      // missed on exactly those lanes: no title, no not-found, and the page was
      // never cached (`recordsLoaded` false on every visit). Silent, on a
      // visitor's page — the "write key ≠ read key" failure.
      // ⭐ THE PAGE'S RECORD, BY THE RULE ITS SECTIONS ARE FED BY — the plan for the route
      // key, run against the cache (`./page-data.js`). It is the `current: only` program on
      // either lane: the records service asks the record alone and its answer is definitive,
      // and off the service the record is found in the query's SET — the query as saved, its
      // `limit` included, never a list a fetch narrowed — and only then asked for in full.
      //
      // ⛔ This walked and probed on its own until 2026-09-19, which is how it came to peek a
      // key the store never wrote (no title, no not-found, never cached — F3, 2026-09-04) and
      // to read a list a fetch had narrowed, calling a record past that `limit` "Not found"
      // (2026-09-13). Both were fixed here and nowhere else, twice over.
      let currentItem = null
      // The cache could answer: a record, or its absence from a set that IS loaded.
      let answered = false

      if (this.fetcher) {
        const fetchConfig = pageRecordConfig({
          pageFetch: originalData.fetch,
          parent: parentPage ?? null,
          route,
          site: this.config?.fetch,
          options: {
            locale: this.getActiveLocale(),
            defaultLocale: this.getDefaultLocale(),
            queries: this.config?.queries ?? null,
            services: this.config?.services ?? null,
            variables,
          },
        })
        if (fetchConfig) {
          const ctx = { website: this }
          const plan = planFor(new Map([[route.key, { cfg: fetchConfig }]]), {
            dynamicContext: { paramName, paramValue },
            route,
            peekRecord: (id) => this.fetcher.peekRecord?.(id),
            // A page is about ONE record, whatever a section's `current:` says about how that
            // section uses it.
            current: 'only',
            // This runs before anything has been fetched and must not cause a fetch: it names the
            // page from whatever is held — the record's own answer, or the record inside a set a
            // list page already holds — and says nothing when neither is.
            opportunistic: true,
          })
          const out = runPlanSync(plan, { peek: (request) => this.fetcher.peek(request, ctx) })
          const found = out.data?.[route.key]
          if (found !== undefined) {
            // The cache answered: the record, or `[]` for a set that does not hold it.
            answered = true
            currentItem = found.length > 0 ? found[0] : null
          }
        }
      }

      if (currentItem) {
        // ⭐ The record gives the page its title, its description and its shared picture, by its type,
        // else by its fields' names, as it does its search result. ⛔ Until 2026-09-14 this read `title`
        // alone, so a person record kept the template's title, `:slug`.
        applyRecordHead(pageData, currentItem, this.entityPreview(currentItem, route.config?.query ?? route.key))
      } else if (answered) {
        // The cache answered and the record is not there: the set is loaded and this ID is
        // not in it, or the record question answered `[]` — definitive not found.
        pageData.title = 'Not found'
        pageData.notFound = true
      }

      // Track whether the records were available at creation time — which is exactly
      // whether the plan could be answered from the cache. Note: the matched record and the
      // sibling list are intentionally NOT stored on dynamicContext — nothing reads them
      // (its shape is { templateRoute, params, paramName, paramValue }; the record reaches
      // components via content.data, the others via `fetch: { query, current: exclude }`).
      pageData._recordsLoaded = answered
    }

    // Create the page instance
    const dynamicPage = new Page(pageData, `dynamic-${concreteRoute}`, this)

    // Copy parent reference from template
    dynamicPage.parent = templatePage.parent

    return { page: dynamicPage, recordsLoaded: pageData._recordsLoaded ?? true }
  }

  /**
   * Make a page the active one: the page on screen, which whatever adapts to the page reads — a
   * header's next block, the language switcher, page state, a contents rail. A renderer hands in
   * the Page it renders; a route is looked up.
   *
   * ⭐ By the Page, where the caller holds it. The site's not-found page has no route of its own
   * (a parametric page can match `/404`), and a parametric page whose records are not held yet is
   * made anew by each lookup, so a route could name another Page than the one rendered. ⛔ Until
   * 2026-11-06 both renderers set it by route: the not-found page rendered with another page
   * active, and a header read that page's opening section while the runtime laid the header over
   * this one's.
   *
   * @param {Page|string} pageOrRoute
   */
  setActivePage(pageOrRoute) {
    const page = pageOrRoute instanceof Page ? pageOrRoute : this.getPage(pageOrRoute)
    if (page) {
      this.activePage = page
    }
  }

  /**
   * Set the deployment base path
   * Called by runtime during initialization from Vite's BASE_URL
   *
   * @param {string} path - The base path (e.g., '/templates/international')
   */
  setBasePath(path) {
    if (!path || path === '/') {
      this.basePath = ''
    } else {
      this.basePath = path.endsWith('/') ? path.slice(0, -1) : path
    }
  }

  /**
   * Get remote layout component from foundation config
   * @param {string|null} layoutName - Named layout to look up (null = default)
   */
  getRemoteLayout(layoutName) {
    const config = globalThis.uniweb?.foundationConfig
    if (!config?.layouts) return null
    return findLayoutEntry(config.layouts, layoutName) ?? null
  }

  /**
   * Get default layout name from foundation config
   * @returns {string|null}
   */
  getDefaultLayoutName() {
    return globalThis.uniweb?.foundationConfig?.defaultLayout || null
  }

  /**
   * The type a section that names none renders with — the foundation's
   * `defaultSection`, else `Section` (`section-type.js`, the rule a push fills by too).
   */
  getDefaultBlockType() {
    return defaultSectionType(globalThis.uniweb?.foundationConfig)
  }

  // ─────────────────────────────────────────────────────────────────
  // Layout Areas (general named areas)
  // ─────────────────────────────────────────────────────────────────

  /**
   * Get blocks for a specific area, with layout name resolution
   * @param {string} areaName - Area name (e.g., 'header', 'footer', 'left', 'sidebar')
   * @param {string} [layoutName] - Named layout to look in (falls back to 'default')
   * @returns {Block[]|null}
   */
  getAreaBlocks(areaName, layoutName) {
    // A named layout's areas are its own: an area it lacks is absent, never
    // borrowed from the default layout.
    const named = findLayoutEntry(this._layoutSets, layoutName)
    if (named) {
      return named[areaName]?.bodyBlocks || null
    }
    // Fallback to 'default' layout
    if (this._layoutSets.default) {
      return this._layoutSets.default[areaName]?.bodyBlocks || null
    }
    return null
  }

  /**
   * Get all areas for a layout as { areaName: Block[] }
   * @param {string} [layoutName] - Named layout (falls back to 'default')
   * @returns {Object} Map of areaName -> Block[]
   */
  getLayoutAreas(layoutName) {
    const layoutSet = findLayoutEntry(this._layoutSets, layoutName || 'default') || this._layoutSets.default
    if (!layoutSet) return {}

    const areas = {}
    for (const [areaName, page] of Object.entries(layoutSet)) {
      if (page?.bodyBlocks) {
        areas[areaName] = page.bodyBlocks
      }
    }
    return areas
  }

  /**
   * Get layout metadata from foundation config
   * @param {string} layoutName - Layout name
   * @returns {Object|null} Layout meta { transitions, layers, scroll, defaults } — a page's areas are its site's `layout/` folder (`getLayoutAreas`)
   */
  getLayoutMeta(layoutName) {
    return findLayoutEntry(globalThis.uniweb?.foundationConfig?.layoutMeta, layoutName) || null
  }

  /**
   * Whether view transitions are enabled for SPA navigation.
   * Defaults to true — the browser's default crossfade is progressive
   * enhancement with no downside. Foundations can set viewTransitions: false
   * in foundation.js to disable.
   * @type {boolean}
   */
  get viewTransitions() {
    return globalThis.uniweb.foundationConfig?.viewTransitions !== false
  }

  /**
   * Get routing components (Link, useNavigate, etc.)
   */
  getRoutingComponents() {
    return globalThis.uniweb?.routingComponents || {}
  }

  /**
   * Make href (for link transformation)
   * Resolves page: references to actual routes
   *
   * @param {string} href - The href to transform
   * @returns {string} Resolved href
   *
   * @example
   * makeHref('page:getting-started')           // → '/docs/getting-started'
   * makeHref('page:getting-started#install')   // → '/docs/getting-started#section-install'
   * makeHref('page:docs/api')                  // → '/docs/api' (route-based)
   * makeHref('page:/#features')                // → '/#section-features' (the homepage)
   * makeHref('/about')                         // → '/about' (passthrough)
   */
  makeHref(href) {
    if (!href || !href.startsWith('page:')) return href
    const withoutPrefix = href.slice(5)

    // Parse page reference: page:pageId#sectionId
    const [pageId, sectionId] = withoutPrefix.split('#')

    // Look up the page by its stable id, else its route (`_pageByRef`)
    const page = this._pageByRef(pageId)

    if (!page) {
      // Page not found - return original href (or could warn in dev)
      if (typeof console !== 'undefined' && typeof process !== 'undefined' && process?.env?.NODE_ENV !== 'production') {
        console.warn(`[makeHref] Page not found: ${pageId}`)
      }
      return href
    }

    // Build the resolved href
    let resolvedHref = page.route

    // Add section hash if specified (with section- prefix for DOM ID)
    if (sectionId) {
      resolvedHref += `#section-${sectionId}`
    }

    return resolvedHref
  }

  /**
   * ⭐ THE `content.data` KEYS A COMPONENT RECEIVES — its `data:` (`meta.data`, as the build
   * leans it), then its foundation's `main.js` `data:`, each with its schema ref
   * (`declaredKeys`, `./data-keys.js`; ruled 2026-09-14 [Diego]). A component with no
   * `data:` receives only its foundation's keys, which reach every section because its
   * handlers run for every section.
   *
   * @param {Object|null} meta - the component's runtime meta (`uniweb.getComponentMeta`)
   * @returns {Array<[string, string|null]>}
   */
  declaredKeys(meta) {
    return declaredKeys(meta?.data, this._foundation?.default?.capabilities?.data)
  }

  /**
   * ⭐ WHAT STANDS FOR AN ENTITY WHERE NOTHING DRAWS IT, AS ITS TYPE SAYS — its title, a line about it, a
   * picture — by the function its foundation has for the type (`previewFor`, `./data-keys.js`), which the
   * build makes from the data schema. The page about it and a search result for it both ask here first.
   * Null when the type says nothing: the page then goes by the names such fields usually have
   * (`applyRecordHead`), and a result keeps the title it came with.
   *
   * ⭐ Read from the record whole where it is held, as it is once a section of the page has asked for it:
   * an article with no excerpt is described by the first words of its text, which its card doesn't have.
   *
   * @param {Object} record - its card, as a query answers it
   * @param {string} query - the query it came from, which says its type
   * @returns {{ title?: string, description?: string, image?: string, thumbnail?: string }|null}
   */
  entityPreview(record, query) {
    const preview = previewFor(this.config?.queries?.[query]?.schema, [this._foundation, ...(this._extensions || [])])
    return (record && preview?.(this.fetcher?.peekRecord?.(record.$uuid)?.record ?? record)) || null
  }

  /**
   * ⭐ THE PAGE A QUERY'S RECORDS LINK TO — `{ route, paramName }`: the parametric page
   * whose route query IS the query, by name, the first in page order (`recordPages`,
   * `./fetch-config.js`), with its route translated for the active locale. Null when the
   * site has no such page, and then a record of the query has no link.
   *
   * This is what fills a delivered record's `$route` (`EntityStore`) when its fetch picks
   * no `detailPage`, and how a caller outside a parametric page learns which record field
   * the page's URL is built on: `kit`'s `useWholeRecord` asks it so a hover card and the
   * page it links to address the record by the SAME field.
   *
   * ⛔ Replaces `detailTemplateFor(name)` (2026-09-14), which matched a binding key OR a
   * query name — so a page whose route query merely landed under the same key answered
   * for another query's records.
   *
   * @param {string} query - a query's name
   * @returns {{ route: string, paramName: string } | null}
   */
  recordPageFor(query) {
    if (typeof query !== 'string' || !query) return null
    this._recordPages ??= recordPages(this.pages, this._pageAccess())
    const found = this._recordPages.get(query)
    if (!found) return null
    return {
      route: this.translateRoute(found.route),
      paramName: routeParamName(found.route, found.page?.dynamicContext?.paramName ?? found.page?.paramName),
    }
  }

  /**
   * How the rules in `./fetch-config.js` read this graph's pages (`recordPages`, `pageRouteQuery`).
   *
   * ⭐ A page goes by the route PATTERN it answers to — the entity store's reading
   * (`blockRouteQuery`). A static build replaces a parametric page with one concrete page per
   * record (`expandDynamicPages`), each carrying its template's route as
   * `dynamicContext.templateRoute`; the payload it prerenders and hydrates holds those,
   * and no template. ⛔ Read from the templates alone, `recordPageFor` found no page there, and
   * no record of a prerendered site had a link (measured on the `dynamic` template).
   * @private
   */
  _pageAccess() {
    return {
      routeOf: (page) => page?.dynamicContext?.templateRoute ?? page?.route,
      parentOf: (page) => page?.parent ?? null,
      fetchOf: (page) => page?.fetch,
      sectionsOf: (page) => page?._bodySections,
      site: this.config?.fetch,
    }
  }

  /**
   * The record field that fills the URL of a page a fetch picked with `detailPage`: the one THAT
   * page's route query binds `:slug` to (`routeFieldOf`), or null for the record's `$name`.
   *
   * ⛔ Until 2026-12-28 the fetch's own query was asked. So a list from a parametric query,
   * `where: { tags: :slug }`, pointed at the blog's page linked its articles to `/blog/<tag>`; and an
   * API's list pointed at a page whose query names its records by a field had no link at all.
   *
   * @param {string} pageRef - as `resolveDetailPageTemplate` takes it
   * @returns {string|null}
   */
  detailPageField(pageRef) {
    const page = this._pageByRef(pageRef.replace(/^page:/, ''))
    const query = page && pageRouteQuery(page, this._pageAccess())?.config?.query
    return routeFieldOf(this.config?.queries?.[query])
  }

  /**
   * Resolve a `page:<stable_id>` detail-page reference (from a fetch config's
   * `detailPage`) to a locale-specific route TEMPLATE, e.g. '/blog/:slug'. The
   * entity store interpolates each record's field into the `:param` slot to build
   * a card's href — so a dynamic-list preview links to the query's canonical
   * detail page regardless of which page it sits on.
   *
   * O(1): a `_pageIdMap` lookup (keyed on stable_id, same map makeHref uses), NOT
   * a page-tree scan. Returns null when the ref is unresolvable — the target page
   * was deleted or de-dynamicized (a dangling ref); the caller degrades gracefully
   * (leaves the record without a `route`). Rename-safe: a stable_id survives page
   * reorganization.
   *
   * @param {string} pageRef - `page:<stable_id>` (bare `<stable_id>` also accepted)
   * @returns {string|null} locale-specific route template, or null if unresolvable
   */
  resolveDetailPageTemplate(pageRef) {
    if (!pageRef || typeof pageRef !== 'string') return null
    const id = pageRef.startsWith('page:') ? pageRef.slice(5) : pageRef
    const page = this._pageByRef(id)
    if (!page || !page.route) {
      if (
        typeof console !== 'undefined' &&
        typeof process !== 'undefined' &&
        process?.env?.NODE_ENV !== 'production'
      ) {
        console.warn(`[resolveDetailPageTemplate] Detail page not found: ${pageRef}`)
      }
      return null
    }
    // A static build's payload holds one concrete page per record, each a copy of the template
    // with its id, and no template (`recordPageFor` above reads it the same way): the template's
    // route is the one each record's link fills. ⛔ Until 2026-11-22 this returned the route of
    // whichever copy the id map held last, and every record linked to that one record's page.
    return this.translateRoute(page.dynamicContext?.templateRoute ?? page.route)
  }

  /**
   * Get available languages
   * @deprecated Use getLocales() instead
   */
  getLanguages() {
    return this.langs
  }

  /**
   * Get current language
   * @deprecated Use getActiveLocale() instead
   */
  getLanguage() {
    return this.activeLang
  }

  // ─────────────────────────────────────────────────────────────────
  // Locale API (new)
  // ─────────────────────────────────────────────────────────────────

  /**
   * Get all available locales.
   *
   * `label` is always present and always displayable: an explicitly configured
   * label wins, otherwise it is resolved from LOCALE_DISPLAY_NAMES, otherwise it
   * is the code uppercased. So `locale.label` needs no fallback at the call site
   * — the idiom `locale.label || locale.code` is now redundant rather than
   * load-bearing, and kit's `getLocaleLabel()` is only needed for a code that
   * did not come from here.
   *
   * @returns {Array<{code: string, label: string, isDefault: boolean}>}
   */
  getLocales() {
    return this.locales
  }

  /**
   * Get currently active locale code
   * @returns {string}
   */
  getActiveLocale() {
    return this.activeLocale
  }

  /**
   * Get the default locale code
   * @returns {string}
   */
  getDefaultLocale() {
    return this.defaultLocale
  }

  /**
   * Check if site has multiple locales (useful for showing language switcher)
   * @returns {boolean}
   */
  hasMultipleLocales() {
    return this.locales.length > 1
  }

  /**
   * Set the active locale
   * @param {string} localeCode - Locale code to activate
   */
  setActiveLocale(localeCode) {
    const locale = this.locales.find(l => l.code === localeCode)
    if (locale) {
      this.activeLocale = localeCode
      this.activeLang = localeCode // Keep legacy in sync
    }
  }

  /**
   * Build URL for a specific locale
   * @param {string} localeCode - Target locale code
   * @param {string} route - Page route (default: current page route)
   * @returns {string}
   */
  getLocaleUrl(localeCode, route = null) {
    // Use getNavRoute() so index pages return the clean folder URL
    // (e.g., /Articles instead of /Articles/index)
    const targetRoute = route || this.activePage.getNavRoute()
    // ⭐ One rule with a redirect's destination (`localeUrl`, `./resolve-route.js`): the locale
    // served unprefixed shows the canonical route, a locale with its own domain is that domain,
    // any other is `/{code}` plus its translated route.
    return localeUrl(this._routeIndex, localeCode, targetRoute, this._routeContext())
  }

  /**
   * A page's URL as the public reaches it — absolute, on the site's address — in a locale (default:
   * the active one): the URL its canonical, `og:url`, hreflang and sitemap entry name. As the address
   * serves the site (`localeUrlOnAddress`): a translated route is the route that locale shows, a
   * locale with a domain of its own is that domain, and the rest are prefixed as on the address —
   * which is not how a domain pinned to another locale links to them. Null when the site's address is
   * unknown (`config.url`): a URL guessed from where the page happens to be loaded could be another
   * copy of the site.
   *
   * @param {Object|string} page - A Page, or a route
   * @param {string} [localeCode]
   * @returns {string|null}
   */
  getPageUrl(page, localeCode = this.activeLocale) {
    if (!this.url) return null
    const route = typeof page === 'string' ? page : page?.getNavRoute?.() ?? page?.route
    if (typeof route !== 'string') return null
    const path = localeUrlOnAddress(this._routeIndex, localeCode, route, this._routeContext())
    return pageUrl(this.url, path, { trailingSlash: this.trailingSlash })
  }

  /**
   * A page's URL in each locale the site serves, and the site's default as `x-default` — the
   * hreflang a crawler reads to send each reader to their own. Empty for a site in one locale, or
   * whose address is unknown.
   *
   * @param {Object|string} page - A Page, or a route
   * @returns {Array<{ hreflang: string, url: string }>}
   */
  getPageAlternates(page) {
    if (!this.url || this.locales.length < 2) return []
    const alternates = []
    for (const { code } of this.locales) {
      const url = this.getPageUrl(page, code)
      if (url) alternates.push({ hreflang: code, url })
    }
    const fallback = this.getPageUrl(page, this.siteDefaultLocale)
    if (fallback) alternates.push({ hreflang: 'x-default', url: fallback })
    return alternates
  }

  /**
   * Show the page in another locale.
   *
   * A locale is its own document, with its own content and routes, so this is a page load of
   * `getLocaleUrl()` with the base path applied. A host that hands the runtime each locale's
   * content itself, like an editor's preview, switches its own way instead
   * (`uniweb.localeSwitch`): it is told the locale, the page's canonical route and the URL a
   * page load would go to.
   *
   * For a menu that switches from code, like a `<select>`. A menu of links needs no call:
   * `<Link reload href={website.getLocaleUrl(code)}>` loads the page, and the runtime hands a
   * click on a link to another locale's page to such a host the same way.
   *
   * @param {string} localeCode - One of `getLocales()`
   * @param {string} [route] - The page, canonical or as the active locale shows it
   *   (default: the current page)
   * @returns {boolean} false when the site has no such locale, and nothing happens
   */
  switchLocale(localeCode, route = null) {
    if (!this.getLocale(localeCode)) return false
    const context = this._routeContext()
    const page = route || this.activePage.getNavRoute()
    const url = applyBasePath(localeUrl(this._routeIndex, localeCode, page, context), this.basePath)
    const hostSwitch = globalThis.uniweb?.localeSwitch
    if (hostSwitch) {
      hostSwitch({ locale: localeCode, route: canonicalRoute(this._routeIndex, page, context), url })
    } else if (typeof window !== 'undefined') {
      window.location.assign(url)
    }
    return true
  }

  /**
   * Get locale info by code
   * @param {string} localeCode - Locale code
   * @returns {Object|undefined} Locale object or undefined
   */
  getLocale(localeCode) {
    return this.locales.find(l => l.code === localeCode)
  }

  /**
   * Localize a value
   *
   * A language finds its entry by its own tag, then by each shorter one (`zh-Hant-TW`, `zh-Hant`,
   * `zh`), without regard to case: the lookup of RFC 4647 §3.4. So a value keyed `zh` answers a site
   * whose languages are `zh-CN` and `zh-TW`, where an exact key alone left it empty (measured
   * 2026-11-10 on a site's footer).
   *
   * @param {any} val - Value to localize (object with lang keys, or string)
   * @param {string} defaultVal - Default value if not found
   * @param {string} givenLang - Override language
   * @param {boolean} fallbackDefaultLangVal - Fall back to default language
   * @returns {string}
   */
  localize(val, defaultVal = '', givenLang = '', fallbackDefaultLangVal = false) {
    const lang = givenLang || this.activeLang
    const defaultLang = this.langs[0]?.value || 'en'
    const pick = (obj) =>
      entryForLanguage(obj, lang) || (fallbackDefaultLangVal ? entryForLanguage(obj, defaultLang) : undefined) || defaultVal

    if (typeof val === 'object' && !Array.isArray(val)) return pick(val)

    if (typeof val === 'string') {
      if (!val.startsWith('{') && !val.startsWith('"')) return val

      try {
        const obj = JSON.parse(val)
        if (typeof obj === 'object') return pick(obj)
        return obj
      } catch {
        return val
      }
    }

    return defaultVal
  }

  // ─────────────────────────────────────────────────────────────────
  // Search API
  // ─────────────────────────────────────────────────────────────────

  /**
   * Check if search is enabled for this site.
   *
   * ⛔ `search: false` USED TO LEAVE SEARCH ON. The predicate was
   * `config?.search?.enabled !== false`, and optional chaining short-circuits
   * on `null`/`undefined` only — so `false?.enabled` evaluates `false.enabled`
   * to `undefined`, and `undefined !== false` is `true`. An author writing the
   * natural shorthand for "off" got search **on**, silently.
   *
   * ⚠️ Measured on a live hosted payload 2026-08-25: the boolean form is what
   * actually arrives — that site carried `config.search === true`, which
   * worked only by
   * the same accident. Only the object form is documented, so the boolean is
   * either authored or synthesized upstream; either way it reaches here.
   *
   * ⭐ Why this mattered more than its size: on a backend-hosted site the
   * search index is not emitted (see `getSearchIndexUrl` below), so an operator
   * whose search box is failing reaches for exactly this switch — and it was
   * the one input that did nothing.
   *
   * Both forms now work, and absent still means enabled.
   *
   * @returns {boolean}
   */
  isSearchEnabled() {
    // ⭐ THE ORDER IS resolveService's, the same for every service: the host's
    // offer, then the site's own endpoint, then the site's `false` /
    // `{ enabled: false }` — which decides only where no host offers search. So
    // an author's `search: false` turns the local index off on a static site
    // and does not hide search a host provides; a hosted service is turned off
    // where the host provides it. Until 2026-09-10 this method read the
    // author's switch FIRST, so `search: false` beat a host's offer — the one
    // service where it did, and the opposite of every other.
    //
    // ⭐ THE HOST GETS A SAY, and this is the half that reaches an already-
    // published foundation. A foundation bundles its own frozen copy of
    // `@uniweb/kit`, so a fix made in kit never reaches one built before it.
    // `@uniweb/core` is different: the runtime carries it and re-exports it
    // through the import map, so a foundation of any age calls THIS method.
    //
    // A host that publishes a services block is stating what it offers. If it
    // does not name `search`, the site has no search — and a control for a
    // service the site does not have must not be drawn. That is the rule for
    // every service (`submit` draws no form, `assistant` and `tracking` draw
    // nothing); search was the outlier only because it had a legacy local
    // index to fall through to, and on a host-served site nothing emits one.
    //
    // ⛔ Deliberately no reason and no message: not-provisioned is not an
    // error, and any text a visitor reads is site content — authored and
    // localized — never a string a service layer invents.
    //
    // A site's own `search.endpoint` still works where the host does not offer
    // search, so self-hosted search on a host that does not sell it is
    // untouched. Where the host offers search, its offer wins.
    const { url, source } = resolveService(this, 'search')
    // An address from anyone — the site's own endpoint, or a host's offer.
    if (url) return true
    // 'site': switched off, with no host offering it. 'host': the host declines.
    if (source) return false

    // Nobody spoke: enabled by default — absent means enabled, and a host that
    // publishes no services block at all has declined nothing (the static-host
    // path, where the build emits the local index).
    return true
  }

  /**
   * Is there a provider for this service?
   *
   * ⭐ **The one question a foundation asks before rendering UI for a service**,
   * and the single implementation behind `@uniweb/kit`'s no-argument predicates
   * (`isSearchEnabled()`, `isSubmitEnabled()`, …). Those resolve the active
   * website and call this; they add no logic of their own.
   *
   * ⛔ **"Is there a provider", not "is there an address".** For every service
   * but one those are the same question, because the only possible provider is
   * reached at an address. **Search has two** — an address, or the prebuilt
   * index that needs none (`search.provider: index`) — so `search` resolves
   * through `isSearchEnabled()` above, which also honours the author's switch
   * and a host's decline. ⇒ A service is enabled when *something* provides it.
   *
   * ⚖️ That is a branch in a generic function on purpose. If it lived in the
   * callers instead, `isServiceEnabled('search')` would be a legal call
   * returning `false` on a static site carrying an index — the wrong answer for
   * rendering, on the standalone lane, reachable by anyone using the general
   * form. Here no caller can reach the wrong answer.
   *
   * ⛔ **No explanatory string, ever.** `false` means draw nothing — not a
   * disabled control and not an apology. Not-provisioned is not an error, and
   * any wording would be ours to invent, in one language, for a visitor with no
   * stake in it (`core/src/services.js`).
   *
   * The registry is open: any name resolves, whether or not the framework ships
   * a client for it.
   *
   * @param {string} name - the service name — `search`, `submit`, `backend`, …
   * @returns {boolean}
   */
  isServiceEnabled(name) {
    if (typeof name !== 'string' || !name) return false
    // A map rather than an `if`, so the next service to gain a local provider is
    // an entry rather than a second branch.
    const special = SERVICE_RESOLVERS[name]
    if (special) return special(this)
    return resolveService(this, name).url !== null
  }

  /**
   * Get search configuration
   * @returns {Object} Search configuration
   */
  getSearchConfig() {
    // A boolean `search:` carries no options — normalize it away so every
    // read below (`config.provider`, `config.include?.…`) sees an object.
    // `true || {}` would otherwise yield `true` and every option read would
    // land on a boolean.
    const raw = this.config?.search
    const config = (raw && typeof raw === 'object') ? raw : {}

    return {
      enabled: this.isSearchEnabled(),
      // Which provider serves results. `index` (the default) downloads a
      // prebuilt index and queries it in the browser — free, and works on any
      // host. `endpoint` queries a server-side search API, which is what makes
      // dynamic/API-backed content searchable. Any other value names a
      // foundation-supplied search transport.
      //
      // Kit resolves and loads the provider; core only passes the declaration
      // through, so a site that never searches pays nothing for the vocabulary
      // (see kit's search module for the resolution rules).
      provider: config.provider || 'index',
      // Base-RELATIVE path for the `endpoint` provider. Left raw here: kit
      // resolves it against `basePath`, so one spelling works whether the site
      // is served from the root, from a subdirectory, or from a backend
      // subpath. Undefined unless declared.
      endpoint: config.endpoint,
      indexUrl: this.getSearchIndexUrl(),
      locale: this.getActiveLocale(),
      include: {
        pages: config.include?.pages !== false,
        sections: config.include?.sections !== false,
        headings: config.include?.headings !== false,
        paragraphs: config.include?.paragraphs !== false,
        links: config.include?.links !== false,
        lists: config.include?.lists !== false
      },
      exclude: {
        routes: config.exclude?.routes || [],
        components: config.exclude?.components || []
      }
    }
  }

  /**
   * Get the URL for the search index file.
   *
   * Includes `basePath`, so the URL is correct on a site deployed under a
   * subdirectory (`base: /docs/`) and on a backend-hosted site served from a
   * subpath. Omitting it was a real bug: the returned path was fetched
   * verbatim, so search 404'd on every non-root deployment while data fetching
   * — which resolves the same base — worked.
   *
   * @returns {string} URL to fetch the search index
   */
  getSearchIndexUrl() {
    const locale = this.getActiveLocale()
    const isDefault = locale === this.getDefaultLocale()

    // Default locale uses root path, others use locale prefix
    const path = isDefault ? '/search-index.json' : `/${locale}/search-index.json`

    // `basePath` is already normalized without a trailing slash ('' at root).
    return `${this.basePath || ''}${path}`
  }


  // ─────────────────────────────────────────────────────────────────
  // Page Hierarchy API (for navigation components)
  // ─────────────────────────────────────────────────────────────────

  /**
   * Get page hierarchy for building navigation (navbar, footer, sitemap)
   *
   * This is the primary API for navigation components. It returns pages
   * filtered and formatted for navigation use.
   *
   * @param {Object} options - Configuration options
   * @param {boolean} [options.nested=true] - Return nested hierarchy (with children) or flat list
   * @param {string} [options.for] - Filter for specific navigation: 'header', 'footer', or undefined (all)
   * @param {boolean} [options.includeHidden=false] - Include hidden pages
   * @param {string} [options.under] - The pages below this route, whether or not it is listed itself
   * @param {function} [options.filter] - Custom filter function (page) => boolean
   * @param {function} [options.sort] - Custom sort function (a, b) => number
   * @returns {Array<Object>} Array of page info objects for navigation
   *
   * @example
   * // Get pages for header navigation
   * const headerPages = website.getPageHierarchy({ for: 'header' })
   *
   * // Get flat list of all pages
   * const allPages = website.getPageHierarchy({ nested: false, includeHidden: true })
   *
   * // Custom filtering
   * const topLevel = website.getPageHierarchy({
   *   filter: (page) => !page.route.startsWith('/admin')
   * })
   */
  getPageHierarchy(options = {}) {
    const {
      nested = true,
      for: navType,
      includeHidden = false,
      under,
      filter: customFilter,
      sort: customSort
    } = options

    // Filter pages based on navigation type and visibility
    const isPageVisible = (page) => {
      // Always exclude dynamic route template pages (e.g., /blog/:slug)
      // These are templates for generating pages, not actual navigable pages
      if (isDynamicRoute(page.route)) return false

      // ⭐ And the pages made from one — a record's own page (/blog/my-post). The SPA keeps
      // those out of `this.pages` (`_dynamicPageCache`), but a static build expands them into
      // ordinary pages, and they joined every menu there: a blog's menu listed each article.
      if (page.dynamicContext) return false

      // Exclude index pages (route ends in /index) from navigation — they are
      // represented by their parent folder entry which links to them via navigableRoute
      if (page.isIndex && page.route.endsWith('/index')) return false

      // Check visibility based on navigation type
      if (!includeHidden) {
        // `hidden` = unpublished (a fortiori not in nav). In a published build it
        // is already pruned; this also keeps dev drafts out of the menus.
        if (page.hidden) return false
        // hideIn lists the areas this page is suppressed from; '*' suppresses it
        // from every area (reachable-but-out-of-all-menus). navType is the
        // requested area ('header'/'footer'/any foundation-declared area).
        if (page.hideIn?.includes('*')) return false
        if (navType && page.hideIn?.includes(navType)) return false
      }

      // Skip content-less containers that have no visible or navigable children.
      // Folders with an isIndex child are navigable (they link to the index page)
      // even though the index child itself is filtered out of the nav tree above.
      // Containers with other visible children stay as group nodes.
      if (!page.hasContent()) {
        const hasNavigableIndex = page.children?.some((c) => c.isIndex)
        if (!hasNavigableIndex && !page.children?.some(isPageVisible)) return false
      }

      // Apply custom filter if provided
      if (customFilter && !customFilter(page)) return false

      return true
    }

    let filteredPages = (under ? this.getPage(under)?.children ?? [] : this.pages).filter(isPageVisible)

    // When nested, only include root-level pages at top level
    // (children will be nested inside their parents)
    if (nested && !under) {
      // Exclude child pages from root list. Also exclude orphans whose parent
      // was removed (e.g., hidden) — they have parentRoute but no resolved parent.
      filteredPages = filteredPages.filter(page => !page.parent && !page.parentRoute)
    }

    // Apply custom sort or default to order
    if (customSort) {
      filteredPages.sort(customSort)
    }
    // Already sorted by order in constructor, so no need to re-sort

    // Build page info objects
    const buildPageInfo = (page) => {
      const navRoute = page.getNavRoute()
      return {
        id: page.id,
        route: navRoute, // Use canonical nav route (e.g., '/' for index pages)
        navigableRoute: page.getNavigableRoute(), // First route with content (for links)
        translatedRoute: this.translateRoute(navRoute), // Locale-specific display route
        title: page.getTitle(),
        label: page.getLabel(),
        description: page.description,
        hasContent: page.hasContent(),
        children: nested && page.hasChildren()
          ? page.children.filter(isPageVisible).map(buildPageInfo)
          : []
      }
    }

    return filteredPages.map(buildPageInfo)
  }

  /**
   * Get the page tree for the branch a route sits in.
   *
   * A sidebar shows one branch of a site, not the whole thing: under /docs it
   * lists the documentation, and under a different top-level section it would
   * list that instead. Every documentation shell built on this framework has
   * hand-written the same narrowing, so it lives here — it is a question about
   * the page graph, with no React and no DOM in it.
   *
   * Answers the branch's children when it has any, the branch itself when it
   * is a leaf, and the whole hierarchy when the route matches no branch (the
   * site root, most often). The pages come back in the order the build settled
   * on; `pages:` lists are resolved at build time, so there is nothing to sort.
   *
   * @param {Object} [options]
   * @param {string} options.route - The active route, e.g. '/docs/reference/cli'
   * @param {string} [options.for] - Layout area being filled ('left', 'header', …).
   *   Checked against each page's `hideIn`, so a page can sit out of this rail
   *   while staying in the menu. Name the area the tree is actually for.
   * @param {boolean} [options.includeHidden=false] - Include unpublished pages
   * @returns {Array<Object>} Page info objects, nested
   *
   * @example
   * // In a sidebar component rendered into the `left` layout area
   * const pages = website.getBranchHierarchy({ route: location.pathname, for: 'left' })
   */
  getBranchHierarchy({ route = '', for: navType, includeHidden = false } = {}) {
    const normalize = (value) => (value || '').replace(/^\/+/, '').replace(/\/+$/, '')

    const all = this.getPageHierarchy({ for: navType, includeHidden })
    const branchName = normalize(route).split('/')[0]
    if (!branchName) return all

    const branch = all.find((page) => normalize(page.route) === branchName)
    if (!branch) return all

    return branch.children?.length ? branch.children : [branch]
  }

  /**
   * Get pages for header navigation
   * Convenience method equivalent to getPageHierarchy({ for: 'header' })
   * @returns {Array<Object>}
   */
  getHeaderPages() {
    return this.getPageHierarchy({ for: 'header' })
  }

  /**
   * Get pages for footer navigation
   * Convenience method equivalent to getPageHierarchy({ for: 'footer' })
   * @returns {Array<Object>}
   */
  getFooterPages() {
    return this.getPageHierarchy({ for: 'footer' })
  }

  /**
   * Get flat list of all pages (for sitemaps, search, etc.)
   * @param {boolean} includeHidden - Include hidden pages
   * @returns {Array<Object>}
   */
  getAllPages(includeHidden = false) {
    return this.getPageHierarchy({ nested: false, includeHidden })
  }

  /**
   * Get the 404 (not found) page if defined
   * @returns {Page|null} The 404 page or null
   */
  getNotFoundPage() {
    return this.notFoundPage
  }

  // ─────────────────────────────────────────────────────────────────
  // Active Route API (for navigation components)
  // ─────────────────────────────────────────────────────────────────

  /**
   * Get the current active route, normalized (no leading/trailing slashes).
   * Works in both SSR (from activePage) and client (from activePage).
   *
   * @returns {string} Normalized route (e.g., 'docs/getting-started')
   *
   * @example
   * website.getActiveRoute() // 'docs/getting-started'
   */
  getActiveRoute() {
    return this.activePage.getNormalizedRoute()
  }

  /**
   * Get the first segment of the active route.
   * Useful for root-level navigation highlighting.
   *
   * @returns {string} First segment (e.g., 'docs' for 'docs/getting-started')
   *
   * @example
   * // Active route: 'docs/getting-started/installation'
   * website.getActiveRootSegment() // 'docs'
   */
  getActiveRootSegment() {
    return this.getActiveRoute().split('/')[0]
  }

  /**
   * Normalize a route by removing leading/trailing slashes.
   * This is the single source of truth for route normalization.
   *
   * @param {string} route - Route to normalize
   * @returns {string} Normalized route (e.g., 'docs/getting-started')
   *
   * @example
   * website.normalizeRoute('/docs/guide/') // 'docs/guide'
   * website.normalizeRoute('about')        // 'about'
   * website.normalizeRoute('/')            // ''
   */
  normalizeRoute(route) {
    let normalized = (route || '').replace(/^\/+/, '').replace(/\/+$/, '')
    // Strip locale prefix so '/es/about' normalizes to 'about'
    if (this.activeLocale && this.activeLocale !== this.defaultLocale) {
      const prefix = this.activeLocale
      if (normalized === prefix) {
        normalized = ''
      } else if (normalized.startsWith(`${prefix}/`)) {
        normalized = normalized.slice(prefix.length + 1)
      }
    }
    // Reverse-translate display route to canonical (e.g., 'acerca-de' → 'about')
    const withSlash = '/' + normalized
    const reversed = this.reverseTranslateRoute(withSlash)
    normalized = reversed.replace(/^\//, '')
    return normalized
  }

  /**
   * Check if a target route matches the current route exactly.
   *
   * @param {string} targetRoute - Route to check (will be normalized)
   * @param {string} currentRoute - Current route (will be normalized)
   * @returns {boolean} True if routes match exactly
   *
   * @example
   * website.isRouteActive('/about', '/about') // true
   * website.isRouteActive('/about', '/about/team') // false
   */
  isRouteActive(targetRoute, currentRoute) {
    return this.normalizeRoute(targetRoute) === this.normalizeRoute(currentRoute)
  }

  /**
   * Check if a target route matches the current route or is an ancestor of it.
   * Used for navigation highlighting where parent items should be highlighted
   * when a child page is active.
   *
   * @param {string} targetRoute - Route to check (will be normalized)
   * @param {string} currentRoute - Current route (will be normalized)
   * @returns {boolean} True if target matches current or is an ancestor
   *
   * @example
   * website.isRouteActiveOrAncestor('/docs', '/docs')           // true (exact)
   * website.isRouteActiveOrAncestor('/docs', '/docs/guide')     // true (ancestor)
   * website.isRouteActiveOrAncestor('/about', '/docs/guide')    // false
   * website.isRouteActiveOrAncestor('/', '/docs')               // false (root is not ancestor of all)
   */
  isRouteActiveOrAncestor(targetRoute, currentRoute) {
    const target = this.normalizeRoute(targetRoute)
    const current = this.normalizeRoute(currentRoute)

    // Exact match
    if (target === current) return true

    // Empty target (root) is not considered ancestor of everything
    if (target === '') return false

    // Check if current starts with target followed by /
    return current.startsWith(target + '/')
  }
}
