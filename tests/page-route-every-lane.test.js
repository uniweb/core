/**
 * ⭐ A PAGE'S ROUTE IS ITS OWN, in every language and on every lane: the one its folder gives it.
 *
 * It is what a component compares with the route being read (`normalizeRoute`, which kit's
 * `useActiveRoute` answers with) and with the links an author wrote. A static build's payload holds
 * it in every language. A host may publish a language's pages at the addresses that language shows
 * instead (`/domaines` for `/practice`), naming each pair in `config.i18n.routeTranslations`.
 *
 * ⛔ Until 2026-12-23 `page.route` was then the address shown: on a hosted site, and nowhere else, a
 * menu marked no page as the one being read, a docs page had no previous or next, and a `page:` link
 * naming a page by its route led nowhere.
 *
 * So one site is written both ways here, and everything a component can ask has one answer.
 */
import { vi } from 'vitest'
import Website from '../src/website.js'
import { resolveRoute } from '../src/resolve-route.js'

const SHOWN = {
  '/practice': '/domaines',
  '/practice/real-estate': '/domaines/immobilier',
  '/guides': '/réponses',
  '/guides/:slug': '/réponses/:slug',
  '/contact': '/nous-joindre',
}

// Each page at its own route. `/practice/business` has no slug of its own, so it follows its parent.
const PAGES = [
  { route: '/', isIndex: true, title: 'Accueil', hasContent: true },
  { route: '/practice', title: 'Domaines', hasContent: true },
  { route: '/practice/real-estate', parent: '/practice', title: 'Immobilier', hasContent: true },
  { route: '/practice/business', parent: '/practice', title: 'Affaires', hasContent: true },
  { route: '/guides', title: 'Réponses', hasContent: true, fetch: { query: 'guides', as: 'guides' } },
  { route: '/guides/:slug', parent: '/guides', title: 'Réponse', isDynamic: true, hasContent: true, sections: [] },
  { route: '/archives', title: 'Archives', hasContent: true },
  { route: '/contact', id: 'contact-page', title: 'Nous joindre', hasContent: true },
  { route: '/404', title: 'Page introuvable', hasContent: true },
]

/** The address French shows a route at, written by hand: the rule under test isn't its own check. */
const shownAt = (route) => (route === '/practice/business' ? '/domaines/business' : (SHOWN[route] ?? route))

const asPublished = (pages) =>
  pages.map((page) => ({ ...page, route: shownAt(page.route), ...(page.parent ? { parent: shownAt(page.parent) } : {}) }))

function site(pages, config = {}) {
  return new Website({
    content: {
      pages: structuredClone(pages),
      theme: {},
      config: {
        name: 'Hartwell',
        url: 'https://example.com',
        defaultLanguage: 'en',
        activeLocale: 'fr',
        languages: ['en', 'fr'],
        i18n: { routeTranslations: { fr: SHOWN } },
        ...config,
      },
    },
  })
}

const built = (config) => site(PAGES, config)
const hosted = (config) => site(asPublished(PAGES), config)
const trim = (route) => route.replace(/^\/+|\/+$/g, '')

const ADDRESSES = [
  '/fr',
  '/fr/domaines',
  '/fr/domaines/',
  '/fr/domaines/immobilier',
  '/fr/domaines/business',
  '/fr/practice',
  '/fr/r%C3%A9ponses',
  '/fr/r%C3%A9ponses/closing-day',
  '/fr/guides/closing-day',
  '/fr/archives',
  '/fr/nous-joindre',
  '/fr/nowhere',
]

it('CONTROL — the two payloads differ: a host names the pages by the addresses French shows', () => {
  expect(asPublished(PAGES).map((page) => page.route)).toEqual([
    '/', '/domaines', '/domaines/immobilier', '/domaines/business', '/réponses', '/réponses/:slug', '/archives', '/nous-joindre', '/404',
  ])
})

