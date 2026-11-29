/**
 * Uniweb Core Runtime
 *
 * Singleton that holds the Website, routing components, icon resolver, and
 * foundation declaration references. Kit hooks, the icon resolver, and the
 * prepare-props pipeline read from here via `globalThis.uniweb`.
 *
 * The foundation and extensions are passed at construction time — the Website
 * constructs its FetcherDispatcher from them, and the Uniweb singleton caches
 * the same references so the kit can still do `globalThis.uniweb.getComponent(name)`
 * and similar lookups without touching the Website.
 */

import Website from './website.js'

export default class Uniweb {
  /**
   * @param {Object} options
   * @param {Object} options.content - Site content payload (pages, theme, config, layouts, ...).
   * @param {Object|null} [options.foundation] - Loaded primary foundation module.
   * @param {Array<Object>} [options.extensions] - Loaded extension modules.
   * @param {{ resolve: Function }} [options.defaultFetcher] - Framework default fetcher
   *   used by the dispatcher's fallback when no foundation route matches.
   * @param {{ resolve: Function, cacheKey?: Function }} [options.transport] -
   *   Runtime-level transport override. When set, every Layer-1 request is
   *   routed through this transport, bypassing foundation routes and the
   *   framework default. Used only by the editor's preview iframe; normal
   *   sites never pass this option.
   */
  constructor({ content = {}, foundation = null, extensions = [], defaultFetcher = null, transport = null, dev = false } = {}) {
    this.activeWebsite = new Website({ content, foundation, extensions, defaultFetcher, transport, dev, uniweb: this })

    this.foundation = foundation
    this.foundationConfig = {}
    this.meta = foundation?.default?.meta || {}
    this.extensions = []

    if (foundation?.default?.capabilities) {
      this.foundationConfig = { ...foundation.default.capabilities }
    }
    if (foundation?.default?.layoutMeta) {
      this.foundationConfig.layoutMeta = foundation.default.layoutMeta
    }
    if (foundation?.default?.handlers) {
      this.foundationConfig.handlers = foundation.default.handlers
    }
    if (foundation?.default?.viewTransitions !== undefined) {
      this.foundationConfig.viewTransitions = foundation.default.viewTransitions
    }

    for (const ext of extensions) {
      this._wireExtension(ext)
    }

    this.childBlockRenderer = null
    // The runtime's section-background renderer — the same one it draws behind every section —
    // for kit's `SectionBackground`, which a component that paints its own background uses
    // (`background: 'self'`). Filled by each boot path, like `childBlockRenderer`.
    this.backgroundRenderer = null
    this.routingComponents = {}
    // How this host switches locale: `({ locale, route, url }) => void`, or null for a page load
    // of `url` (`Website#switchLocale`). An editor's preview, which hands the runtime each
    // locale's content itself, sets it through `initUniweb({ localeSwitch })`.
    this.localeSwitch = null
    this.language = 'en'

    // Framework-level inset components — every foundation gets these
    // for free. Currently `<Ref>` for cross-references; future
    // additions land here too. The runtime's setup wires the actual
    // component instance after createUniweb returns; the slot is
    // declared here so Object.seal lets us assign to it.
    this.defaultInsets = null

    // Icon resolver: (library, name) => Promise<string|null>
    // Set by the runtime from site config.
    this.iconResolver = null

    // Pre-populated icon cache: Map<"library:name", svgString>. Filled before a render by a static
    // build or a host's data step, and in the browser from the page. Read synchronously by Icon.
    this.iconCache = new Map()

    // Site tracking — one event stream. The runtime installs it in L2
    // (`wire-foundation.js` → `wireTracker`), and only for a site that declares
    // a destination. It cannot be configured here even though `activeWebsite`
    // already exists two lines up, because the address is resolved against
    // `website.basePath` and **that is still `''` at this point** —
    // `setBasePath()` runs later, from the runtime. Resolving here would
    // silently drop the base prefix on every subdirectory deployment.
    //
    // ⛔ **Core does not construct a Tracker, and must not start.** Until
    // 2026-09-01 this line was `new Tracker()` — a working no-op, justified as
    // letting `uniweb.tracking.track(…)` run unguarded in every lane. Two
    // things were wrong with that. It put a *feature* in the object graph,
    // which is not what this class is for; and the guard it bought was never
    // taken up — every reader in the workspace already optional-chains
    // (`block.js`'s `track()`, and the runtime's `usePageView`,
    // `useSectionViews`, `useDocumentEvents`), so the
    // invariant lived only in the comment. Cost of carrying it: 1,576 gzip in
    // core's chunk, which press, unipress, `@uniweb/api` and every SSR isolate
    // paid for a class they never wire.
    //
    // ⇒ **Read it as nullable.** `globalThis.uniweb?.tracking?.track(…)` is
    // the call shape, and it is what every existing caller already writes.
    // Same slot-declared-here-so-seal-permits-assignment pattern as
    // `defaultInsets` above.
    this.tracking = null

    // The site's client for its `backend` service. `@uniweb/api`, which the
    // foundation bundles, makes it the first time one is needed and keeps it
    // here. It lasts the whole visit: this singleton is made once, every page
    // renders on it, so the session and the reads the client holds carry from
    // page to page. A process holding several sites holds a Uniweb, and so a
    // client, for each. Another copy of that package (an extension's) adopts
    // the one kept here. Core implements nothing on it: declared null so the
    // seal permits the assignment, nothing more. Same pattern as
    // `defaultInsets` above.
    this.api = null

    Object.seal(this)
  }

