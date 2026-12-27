/**
 * Canonical SEO / social-card shape.
 *
 * Shared by Website (site-level defaults) and Page (per-page), so the same
 * concept has the same shape at every level. Site `seo` cascades as the
 * default; a page overrides any field it sets (see Page.getHeadMeta).
 *
 * Field names are camelCase to match the framework's authored convention
 * (`defaultLanguage`, etc.). `changefreq`/`priority` are sitemap hints — only
 * meaningful per-page, but carried uniformly so the shape never drifts.
 * `twitterHandle` names the site's account (`twitter:site`, e.g. `@acme`).
 * `narrowImage` says the image is one a wide frame would cut. Nobody writes it: it comes with the picture
 * of the record a page is about (`applyRecordHead`, `./route-match.js`), so its name is no word an author
 * would try in a `seo:` block, which a host may hand on as it was written.
 * `publisher` says who the site is for, for its structured data (`@uniweb/runtime`'s
 * `structured-data.js`): a schema.org `type` (`Organization` when left out), a `name`, a `logo`,
 * the `profiles` its `sameAs` lists, and the organizations it belongs to (`memberOf`), by which a
 * network finds its members — a site's own, read at the site level (2026-11-28).
 *
 * @param {Object} [raw] - raw `seo:` block from site.yml / page.yml
 * @returns {{ noindex: boolean, image: string|null, narrowImage: boolean, ogTitle: string|null,
 *   ogDescription: string|null, canonical: string|null, changefreq: string|null,
 *   priority: (string|number)|null, twitterHandle: string|null }}
 */
export function normalizeSeo(raw) {
  const seo = raw || {}
  return {
    noindex: seo.noindex || false,
    image: seo.image || null,
    narrowImage: seo.narrowImage === true,
    ogTitle: seo.ogTitle || null,
    ogDescription: seo.ogDescription || null,
    canonical: seo.canonical || null,
    changefreq: seo.changefreq || null,
    priority: seo.priority || null,
    twitterHandle: seo.twitterHandle || null,
    publisher: normalizePublisher(seo.publisher),
  }
}

/** A schema.org type's name: `Organization`, `LocalBusiness`, `Dentist`, `Person`. */
const SCHEMA_TYPE = /^[A-Z][A-Za-z]{1,63}$/

/**
 * Who the site is for, as `seo.publisher` states it, or null when it states nothing usable: its
 * type, name and logo as strings, its profiles as web addresses, and the organizations it belongs
 * to (`memberOf`: a network, an association), each its web address, a name, or both. What is not
 * one is left out.
 *
 * @param {unknown} raw
 * @returns {{ type: string|null, name: string|null, logo: string|null, profiles: string[],
 *   memberOf: Array<{ name: string|null, url: string|null }> }|null}
 */
function normalizePublisher(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null)
  const address = (value) => (/^https?:\/\//.test(text(value) || '') ? text(value) : null)
  const type = text(raw.type)
  const memberOf = (Array.isArray(raw.memberOf) ? raw.memberOf : [raw.memberOf])
    .map((one) => (one && typeof one === 'object' ? { name: text(one.name), url: address(one.url) } : { name: address(one) ? null : text(one), url: address(one) }))
    .filter((one) => one.name || one.url)
  return {
    type: type && SCHEMA_TYPE.test(type) ? type : null,
    name: text(raw.name),
    logo: text(raw.logo),
    profiles: (Array.isArray(raw.profiles) ? raw.profiles : []).map(address).filter(Boolean),
    memberOf,
  }
}