describe('a page of a hosted site, in a language with addresses of its own', () => {
  it('⭐ has its own route, as in a static build', () => {
    expect(hosted().pages.map((page) => page.route)).toEqual(PAGES.slice(0, -1).map((page) => page.route))
    expect(hosted().pages.map((page) => page.route)).toEqual(built().pages.map((page) => page.route))
  })

  it('⭐ is the page being read, compared by hand as a component may', () => {
    for (const website of [built(), hosted()]) {
      for (const page of website.pages) {
        const address = `/fr${shownAt(page.route)}`
        expect(website.normalizeRoute(address)).toBe(trim(page.route))
        expect(website.isRouteActive(page.route, website.normalizeRoute(address))).toBe(true)
      }
    }
  })

  it('has the parent and the children it has in a static build', () => {
    const family = (website) => website.pages.map((page) => [page.route, page.parent?.route ?? null, page.children.map((child) => child.route)])
    expect(family(hosted())).toEqual(family(built()))
  })

  it('is at the address French shows, wherever its address is written', () => {
    const urls = (website) =>
      website.pages.map((page) => [
        website.translateRoute(page.route),
        website.getLocaleUrl('en', page.route),
        website.getLocaleUrl('fr', page.route),
        website.getPageUrl(page),
        website.getPageAlternates(page),
      ])
    expect(urls(hosted())).toEqual(urls(built()))
    expect(hosted().getPageUrl(hosted().getPage('/fr/domaines'))).toBe('https://example.com/fr/domaines')
    expect(hosted().getLocaleUrl('en', '/practice')).toBe('/practice')
  })
})

describe('what a component asks of a hosted site', () => {
  it('⭐ the menu, a branch of it and the flat list name each page by its own route', () => {
    for (const ask of [
      (website) => website.getPageHierarchy(),
      (website) => website.getPageHierarchy({ nested: false }),
      (website) => website.getPageHierarchy({ under: '/practice' }),
      (website) => website.getBranchHierarchy({ route: website.normalizeRoute('/fr/domaines/immobilier') }),
    ]) {
      expect(ask(hosted())).toEqual(ask(built()))
    }
    expect(hosted().getPageHierarchy()[0]).toMatchObject({ route: '/', translatedRoute: '/' })
    expect(hosted().getPageHierarchy().find((page) => page.route === '/practice')).toMatchObject({
      translatedRoute: '/domaines',
      children: [{ route: '/practice/real-estate' }, { route: '/practice/business' }],
    })
    // The branch being read, never the whole site.
    expect(hosted().getBranchHierarchy({ route: 'practice/real-estate' }).map((page) => page.route)).toEqual([
      '/practice/real-estate',
      '/practice/business',
    ])
  })

  it('⭐ a `page:` link names a page by its route, or by its id', () => {
    for (const ref of ['page:practice', 'page:practice/business', 'page:guides', 'page:contact', 'page:contact-page', 'page:/']) {
      expect(hosted().makeHref(ref)).toBe(built().makeHref(ref))
    }
    expect(hosted().makeHref('page:practice')).toBe('/practice')
    expect(hosted().resolveDetailPageTemplate('page:guides/:slug')).toBe('/réponses/:slug')
  })

  it('every address reaches the page it reaches in a static build', () => {
    const answer = (website) =>
      ADDRESSES.map((address) => {
        const { kind, page, route, params, location, status } = website.resolveRoute(address)
        return { address, kind, page: page?.route ?? null, route, params, location, status }
      })
    expect(answer(hosted())).toEqual(answer(built()))
    expect(hosted().getPage('/fr/domaines').title).toBe('Domaines')
  })

  it('⭐ and the page the host resolves on what it published, for every address', () => {
    // A slug below a record's, and a pattern whose folder has no pair of its own: a host's payload
    // may hold either, and a page a host serves is never one the app calls not found.
    const shown = { ...SHOWN, '/guides/:slug/sources': '/réponses/:slug/références', '/news/:slug': '/nouvelles/:slug' }
    const pages = asPublished(PAGES).concat(
      { route: '/réponses/:slug/références', parent: '/réponses/:slug', title: 'Références', isDynamic: true, hasContent: true, sections: [] },
      { route: '/nouvelles/:slug', title: 'Nouvelle', isDynamic: true, hasContent: true, sections: [] },
    )
    const config = { i18n: { routeTranslations: { fr: shown } } }
    const website = site(pages, config)
    const content = { pages, config: website.config }
    for (const address of [...ADDRESSES, '/fr/réponses/closing-day/références', '/fr/nouvelles/opening', '/fr/nouvelles']) {
      const onHost = resolveRoute(content, address, { activeLocale: 'fr', defaultLocale: 'en' })
      const inApp = website.resolveRoute(address)
      expect([address, inApp.kind, inApp.page?.title, inApp.location, inApp.params]).toEqual([
        address, onHost.kind, onHost.page?.title ?? 'Page introuvable', onHost.location, onHost.params,
      ])
      if (inApp.kind === 'page') expect(trim(inApp.page.route)).toBe(website.normalizeRoute(address))
    }
    expect(website.getPage('/fr/réponses/closing-day/références').title).toBe('Références')
    expect(website.getPage('/fr/nouvelles/opening').title).toBe('Nouvelle')
  })

  it("a record's own page is below its list, whichever of the two its address names", () => {
    for (const address of ['/fr/r%C3%A9ponses/closing-day', '/fr/guides/closing-day']) {
      const page = hosted().getPage(address)
      expect(page.route).toBe('/guides/closing-day')
      expect(page.dynamicContext).toEqual(built().getPage(address).dynamicContext)
      expect(hosted().isRouteActiveOrAncestor('/guides', hosted().normalizeRoute(address))).toBe(true)
    }
  })

  it('and all of it on a domain that serves French with no prefix', () => {
    const domain = { domainLocale: 'fr' }
    expect(hosted(domain).pages.map((page) => page.route)).toEqual(built(domain).pages.map((page) => page.route))
    expect(hosted(domain).getPageHierarchy()).toEqual(built(domain).getPageHierarchy())
    expect(hosted(domain).getPage('/domaines').route).toBe('/practice')
  })

  it('after a rebuild too', () => {
    const website = built()
    website.rebuild({ content: { pages: asPublished(PAGES), config: { defaultLanguage: 'en', activeLocale: 'fr', languages: ['en', 'fr'], i18n: { routeTranslations: { fr: SHOWN } } } } })
    expect(website.pages.map((page) => page.route)).toEqual(PAGES.slice(0, -1).map((page) => page.route))
  })
})