  /**
   * Wire an extension into the singleton. Kit's getComponent falls through
   * from the primary foundation to each extension in declared order; meta
   * lookups do the same.
   *
   * @private
   */
  _wireExtension(foundation) {
    const meta = foundation?.default?.meta || {}
    this.extensions.push({ foundation, meta })
  }

  /**
   * Resolve an icon by library and name.
   * @param {string} library
   * @param {string} name
   * @returns {Promise<string|null>}
   */
  async resolveIcon(library, name) {
    if (!this.iconResolver) {
      console.warn('[Uniweb] No icon resolver configured')
      return null
    }
    return this.iconResolver(library, name)
  }

  /**
   * Synchronous icon lookup for SSR.
   */
  getIconSync(library, name) {
    return this.iconCache.get(`${library}:${name}`) || null
  }

  /**
   * Get per-component runtime metadata — primary first, then extensions in
   * declared order.
   */
  getComponentMeta(componentName) {
    const primary = this.meta[componentName]
    if (primary) return primary
    for (const ext of this.extensions) {
      const meta = ext.meta[componentName]
      if (meta) return meta
    }
    return null
  }

  getComponentDefaults(componentName) {
    return this.getComponentMeta(componentName)?.defaults || {}
  }

  getComponent(name) {
    if (!this.foundation) {
      console.warn('[Runtime] No foundation loaded')
      return undefined
    }
    const primary = this.foundation[name]
    if (primary) return primary
    for (const ext of this.extensions) {
      const component = ext.foundation[name]
      if (component) return component
    }
    // Final fallback: framework-level default insets (e.g. <Ref> for
    // cross-references). Foundations don't need to register these
    // explicitly; the framework provides them.
    if (this.defaultInsets && this.defaultInsets[name]) {
      return this.defaultInsets[name]
    }
    return undefined
  }

  listComponents() {
    const names = new Set()
    if (this.foundation) {
      for (const name of Object.keys(this.foundation)) {
        if (name !== 'default') names.add(name)
      }
    }
    for (const ext of this.extensions) {
      for (const name of Object.keys(ext.foundation)) {
        if (name !== 'default') names.add(name)
      }
    }
    return [...names]
  }
}
