/**
 * @uniweb/core
 *
 * Core classes for the Uniweb platform.
 * Pure JavaScript - no React or framework dependencies.
 */

import Uniweb from './uniweb.js'

// Core classes
export { Uniweb }
export { default as Website } from './website.js'
export { default as Page } from './page.js'
export { default as Block } from './block.js'
export { default as Theme, hasDarkScheme } from './theme.js'
export { default as DataStore, deriveCacheKey, recordIdentity } from './datastore.js'
export { default as EntityStore } from './entity-store.js'
export { default as FetcherDispatcher } from './fetcher-dispatcher.js'
export { default as ObservableState } from './observable-state.js'

// Utilities
export { substitutePlaceholders } from './substitute-placeholders.js'
// `resolveRecordsService` / `RECORDS_SERVICE` are NOT re-exported here: `./fetch-config.js`
// reads them and a consumer that needs them imports `@uniweb/core/records-service`.
export { resolveFetchConfigs, routeQuery, pageRouteQuery, routeSelection, sectionFetches, siteReaches, withoutRouteVariables, CURRENT_MODES, currentFor } from './fetch-config.js'
export { buildDetailConfig, ROUTE_HANDLE_KEY } from './detail-url.js'
export { declaredKeys, sameSchema, fillDeclaredKeys, dataRefOf } from './data-keys.js'
// ⭐ What a page needs — the one rule. `fetchLevels` is the part every lane has an answer for
// (which fetches reach a block); the drivers and the per-key program are `@uniweb/core/page-data`.
export { fetchLevels } from './page-data.js'
// `isWildcardLanguages` is likewise internal — `./locale-config.js` reads it
// and nothing else does. Same subpath escape hatch: `@uniweb/core/locale-config`.
export {
  normalizeLanguageList,
  resolveDefaultLocale,
  resolvePublishableLocales,
  validateLanguageConfig,
  // Display helpers, on the index because `@uniweb/kit` renders with them.
  //
  // ⛔ A package that a foundation BUNDLES — kit, api — must reach core through
  // the bare `@uniweb/core`, never a subpath. Rollup's `external` matcher is
  // exact-string, so only the bare specifier is dropped from the bundle; a leaf
  // import compiles a SECOND copy of core into every foundation that uses it,
  // which on a runtime-linked site puts two versions of core on one page.
  // ⇒ Anything such a package needs belongs here, not only behind a subpath.
  LOCALE_DISPLAY_NAMES,
  localeLabel
} from './locale-config.js'
export {
  DATA_DIR,
  DATA_URL_PREFIX,
  queryDataUrl,
  recordDataUrl,
  queryNameFromUrl,
  isDataUrl
} from './data-paths.js'
export { evaluate as evaluateWhere, match as matchWhere, whereOutsideLanguage } from './where.js'
// A query's `scope:` over compiled records, which hold their branch under `BRANCH_KEY` —
// read by the runtime's default fetcher and by `@uniweb/build`, which writes it.
export { applyScope, withinScope, withoutBranch, BRANCH_KEY } from './scope.js'
// The one sort evaluator and the one href encoder — both read by `@uniweb/build`
// (materialization, the `route:` bake) and by `@uniweb/runtime` (the fallback),
// which is what keeps the static and live lanes answering a query identically.
export { parseSort, sortRecords, sortToWire } from './sort.js'
// A config's set, then its `narrow` — the one order of work the runtime's default
// fetcher and `@uniweb/build` both evaluate a fetch with.
export { evaluateQuery, mapQueryPaths } from './query-evaluation.js'
export {
  fillRoutePattern,
  splitPathCapture,
  joinPathCapture,
  recordHandle,
  routeFieldOf,
  recordKeyValues,
  recordTitle,
  routeParamValue,
  routeParamValues,
  matchesRouteParam,
  routeRecordKey,
  routeBinding,
  routeParamName,
  parentRouteOf,
  recordRouteBase,
  findPageForRoute,
} from './route-match.js'
// What a URL names — a page, a redirect, a rewrite, or nothing — for every lane. Also the
// zero-React leaf `@uniweb/core/resolve-route`, which is how a host reaches it.
export {
  resolveRoute,
  routeIndex,
  localeOfPath,
  localeUrl,
  landingRoute,
  carryQuery,
  RESOLUTION_STATUS,
} from './resolve-route.js'
// ⛔ No `isRichSchema` (removed 2026-10-05). It told a form-shaped `data:` value from a field
// map for the runtime's field defaults and the build's runtime schema; both went when the
// runtime stopped filling field defaults. A registered schema says it outright — `kind: 'form'`
// in format 3 (`@uniweb/schemas/foundation`) — and the editor, its last reader, reads that.
// ⛔ `Tracker` is NOT on the package entry. It is a FEATURE, not part of the
// object graph this package exists to define, and putting it here made every
// consumer of core carry 1,576 gzip of it -- press, unipress, `@uniweb/api`
// and every SSR isolate included -- for a class only the browser runtime ever
// wires. Its one importer already reaches it correctly, through the
// `@uniweb/core/tracker` subpath (`runtime/src/wire-foundation.js`).
// Also available as the zero-dependency leaves `@uniweb/core/services` and
// `@uniweb/core/base-path` — which is how `@uniweb/runtime` reaches them,
// since it must not pull the package root into an SSR/Worker bundle.
export { resolveService, resolveServiceUrl, readServiceOptions } from './services.js'
export { applyBasePath } from './base-path.js'
// A site's address and the absolute URLs stated on it — also the leaf `@uniweb/core/site-address`.
export { siteAddress, pageUrl, absoluteUrl } from './site-address.js'
// The @ids a page's structured data links its nodes by — the runtime's and kit's (`./structured-data-ids.js`).
export { structuredDataIds } from './structured-data-ids.js'
// The content parser and its sanitizer, for code a foundation BUNDLES (kit's `Render`, `Icon`,
// `Scene`). A foundation leaves `@uniweb/core` for the runtime to supply, so what it takes from
// here is the runtime's copy, the one Block parses every section with, never a second copy frozen
// at the foundation's build. A foundation imports these by name and a published one never
// changes, so none of them may leave this entry.
export { parseContent } from '@uniweb/semantic-parser'
export { sanitizeSVG, isStyleName } from '@uniweb/semantic-parser/sanitize'

/**
 * The singleton Uniweb instance.
 * Created by the runtime during initialization.
 * Access via globalThis.uniweb or import { getUniweb } from '@uniweb/core'
 */
export function getUniweb() {
  return globalThis.uniweb
}

/**
 * Create and register the Uniweb singleton.
 *
 * @param {Object} content - Site content payload (pages, theme, config, layouts, ...).
 * @param {Object} [foundation] - Loaded primary foundation module.
 * @param {Array<Object>} [extensions] - Loaded extension modules.
 * @param {Object} [options]
 * @param {{ resolve: Function }} [options.defaultFetcher] - Framework default fetcher.
 * @param {{ resolve: Function, cacheKey?: Function }} [options.transport] -
 *   Runtime-level transport override — routes every Layer-1 request through
 *   this transport. Used only by the editor's preview iframe.
 * @returns {Uniweb} The created instance (also assigned to globalThis.uniweb).
 */
export function createUniweb(
  content,
  foundation = null,
  extensions = [],
  { defaultFetcher = null, transport = null, dev = false } = {}
) {
  const instance = new Uniweb({
    content,
    foundation,
    extensions,
    defaultFetcher,
    transport,
    dev
  })
  globalThis.uniweb = instance
  return instance
}