describe('a payload whose pages are at their own routes is read as it is', () => {
  it('a static build, and a hosted site in its own language', () => {
    for (const config of [{}, { activeLocale: 'en' }, { i18n: undefined }]) {
      expect(built(config).pages.map((page) => page.route)).toEqual(PAGES.slice(0, -1).map((page) => page.route))
    }
  })

  it('and one translation that names no page moves no other', () => {
    // `/old` is gone from the site, and French would show it where another page is.
    const website = built({ i18n: { routeTranslations: { fr: { ...SHOWN, '/old': '/archives' } } } })
    expect(website.pages.map((page) => page.route)).toEqual(PAGES.slice(0, -1).map((page) => page.route))
  })
})

describe("a page whose sections are fetched when it is visited", () => {
  const fetchedFrom = async (pages, addresses, path) => {
    const asked = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ sections: [] }) }))
    vi.stubGlobal('fetch', asked)
    try {
      await site(pages, { pageHashes: { fr: addresses } }).getPage(path).loadContent()
    } finally {
      vi.unstubAllGlobals()
    }
    return asked.mock.calls.map(([url]) => url)
  }

  it("⭐ asks for them at the address the host gives, under the host's name for the page", async () => {
    const addresses = { '/domaines': '/_pages/aaa.json', '/domaines/immobilier': '/_pages/bbb.json' }
    expect(await fetchedFrom(asPublished(PAGES), addresses, '/fr/domaines')).toEqual(['/_pages/aaa.json'])
    expect(await fetchedFrom(asPublished(PAGES), addresses, '/fr/domaines/immobilier')).toEqual(['/_pages/bbb.json'])
  })

  it("or under the page's own route, where a host names it so", async () => {
    expect(await fetchedFrom(PAGES, { '/practice': '/_pages/ccc.json' }, '/fr/domaines')).toEqual(['/_pages/ccc.json'])
  })

  it('and beside a static build, at its own route', async () => {
    expect(await fetchedFrom(PAGES, {}, '/fr/domaines')).toEqual(['/fr/_pages/practice.json'])
  })
})
