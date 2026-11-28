/**
 * The `@id`s of a page's structured data — one rule, for the runtime that writes the site's and the
 * page's nodes into the prerendered head (`@uniweb/runtime`'s `structured-data.js`) and for kit's
 * `<StructuredData>`, whose section nodes point at them (`mainEntityOfPage`, `publisher`). Two
 * copies of these suffixes would let a section's node point at a node no page has.
 *
 * Each is on the site's address: the home page's in the site's default language, and the page's
 * own (`Website#getPageUrl`). Null where the address is unknown, as a canonical is.
 *
 * @param {Object} website - a Website
 * @param {Object} [page] - a Page
 * @returns {{ site: string|null, publisher: string|null, page: string|null }}
 */
export function structuredDataIds(website, page) {
  const home = website?.getPageUrl?.('/', website.siteDefaultLocale ?? website.defaultLocale) ?? null
  const url = page ? website?.getPageUrl?.(page) ?? null : null
  return {
    site: home ? `${home}#website` : null,
    publisher: home ? `${home}#publisher` : null,
    page: url ? `${url}#webpage` : null,
  }
}
