/**
 * resolveRoute — what a URL names: a page, a redirect, a page served from elsewhere, or nothing.
 *
 * One function for every lane (`src/resolve-route.js`): the SPA through `Website#getPage` and
 * `Website#resolveRoute`, the static build through `Page#getNavigableRoute`, a host before it
 * fetches, and a backend that runs no JS through the vectors generated from it.
 */

import { describe, it, expect } from 'vitest'
import Website from '../src/website.js'
import { resolveRoute, routeIndex, localeOfPath, localeUrl, landingRoute, authoredRedirectTarget, carryQuery, redirectLocation } from '../src/resolve-route.js'
import { pageUrl } from '../src/site-address.js'

const page = (route, extra = {}) => ({ route, title: route, sections: [{ type: 'Text' }], ...extra })
const empty = (route, extra = {}) => ({ route, title: route, sections: [], hasContent: false, ...extra })

const PAGES = [
  page('/', { isIndex: true }),
  page('/about'),
  empty('/docs'),
  empty('/docs/drafts'),
  page('/docs/intro'),
  empty('/articles'),
  page('/articles/index', { isIndex: true }),
  page('/articles/first'),
  page('/blog'),
  page('/blog/:slug', { isDynamic: true, paramName: 'slug' }),
  page('/blog/featured'),
  page('/wiki/:path*', { isDynamic: true, paramName: 'slug' }),
  page('/old', { redirect: '/about' }),
  empty('/moved', { redirect: 'https://example.com/elsewhere' }),
  empty('/shop', { rewrite: 'https://shop.example.com' }),
  page('/404', { title: 'Missing' }),
]

const content = (config = {}, pages = PAGES) => ({
  pages,
  config: { name: 'T', defaultLanguage: 'en', languages: ['en', 'fr'], ...config },
})

const FR = {
  activeLocale: 'fr',
  i18n: { routeTranslations: { fr: { '/about': '/a-propos', '/blog': '/blogue', '/docs': '/documents', '/docs/intro': '/documents/introduction' } } },
}

describe('a page', () => {
  it('by its route, a trailing slash and percent-encoding included', () => {
    expect(resolveRoute(content(), '/about')).toMatchObject({ kind: 'page', status: 200, route: '/about', template: null })
    expect(resolveRoute(content(), '/about/')).toMatchObject({ kind: 'page', route: '/about' })
    expect(resolveRoute(content(), '/%61bout')).toMatchObject({ kind: 'page', route: '/about' })
  })

  it('a folder with an isIndex child is that child, by its own URL too', () => {
    expect(resolveRoute(content(), '/articles')).toMatchObject({ kind: 'page', route: '/articles/index' })
  })

  it('a parametric page, with its params, and a static page wins over it', () => {
    expect(resolveRoute(content(), '/blog/hello')).toMatchObject({
      kind: 'page', route: '/blog/hello', template: '/blog/:slug', params: { slug: 'hello' },
    })
    expect(resolveRoute(content(), '/blog/featured')).toMatchObject({ kind: 'page', route: '/blog/featured', template: null })
    expect(resolveRoute(content(), '/wiki/a/b/c')).toMatchObject({ kind: 'page', template: '/wiki/:path*', params: { path: 'a/b/c' } })
  })

  it('a `:` inside a segment is text: the page answers to its own route, and to nothing else', () => {
    const c = content({}, [page('/', { isIndex: true }), page('/Note:-a-thing'), page('/404', { title: 'Missing' })])
    expect(resolveRoute(c, '/Note:-a-thing')).toMatchObject({ kind: 'page', route: '/Note:-a-thing', template: null })
    expect(resolveRoute(c, '/Note%3A-a-thing')).toMatchObject({ kind: 'page', route: '/Note:-a-thing' })
    expect(resolveRoute(c, '/Noteabc')).toMatchObject({ kind: 'notFound', status: 404 })
    const w = new Website({ content: c })
    expect(w.getPageHierarchy({ nested: false }).map((p) => p.route)).toContain('/Note:-a-thing')
  })

  it('in a locale: its prefix comes off, and a translated route reaches the canonical page', () => {
    expect(resolveRoute(content(FR), '/fr/a-propos')).toMatchObject({ kind: 'page', route: '/about' })
    expect(resolveRoute(content(FR), '/fr/blogue/bonjour')).toMatchObject({ kind: 'page', template: '/blog/:slug', params: { slug: 'bonjour' } })
    expect(resolveRoute(content(FR), '/fr')).toMatchObject({ kind: 'page', route: '/' })
  })
})

describe('a page asked for at another route than its locale shows it at', () => {
  // Ruled 2026-10-01 [Diego]: one URL per page per language — a `301`, as for the unprefixed
  // locale's own prefix. ⛔ Until then `/fr/about` was the French page on a payload of canonical
  // routes and not found on one whose pages carry the French routes.
  const own = content(FR, [
    page('/'), page('/a-propos'), page('/blogue'), page('/blogue/:slug', { isDynamic: true, paramName: 'slug' }),
    empty('/documents'), page('/documents/introduction'), page('/articles'), page('/404'),
  ])

  it('the canonical route under a translated locale: 301 to the locale\'s own, on both kinds of payload', () => {
    for (const site of [content(FR), own]) {
      expect(resolveRoute(site, '/fr/about')).toMatchObject({ kind: 'redirect', status: 301, reason: 'locale', location: '/fr/a-propos' })
      expect(resolveRoute(site, '/fr/blog')).toMatchObject({ status: 301, location: '/fr/blogue' })
      expect(resolveRoute(site, '/fr/blog/hello')).toMatchObject({ status: 301, location: '/fr/blogue/hello' })
      expect(resolveRoute(site, '/fr/documents/intro')).toMatchObject({ status: 301, location: '/fr/documents/introduction' })
    }
  })

  it('it still names the page, so a Website still finds it', () => {
    expect(resolveRoute(content(FR), '/fr/about')).toMatchObject({ route: '/about', page: expect.objectContaining({ route: '/about' }) })
    expect(resolveRoute(own, '/fr/about').page).toMatchObject({ route: '/a-propos' })
  })

  it('a redirect or a container goes to its own destination, in one hop', () => {
    expect(resolveRoute(content(FR), '/fr/docs')).toMatchObject({ status: 302, reason: 'container', location: '/fr/documents/introduction' })
    expect(resolveRoute(own, '/fr/docs')).toMatchObject({ status: 302, reason: 'container', location: '/fr/documents/introduction' })
  })

  it('on a host whose own locale is translated, its unprefixed canonical route too', () => {
    expect(resolveRoute(content({ ...FR, domainLocale: 'fr' }), '/about')).toMatchObject({ status: 301, location: '/a-propos' })
  })

  // Ruled 2026-10-01 [Diego, in backend's session]: "fold them into a single 301 straight to
  // /a-propos". ⛔ Until then `/fr/about` took two: to `/about` by the prefix, then to `/a-propos`.
  it('the host\'s own prefix and a translated route are ONE 301, straight to the locale\'s URL', () => {
    const frHost = content({ ...FR, domainLocale: 'fr' })
    expect(resolveRoute(frHost, '/fr/about')).toEqual({ kind: 'redirect', status: 301, location: '/a-propos', reason: 'locale' })
    expect(resolveRoute(frHost, '/fr/blog/hello')).toMatchObject({ status: 301, location: '/blogue/hello' })
  })

  it('the fold stops at 301s — a container\'s 302 is its own hop; a path naming no page goes as written', () => {
    const frHost = content({ ...FR, domainLocale: 'fr' })
    expect(resolveRoute(frHost, '/fr/docs')).toMatchObject({ status: 301, location: '/documents' })
    expect(resolveRoute(frHost, '/documents')).toMatchObject({ status: 302, reason: 'container' })
    expect(resolveRoute(frHost, '/fr/nothing')).toMatchObject({ status: 301, location: '/nothing' })
  })

  it('CONTROL — the locale\'s own route, an untranslated page, the default locale: the page', () => {
    for (const site of [content(FR), own]) {
      expect(resolveRoute(site, '/fr/a-propos')).toMatchObject({ kind: 'page', status: 200 })
      expect(resolveRoute(site, '/fr/a-propos/')).toMatchObject({ kind: 'page', status: 200 })
      expect(resolveRoute(site, '/fr/blogue/hello')).toMatchObject({ kind: 'page', status: 200 })
      expect(resolveRoute(site, '/fr/articles')).toMatchObject({ kind: 'page', status: 200 })
    }
    expect(resolveRoute(content(), '/about')).toMatchObject({ kind: 'page', status: 200 })
    expect(resolveRoute(content(), '/blog/hello')).toMatchObject({ kind: 'page', status: 200 })
  })
})

describe('not found', () => {
  it('names the site\'s not-found page: its notFound content, else the page at /404', () => {
    expect(resolveRoute(content(), '/nothing-here')).toEqual({ kind: 'notFound', status: 404, page: expect.objectContaining({ route: '/404' }) })
    const own = { route: '/404', title: 'Own' }
    expect(resolveRoute({ ...content(), notFound: own }, '/nothing-here').page).toBe(own)
    expect(resolveRoute(content({}, PAGES.filter((p) => p.route !== '/404')), '/x').page).toBeNull()
  })

  it('/404 itself is not a routable page', () => {
    expect(resolveRoute(content(), '/404').kind).toBe('notFound')
  })
})

describe('the locale served unprefixed, asked for with its prefix', () => {
  it('is a 301 to the path without it — ruled 2026-09-30', () => {
    expect(resolveRoute(content(), '/en/about')).toEqual({ kind: 'redirect', status: 301, location: '/about', reason: 'locale' })
    expect(resolveRoute(content(), '/en')).toMatchObject({ status: 301, location: '/' })
    expect(resolveRoute(content(), '/en/')).toMatchObject({ status: 301, location: '/' })
  })

  it('the host\'s own locale is the unprefixed one where it has one', () => {
    const onFrDomain = content({ domainLocale: 'fr' })
    expect(resolveRoute(onFrDomain, '/fr/about')).toMatchObject({ status: 301, location: '/about' })
    expect(resolveRoute(onFrDomain, '/about')).toMatchObject({ kind: 'page' })
  })

  it('CONTROL — another locale\'s prefix is that locale, never redirected', () => {
    expect(resolveRoute(content(FR), '/fr/a-propos').kind).toBe('page')
    expect(resolveRoute(content(), '/english-guide').kind).toBe('notFound')
  })

  // ⛔ Until 2026-12-01 the rest went as written: `/en//evil.com` answered `301 //evil.com`, which a
  // browser follows to another host, on every site a server sent this redirect for.
  it('never leaves the site — the rest keeps one leading slash', () => {
    const ORIGIN = 'https://example.com'
    for (const path of ['/en//evil.com', '/en///evil.com', '/en/\\evil.com', '/en//\\evil.com', '/en/\t/evil.com']) {
      const r = resolveRoute(content(), path)
      expect(r, path).toEqual({ kind: 'redirect', status: 301, location: '/evil.com', reason: 'locale' })
      expect(new URL(redirectLocation(r.location, { search: '?q=1' }, ORIGIN), ORIGIN).href).toBe(`${ORIGIN}/evil.com?q=1`)
    }
    // An escaped slash is a character of the path to a browser, and stays one.
    expect(new URL(resolveRoute(content(), '/en/%2F%2Fevil.com').location, ORIGIN).origin).toBe(ORIGIN)
  })

  it('a doubled slash still reaches the page the rest names', () => {
    expect(resolveRoute(content(), '/en//about')).toEqual({ kind: 'redirect', status: 301, location: '/about', reason: 'locale' })
  })
})

describe('a redirect', () => {
  it('an authored redirect: 302, as written', () => {
    expect(resolveRoute(content(), '/old')).toMatchObject({ kind: 'redirect', status: 302, reason: 'authored', location: '/about', route: '/old' })
    expect(resolveRoute(content(), '/moved')).toMatchObject({ reason: 'authored', location: 'https://example.com/elsewhere' })
  })

  describe('an authored redirect goes to a page of the site in the visitor\'s language', () => {
    // ⛔ Until 2026-09-30 every authored redirect went as written: a French visitor was sent to the
    // English page, and a relative target was left to the browser to resolve against its own URL.
    const pages = [
      page('/'), page('/about'), page('/docs'), page('/docs/a'), page('/solutions/academic'),
      empty('/solutions', { redirect: 'academic' }),
      page('/old', { redirect: '/docs/a' }),
      page('/frag', { redirect: '/docs/a#part' }),
      page('/file', { redirect: '/files/report.pdf' }),
      page('/pinned', { redirect: '/en/about' }),
    ]
    const site = (locale) => content({ activeLocale: locale, i18n: { routeTranslations: { fr: { '/docs': '/documents' } } } }, pages)
    const at = (locale, path) => resolveRoute(site(locale), path).location

    it('a page of the site: its URL in this locale, a query or fragment kept', () => {
      expect(at('en', '/old')).toBe('/docs/a')
      expect(at('fr', '/fr/old')).toBe('/fr/documents/a')
      expect(at('fr', '/fr/frag')).toBe('/fr/documents/a#part')
    })

    it('a relative target resolves against the page that carries it', () => {
      expect(at('en', '/solutions')).toBe('/solutions/academic')
      expect(at('fr', '/fr/solutions')).toBe('/fr/solutions/academic')
    })

    it('anything else as written: a file, a URL elsewhere, a path naming its locale', () => {
      expect(at('fr', '/fr/file')).toBe('/files/report.pdf')
      expect(at('fr', '/fr/pinned')).toBe('/en/about')
      expect(resolveRoute(content(FR), '/fr/moved')).toMatchObject({ reason: 'authored', location: 'https://example.com/elsewhere' })
    })

    describe('on a payload whose pages carry this locale\'s own routes, with the translations beside them', () => {
      // A host may serve a locale that way. The author wrote every target against the canonical
      // routes, so a target is found through the translations and a relative one resolves against
      // the page's canonical route.
      // ⛔ Until 2026-10-01 a canonical target matched no page of such a payload and went as
      // written: a French visitor was sent to the English page.
      const own = content({ activeLocale: 'fr', i18n: { routeTranslations: { fr: { '/docs': '/documents', '/docs/intro': '/documents/introduction', '/blog': '/blogue' } } } }, [
        page('/'), page('/documents'), page('/documents/introduction'), page('/blogue'),
        page('/blogue/:slug', { isDynamic: true, paramName: 'slug' }),
        page('/old', { redirect: '/docs/intro' }),
        page('/latest', { redirect: '/blog/hello' }),
        page('/documents/start', { redirect: '../intro' }),
        page('/documents/sheet', { redirect: 'files/sheet.pdf' }),
        page('/file', { redirect: '/files/report.pdf' }),
      ])
      const at = (path) => resolveRoute(own, path).location

      it('a page of the site: its URL in this locale', () => {
        expect(at('/fr/old')).toBe('/fr/documents/introduction')
        expect(at('/fr/latest')).toBe('/fr/blogue/hello')
      })

      it('a relative target: against the page\'s canonical route, as on a payload of canonical routes', () => {
        expect(at('/fr/documents/start')).toBe('/fr/documents/introduction')
        expect(at('/fr/documents/sheet')).toBe('/docs/sheet/files/sheet.pdf')
      })

      it('CONTROL — anything else as written', () => {
        expect(at('/fr/file')).toBe('/files/report.pdf')
      })
    })
  })

  it('a page with no content: 302 to its first descendant with content, past an empty one', () => {
    expect(resolveRoute(content(), '/docs')).toMatchObject({ kind: 'redirect', status: 302, reason: 'container', location: '/docs/intro' })
  })

  it('in a locale, the destination is that locale\'s URL — prefix and translated slug', () => {
    expect(resolveRoute(content(FR), '/fr/documents')).toMatchObject({ reason: 'container', location: '/fr/documents/introduction' })
  })

  it('on a host whose own locale is not the site default, the unprefixed destination has its slugs', () => {
    // ⛔ Until 2026-09-30 a French host sent a French reader to the canonical `/docs/intro`.
    const frHost = content({ ...FR, domainLocale: 'fr' })
    expect(resolveRoute(frHost, '/docs')).toMatchObject({ reason: 'container', location: '/documents/introduction' })
    expect(localeUrl(routeIndex(frHost), 'fr', '/docs/intro')).toBe('/documents/introduction')
  })

  it('no redirect from a folder with an index child, nor from one with nothing below it', () => {
    const lone = content({}, [page('/'), empty('/drafts'), empty('/drafts/empty')])
    expect(resolveRoute(lone, '/drafts')).toMatchObject({ kind: 'page', route: '/drafts' })
  })

  it('an authored redirect, and a rewrite, come before a container\'s', () => {
    expect(resolveRoute(content(), '/moved').reason).toBe('authored')
    expect(resolveRoute(content(), '/shop')).toMatchObject({ kind: 'rewrite', target: 'https://shop.example.com', route: '/shop' })
  })
})

describe('authoredRedirectTarget — a relative redirect resolved as a URL, the page a folder', () => {
  // ⛔ Until 2026-09-30 a relative target was joined to the page's route with no `.` or `..`
  // resolved, so `../pricing` stayed in the path.
  it.each([
    ['/solutions', 'academic', '/solutions/academic'],
    ['/solutions', './academic', '/solutions/academic'],
    ['/team/lead', '../../about', '/about'],
    ['/docs/start', './../intro/', '/docs/intro/'],
    ['/a', '../../../x', '/x'],
    ['/a/b', '/c/../d', '/d'],
    ['/', 'x', '/x'],
  ])('%s + %s → %s', (route, target, expected) => {
    expect(authoredRedirectTarget(route, target)).toBe(expected)
  })

  it('keeps what a URL keeps: a trailing slash, an empty segment, a query and a fragment', () => {
    expect(authoredRedirectTarget('/solutions', 'academic/')).toBe('/solutions/academic/')
    expect(authoredRedirectTarget('/odd', 'a//b')).toBe('/odd/a//b')
    expect(authoredRedirectTarget('/p', 'x/../y?q=a/../b#h')).toBe('/p/y?q=a/../b#h')
  })

  it('leaves a URL with a scheme, or a protocol-relative one, as written', () => {
    expect(authoredRedirectTarget('/p', 'https://e.org/a/../b')).toBe('https://e.org/a/../b')
    expect(authoredRedirectTarget('/p', '//cdn.example/y')).toBe('//cdn.example/y')
  })
})

describe('carryQuery — what the visitor asked with rides along a redirect', () => {
  // ⛔ Until 2026-10-11 the runtime navigated to a redirect's location alone, so a root that
  // redirects dropped the token of a link a site's backend mails to it (`/?verify=…`).
  const ORIGIN = 'https://example.com'

  it("completes the redirect a root gives — a mailed link's token reaches the page it lands on", () => {
    const r = resolveRoute(content({}, [page('/', { isIndex: true, redirect: '/about' }), page('/about')]), '/')
    expect(r).toMatchObject({ kind: 'redirect', location: '/about' })
    expect(carryQuery(r.location, { search: '?verify=abc' }, ORIGIN)).toBe('/about?verify=abc')
  })

  it('carries the query and the fragment onto a location that names neither', () => {
    expect(carryQuery('/welcome', { search: '?reset=t', hash: '#form' }, ORIGIN)).toBe('/welcome?reset=t#form')
    expect(carryQuery('/fr/', { search: '?offer=t' }, ORIGIN)).toBe('/fr/?offer=t')
    expect(carryQuery('/a', { search: 'x=1', hash: 'h' }, ORIGIN)).toBe('/a?x=1#h')
  })

  it("keeps the location's own query, and its own fragment", () => {
    expect(carryQuery('/pricing?plan=pro', { search: '?verify=abc' }, ORIGIN)).toBe('/pricing?plan=pro')
    expect(carryQuery('/a#top', { search: '?q=1', hash: '#h' }, ORIGIN)).toBe('/a?q=1#top')
    expect(carryQuery('/a?', { search: '?q=1' }, ORIGIN)).toBe('/a?')
  })

  it('changes nothing when the visitor asked with nothing', () => {
    expect(carryQuery('/welcome', { search: '', hash: '' }, ORIGIN)).toBe('/welcome')
    expect(carryQuery('/welcome', { search: '?', hash: '#' }, ORIGIN)).toBe('/welcome')
    expect(carryQuery('/welcome', undefined, ORIGIN)).toBe('/welcome')
  })

  it('carries onto this origin written in full', () => {
    expect(carryQuery('https://example.com/welcome', { search: '?verify=abc' }, ORIGIN)).toBe('https://example.com/welcome?verify=abc')
  })

  it('⛔ never onto another origin — a token minted for this site stays on it', () => {
    expect(carryQuery('https://elsewhere.org/', { search: '?reset=secret' }, ORIGIN)).toBe('https://elsewhere.org/')
    expect(carryQuery('//elsewhere.org/x', { search: '?reset=secret' }, ORIGIN)).toBe('//elsewhere.org/x')
    expect(carryQuery('https://fr.example.com/', { search: '?offer=t' }, ORIGIN)).toBe('https://fr.example.com/')
    expect(carryQuery('http://example.com/welcome', { search: '?verify=abc' }, ORIGIN)).toBe('http://example.com/welcome')
    // With no origin to compare with, a location with a scheme is taken to be elsewhere.
    expect(carryQuery('https://example.com/welcome', { search: '?verify=abc' })).toBe('https://example.com/welcome')
  })
})

describe('redirectLocation — the `Location` a server sends', () => {
  // ⭐ A `Location` header holds a URI reference (RFC 9110 § 10.2.2). ⛔ Until 2026-12-01 a host sent
  // `carryQuery`'s, and a route's UTF-8 went out raw in the header, where the page's canonical link
  // wrote it encoded.
  const ORIGIN = 'https://example.com'

  it("writes the location as a URL, as the page's canonical link writes the same route", () => {
    const route = "/fr/À-propos-d'Uniweb"
    expect(redirectLocation(route, {}, ORIGIN)).toBe("/fr/%C3%80-propos-d'Uniweb")
    expect(redirectLocation(route, { search: '?q=1' }, ORIGIN)).toBe("/fr/%C3%80-propos-d'Uniweb?q=1")
    expect(redirectLocation(route, {}, ORIGIN)).toBe(new URL(pageUrl('https://example.com/', route)).pathname)
    expect(redirectLocation('/Délégation-de-compte', undefined, ORIGIN)).toBe('/D%C3%A9l%C3%A9gation-de-compte')
  })

  it('carries the query by carryQuery, which returns the location as given', () => {
    expect(carryQuery("/fr/À-propos-d'Uniweb", { search: '?q=1' }, ORIGIN)).toBe("/fr/À-propos-d'Uniweb?q=1")
    expect(redirectLocation('/pricing?plan=pro', { search: '?verify=abc' }, ORIGIN)).toBe('/pricing?plan=pro')
    expect(redirectLocation('https://example.com/welcome', { search: '?verify=abc' }, ORIGIN)).toBe('https://example.com/welcome?verify=abc')
  })

  it('keeps an escape already there, and what a URL keeps', () => {
    expect(redirectLocation('/c%C5%93ur', { search: '?q=1' }, ORIGIN)).toBe('/c%C5%93ur?q=1')
    expect(redirectLocation('/odd/a//b/', {}, ORIGIN)).toBe('/odd/a//b/')
    expect(redirectLocation('/a?', {}, ORIGIN)).toBe('/a?')
  })

  it('writes a location elsewhere as a URL too, and carries nothing onto it', () => {
    expect(redirectLocation('https://elsewhere.org/café', { search: '?reset=secret' }, ORIGIN)).toBe('https://elsewhere.org/caf%C3%A9')
    expect(redirectLocation('//elsewhere.org/café', { search: '?reset=secret' }, ORIGIN)).toBe('//elsewhere.org/caf%C3%A9')
  })

  it('writes where a browser goes: a path it reads as another host is written as that host', () => {
    expect(redirectLocation('/\\elsewhere.org/x', {}, ORIGIN)).toBe('//elsewhere.org/x')
    expect(new URL('/\\elsewhere.org/x', ORIGIN).href).toBe('https://elsewhere.org/x')
  })

  it('leaves what the URL parser does not take as written', () => {
    expect(redirectLocation('https://', { search: '?q=1' }, ORIGIN)).toBe('https://')
    expect(redirectLocation('', { search: '?q=1' }, ORIGIN)).toBe('')
    expect(redirectLocation(null, { search: '?q=1' }, ORIGIN)).toBe(null)
  })

  it("is not in core's index, so no page carries it", async () => {
    const core = await import('../src/index.js')
    expect(core.carryQuery).toBeTypeOf('function')
    expect(core.redirectLocation).toBeUndefined()
  })
})

describe('the parts', () => {
  it('landingRoute: null when nothing below has content', () => {
    const index = routeIndex(content({}, [page('/'), empty('/a'), empty('/a/b')]))
    expect(landingRoute(index, index.byRoute.get('/a'))).toBeNull()
  })

  it('localeOfPath: the prefix names a served locale; none is the unprefixed one', () => {
    const config = { defaultLanguage: 'en', languages: ['en', 'fr'] }
    expect(localeOfPath('/fr/a-propos', config)).toEqual({ locale: 'fr', prefixed: true, path: '/a-propos' })
    expect(localeOfPath('/fr', config)).toEqual({ locale: 'fr', prefixed: true, path: '/' })
    expect(localeOfPath('/en/about', config)).toEqual({ locale: 'en', prefixed: true, path: '/about' })
    expect(localeOfPath('/about', config)).toEqual({ locale: 'en', prefixed: false, path: '/about' })
    expect(localeOfPath('/de/x', config)).toEqual({ locale: 'en', prefixed: false, path: '/de/x' })
    expect(localeOfPath('/about', { ...config, domainLocale: 'fr' }).locale).toBe('fr')
  })

  it('localeUrl: unprefixed, prefixed and translated, or a locale\'s own domain', () => {
    const index = routeIndex(content(FR))
    expect(localeUrl(index, 'fr', '/blog', { activeLocale: 'en' })).toBe('/fr/blogue')
    expect(localeUrl(index, 'en', '/fr/blogue')).toBe('/blog')
    expect(localeUrl(index, 'fr', '/', { activeLocale: 'en' })).toBe('/fr/')
    const domains = routeIndex(content({ ...FR, activeLocale: 'en', domainLocales: { 'exemple.fr': 'fr' } }))
    expect(localeUrl(domains, 'fr', '/blog')).toBe('https://exemple.fr/blogue')
  })

  it('a route under translated pages takes its nearest translated ancestor\'s URL, both ways', () => {
    // The build writes an entry only for a page that declares a `slug:`; a page below one is
    // translated by the longest entry that is a prefix of its route. ⛔ Until 2026-10-01 the FIRST
    // entry in page order won, so `/docs/intro/step` became `/documents/intro/step`, and its real
    // French URL named no page.
    const nested = content({ activeLocale: 'fr', i18n: { routeTranslations: { fr: { '/docs': '/documents', '/docs/intro': '/documents/introduction' } } } },
      [page('/'), page('/docs'), page('/docs/intro'), page('/docs/intro/step'), page('/404')])
    const index = routeIndex(nested)
    expect(localeUrl(index, 'fr', '/docs/intro/step', { activeLocale: 'en' })).toBe('/fr/documents/introduction/step')
    expect(resolveRoute(nested, '/fr/documents/introduction/step')).toMatchObject({ kind: 'page', route: '/docs/intro/step' })
    expect(localeUrl(index, 'en', '/fr/documents/introduction/step')).toBe('/docs/intro/step')
  })

  it('takes the content or its index, alike', () => {
    const c = content(FR)
    expect(resolveRoute(routeIndex(c), '/fr/a-propos')).toEqual(resolveRoute(c, '/fr/a-propos'))
  })
})

describe('on a Website', () => {
  const site = (config = {}) => new Website({ content: content(config) })

  it('resolveRoute gives this Website\'s Pages, and its not-found page', () => {
    const w = site()
    const about = w.resolveRoute('/about')
    expect(about.page).toBe(w.pages.find((p) => p.route === '/about'))
    expect(w.resolveRoute('/nothing').page).toBe(w.getNotFoundPage())
    expect(w.resolveRoute('/docs')).toMatchObject({ kind: 'redirect', location: '/docs/intro', page: w.pages.find((p) => p.route === '/docs') })
  })

  it('getPage still returns a page that redirects, and nothing for a locale redirect', () => {
    const w = site()
    expect(w.getPage('/docs').route).toBe('/docs')
    expect(w.getPage('/en/about')).toBeUndefined()
    expect(w.getPage('/blog/hello').route).toBe('/blog/hello')
  })

  it('a locale set after construction is the one resolved in', () => {
    const w = site({ i18n: FR.i18n })
    w.setActiveLocale('fr')
    expect(w.getPage('/fr/a-propos').route).toBe('/about')
  })
})

describe('a page that says `subroutes: true` owns the path below it', () => {
  const PAGES_WITH_SUBROUTES = [
    page('/', { isIndex: true }),
    page('/about'),
    page('/board', { subroutes: true }),
    page('/board/settings'),
    page('/staff', { subroutes: true }),
    page('/staff/admin', { subroutes: true }),
    page('/projects/:id', { isDynamic: true, paramName: 'id', subroutes: true }),
    page('/projects/:id/report', { isDynamic: true, paramName: 'id' }),
    page('/wiki/:path*', { isDynamic: true, paramName: 'path', subroutes: true }),
    page('/people', { subroutes: true }),
    page('/people/:id', { isDynamic: true, paramName: 'id' }),
    page('/404', { title: 'Missing' }),
  ]
  const site = (config = {}) => content(config, PAGES_WITH_SUBROUTES)

  it('at its own address, its subroute is `/`', () => {
    expect(resolveRoute(site(), '/board')).toMatchObject({ kind: 'page', status: 200, route: '/board', subroute: '/' })
    expect(resolveRoute(site(), '/board/')).toMatchObject({ kind: 'page', route: '/board', subroute: '/' })
    expect(resolveRoute(site(), '/about').subroute).toBeUndefined()
  })

  it('below it, the page answers the path, and its subroute is the rest — decoded, without a trailing slash', () => {
    const below = resolveRoute(site(), '/board/members/42')
    expect(below).toMatchObject({ kind: 'page', status: 200, route: '/board/members/42', template: null, params: {}, subroute: '/members/42' })
    expect(below.page.route).toBe('/board')
    expect(resolveRoute(site(), '/board/members/42/')).toMatchObject({ route: '/board/members/42', subroute: '/members/42' })
    expect(resolveRoute(site(), '/board/members/Jos%C3%A9')).toMatchObject({ route: '/board/members/José', subroute: '/members/José' })
  })

  it('a page below it still answers its own address, static or parametric', () => {
    expect(resolveRoute(site(), '/board/settings')).toMatchObject({ kind: 'page', route: '/board/settings' })
    expect(resolveRoute(site(), '/board/settings').subroute).toBeUndefined()
    expect(resolveRoute(site(), '/people/42')).toMatchObject({ kind: 'page', route: '/people/42', template: '/people/:id' })
    expect(resolveRoute(site(), '/people')).toMatchObject({ kind: 'page', route: '/people', subroute: '/' })
  })

  it('⭐ an address below a page below it is that page’s to own: the deepest page an address reaches decides', () => {
    // `/board/settings` and the record page `/people/42` own no path below them, so nothing does.
    expect(resolveRoute(site(), '/board/settings/x')).toMatchObject({ kind: 'notFound', status: 404 })
    expect(resolveRoute(site(), '/people/42/edit')).toMatchObject({ kind: 'notFound', status: 404 })
    expect(resolveRoute(site(), '/projects/7/report/x')).toMatchObject({ kind: 'notFound' })
    // …and a parametric page one level below takes every address there, so the page above it has
    // its own address alone: `/people/members` is a record's page, and what is below it that page's.
    expect(resolveRoute(site(), '/people/members/42')).toMatchObject({ kind: 'notFound' })
  })

  it('inside another, the nearest one answers', () => {
    expect(resolveRoute(site(), '/staff/admin/users')).toMatchObject({ route: '/staff/admin/users', subroute: '/users' })
    expect(resolveRoute(site(), '/staff/admin/users').page.route).toBe('/staff/admin')
    expect(resolveRoute(site(), '/staff/admin')).toMatchObject({ route: '/staff/admin', subroute: '/' })
    expect(resolveRoute(site(), '/staff/users').page.route).toBe('/staff')
  })

  it('a segment boundary: `/boardroom` is not below `/board`', () => {
    expect(resolveRoute(site(), '/boardroom')).toMatchObject({ kind: 'notFound', status: 404 })
    expect(resolveRoute(site(), '/nothing/here')).toMatchObject({ kind: 'notFound' })
  })

  it('a parametric page above it answers none of its addresses, and the rest of its own', () => {
    const pages = [page('/', { isIndex: true }), page('/board', { subroutes: true }), page('/:path*', { isDynamic: true, paramName: 'path' })]
    expect(resolveRoute(content({}, pages), '/board/members')).toMatchObject({ route: '/board/members', subroute: '/members' })
    expect(resolveRoute(content({}, pages), '/elsewhere/deep')).toMatchObject({ template: '/:path*', params: { path: 'elsewhere/deep' } })
  })

  it('at the root, it owns every address no page answers', () => {
    const pages = [page('/', { isIndex: true, subroutes: true }), page('/about'), page('/files/:path*', { isDynamic: true, paramName: 'path' })]
    expect(resolveRoute(content({}, pages), '/')).toMatchObject({ kind: 'page', route: '/', subroute: '/' })
    expect(resolveRoute(content({}, pages), '/members/42')).toMatchObject({ route: '/members/42', subroute: '/members/42' })
    expect(resolveRoute(content({}, pages), '/members/42').page.route).toBe('/')
    expect(resolveRoute(content({}, pages), '/about')).toMatchObject({ route: '/about' })
    expect(resolveRoute(content({}, pages), '/files/a/b')).toMatchObject({ template: '/files/:path*' })
  })

  it('a parametric page owns the path below it too: its record’s page, in a state', () => {
    expect(resolveRoute(site(), '/projects/7')).toMatchObject({ kind: 'page', route: '/projects/7', template: '/projects/:id', params: { id: '7' }, subroute: '/' })
    expect(resolveRoute(site(), '/projects/7/files/a')).toMatchObject({
      kind: 'page', route: '/projects/7/files/a', template: '/projects/:id', params: { id: '7' }, subroute: '/files/a',
    })
    // A page below it keeps its own address.
    expect(resolveRoute(site(), '/projects/7/report')).toMatchObject({ template: '/projects/:id/report', params: { id: '7' } })
    expect(resolveRoute(site(), '/projects/7/report').subroute).toBeUndefined()
  })

  it('a catch-all owns nothing below it: its parameter takes the rest already', () => {
    expect(resolveRoute(site(), '/wiki/a/b')).toMatchObject({ template: '/wiki/:path*', params: { path: 'a/b' } })
    expect(resolveRoute(site(), '/wiki/a/b').subroute).toBeUndefined()
  })

  it('⭐ a parametric page owns a prefix only where it is the page there', () => {
    const pages = [
      page('/', { isIndex: true }),
      page('/:section', { isDynamic: true, paramName: 'section', subroutes: true }),
      page('/board'),
      page('/item', { hasContent: false }),
      page('/item/:id', { isDynamic: true, paramName: 'id' }),
    ]
    // `/board` is a page of its own, which owns no path below it.
    expect(resolveRoute(content({}, pages), '/board/x')).toMatchObject({ kind: 'notFound' })
    // `/item` is a page of its own too, and its parametric page answers below it.
    expect(resolveRoute(content({}, pages), '/item/7')).toMatchObject({ kind: 'page', template: '/item/:id', params: { id: '7' } })
    expect(resolveRoute(content({}, pages), '/item/7').subroute).toBeUndefined()
    // Where it is the page, it owns the path below.
    expect(resolveRoute(content({}, pages), '/other/x/y')).toMatchObject({ template: '/:section', params: { section: 'other' }, subroute: '/x/y' })
  })

  it('at one depth, a static page that owns the path wins over a parametric one', () => {
    const pages = [page('/', { isIndex: true }), page('/:section', { isDynamic: true, paramName: 'section', subroutes: true }), page('/board', { subroutes: true })]
    expect(resolveRoute(content({}, pages), '/board/x')).toMatchObject({ route: '/board/x', template: null, subroute: '/x' })
    expect(resolveRoute(content({}, pages), '/other/x')).toMatchObject({ template: '/:section', params: { section: 'other' }, subroute: '/x' })
  })

  it("an authored redirect resolves against the page's own route, from an address below it too", () => {
    const pages = [
      page('/', { isIndex: true }),
      page('/old', { subroutes: true, redirect: 'next' }),
      page('/item/:id', { isDynamic: true, paramName: 'id', subroutes: true, redirect: 'next' }),
    ]
    expect(resolveRoute(content({}, pages), '/old')).toMatchObject({ kind: 'redirect', status: 302, location: '/old/next', reason: 'authored' })
    expect(resolveRoute(content({}, pages), '/old/a/b')).toMatchObject({ kind: 'redirect', status: 302, location: '/old/next' })
    expect(resolveRoute(content({}, pages), '/item/7/a/b')).toMatchObject({ kind: 'redirect', location: '/item/7/next' })
  })

  it('in a locale: the page by its translated route, the rest as asked — and one URL per page per language', () => {
    const fr = site({ activeLocale: 'fr', i18n: { routeTranslations: { fr: { '/board': '/conseil' } } } })
    expect(resolveRoute(fr, '/fr/conseil/members/42')).toMatchObject({ kind: 'page', route: '/board/members/42', subroute: '/members/42' })
    expect(resolveRoute(fr, '/fr/conseil')).toMatchObject({ kind: 'page', route: '/board', subroute: '/' })
    expect(resolveRoute(fr, '/fr/board/members/42')).toMatchObject({ kind: 'redirect', status: 301, location: '/fr/conseil/members/42', reason: 'locale' })
    // A payload whose pages carry the locale's own routes.
    const own = content({ activeLocale: 'fr' }, [page('/', { isIndex: true }), page('/conseil', { subroutes: true })])
    expect(resolveRoute(own, '/fr/conseil/members/42')).toMatchObject({ route: '/conseil/members/42', subroute: '/members/42' })
  })

  it("⭐ an authored redirect goes in the visitor's language only where the lookup answers it there", () => {
    // ⛔ Until 2026-12-22 the target as French shows it was looked up in the default locale, where
    // `/x-b` names no page, so the home page's claim took `/x-b/x`, and a French visitor was sent to
    // `/fr/x-b/x`, which no page answers.
    const pages = [
      page('/', { isIndex: true, subroutes: true }),
      page('/b'),
      page('/a', { redirect: '/b/x' }),
      page('/c', { redirect: '/b' }),
      page('/d', { redirect: '/elsewhere/x' }),
    ]
    const i18n = { routeTranslations: { fr: { '/b': '/x-b' } } }
    const fr = content({ activeLocale: 'fr', i18n }, pages)
    // `/b` answers `/fr/x-b` and owns nothing below it, so no page answers `/b/x`: as written.
    expect(resolveRoute(fr, '/fr/x-b/x')).toMatchObject({ kind: 'notFound' })
    expect(resolveRoute(fr, '/fr/a')).toMatchObject({ kind: 'redirect', status: 302, location: '/b/x', reason: 'authored' })
    // A page, and a path the home page owns: their French addresses.
    expect(resolveRoute(fr, '/fr/c')).toMatchObject({ kind: 'redirect', location: '/fr/x-b' })
    expect(resolveRoute(fr, '/fr/d')).toMatchObject({ kind: 'redirect', location: '/fr/elsewhere/x' })
    // CONTROL — with no page that owns the path below it, the same target goes as written too.
    const plain = content({ activeLocale: 'fr', i18n }, pages.map((p) => (p.route === '/' ? page('/', { isIndex: true }) : p)))
    expect(resolveRoute(plain, '/fr/a')).toMatchObject({ kind: 'redirect', location: '/b/x' })
    expect(resolveRoute(plain, '/fr/c')).toMatchObject({ kind: 'redirect', location: '/fr/x-b' })
  })

  it('the unprefixed locale asked for with its prefix is still the one 301, the rest kept', () => {
    expect(resolveRoute(site(), '/en/board/members/42')).toMatchObject({ kind: 'redirect', status: 301, location: '/board/members/42' })
  })

  it('a Website finds the page for an address below it, as its own Page', () => {
    const website = new Website({ content: site() })
    const found = website.getPage('/board/members/42')
    expect(found?.route).toBe('/board')
    expect(found?.subroutes).toBe(true)
    expect(website.resolveRoute('/board/members/42')).toMatchObject({ kind: 'page', route: '/board/members/42', subroute: '/members/42', page: found })
    expect(website.getPage('/about')?.subroutes).toBe(false)
  })

  it("a folder's index page published at the folder's route is the page there, its claim the address's", () => {
    // Two entries at one address, as a backend publishes a folder and its index page.
    const pages = (folder, index) => [
      page('/', { isIndex: true }),
      { route: '/board', parent: null, isIndex: false, hasContent: false, ...folder },
      { route: '/board', parent: '/board', isIndex: true, hasContent: true, ...index },
      page('/404'),
    ]
    const claims = content({}, pages({}, { subroutes: true }))
    expect(resolveRoute(claims, '/board')).toMatchObject({ kind: 'page', route: '/board', subroute: '/', page: { isIndex: true } })
    expect(resolveRoute(claims, '/board/members/42')).toMatchObject({ kind: 'page', route: '/board/members/42', subroute: '/members/42', page: { isIndex: true } })
    // The folder has no content to draw a state with: what it says of its subroutes counts for nothing.
    const folderSays = content({}, pages({ subroutes: true }, {}))
    expect(resolveRoute(folderSays, '/board')).toMatchObject({ kind: 'page', route: '/board', page: { isIndex: true } })
    expect(resolveRoute(folderSays, '/board')).not.toHaveProperty('subroute')
    expect(resolveRoute(folderSays, '/board/members/42')).toMatchObject({ kind: 'notFound' })
  })

  it('a claim through an index page of its own route is answered at the address the page is shown at', () => {
    const shape = content({}, [page('/', { isIndex: true }), empty('/board'), page('/board/home', { isIndex: true, subroutes: true }), page('/404')])
    expect(resolveRoute(shape, '/board/members/42')).toMatchObject({ kind: 'page', route: '/board/members/42', subroute: '/members/42', page: { route: '/board/home' } })
    expect(resolveRoute(shape, '/board/home/x')).toMatchObject({ kind: 'page', route: '/board/x', subroute: '/x' })
  })

  it("a folder's index page published at the folder's route is that folder's, not the page above it", () => {
    // As a backend publishes them: a folder and its index page share the folder's route, and the
    // index page's `parent` is that route. Inside another page, the index page is still its
    // folder's: the page above answers its own address.
    const folder = (route, extra = {}) => ({ route, parent: parentOf(route), isIndex: false, hasContent: false, sections: [], ...extra })
    const indexOf = (route, extra = {}) => ({ route, parent: route, isIndex: true, hasContent: true, sections: [{ type: 'Text' }], ...extra })
    const parentOf = (route) => route.slice(0, route.lastIndexOf('/')) || null
    const i = content({}, [page('/', { isIndex: true }), page('/docs'), folder('/docs/guide'), indexOf('/docs/guide'), page('/404')])
    expect(resolveRoute(i, '/docs')).toMatchObject({ kind: 'page', route: '/docs', page: { route: '/docs', title: '/docs' } })
    expect(resolveRoute(i, '/docs/guide')).toMatchObject({ kind: 'page', route: '/docs/guide', page: { isIndex: true } })
    const j = content({}, [page('/', { isIndex: true }), folder('/docs'), indexOf('/docs', { title: 'docs index' }), folder('/docs/guide'), indexOf('/docs/guide', { title: 'guide index' }), page('/404')])
    expect(resolveRoute(j, '/docs')).toMatchObject({ kind: 'page', route: '/docs', page: { title: 'docs index' } })
    expect(resolveRoute(j, '/docs/guide')).toMatchObject({ kind: 'page', route: '/docs/guide', page: { title: 'guide index' } })
    // The same shape at a parametric route: the index page is the page at each of its addresses.
    const l = content({}, [page('/', { isIndex: true }), folder('/team'), indexOf('/team'), folder('/team/:id'), indexOf('/team/:id', { subroutes: true }), page('/404')])
    expect(resolveRoute(l, '/team/7')).toMatchObject({ kind: 'page', route: '/team/7', template: '/team/:id', params: { id: '7' }, subroute: '/', page: { isIndex: true } })
    expect(resolveRoute(l, '/team/7/edit')).toMatchObject({ kind: 'page', route: '/team/7/edit', template: '/team/:id', subroute: '/edit', page: { isIndex: true } })
  })

  it('a page with no content lands on a page, never on a pattern', () => {
    // A parametric page addresses a record: it is no place to land without one.
    const k = content({}, [page('/', { isIndex: true }), empty('/blog'), page('/blog/:id', { isDynamic: true }), page('/404')])
    expect(resolveRoute(k, '/blog')).toMatchObject({ kind: 'page', status: 200, route: '/blog' })
    const later = content({}, [page('/', { isIndex: true }), empty('/blog'), page('/blog/:id', { isDynamic: true }), page('/blog/archive'), page('/404')])
    expect(resolveRoute(later, '/blog')).toMatchObject({ kind: 'redirect', status: 302, location: '/blog/archive' })
    // A parametric page with no content lands on its content, at its own address: `/blog/7/edit`.
    const below = content({}, [page('/', { isIndex: true }), page('/blog'), empty('/blog/:id', { isDynamic: true }), page('/blog/:id/edit'), page('/404')])
    expect(resolveRoute(below, '/blog/7')).toMatchObject({ kind: 'redirect', status: 302, location: '/blog/7/edit' })
    // …and on nothing where its only content is another pattern below it.
    const deeper = content({}, [page('/', { isIndex: true }), page('/blog'), empty('/blog/:id', { isDynamic: true }), page('/blog/:id/:tab'), page('/404')])
    expect(resolveRoute(deeper, '/blog/7')).toMatchObject({ kind: 'page', status: 200, route: '/blog/7' })
  })

  it("a Website puts a folder's index page of the folder's route under its folder, not beside it", () => {
    const pages = [
      page('/', { isIndex: true }),
      page('/docs'),
      { route: '/docs/guide', parent: '/docs', isIndex: false, hasContent: false, sections: [], title: 'Guide' },
      { route: '/docs/guide', parent: '/docs/guide', isIndex: true, sections: [{ type: 'Text' }], title: 'Guide home' },
      page('/404'),
    ]
    const website = new Website({ content: { pages, config: {} } })
    const docs = website.pages.find((p) => p.route === '/docs')
    expect(docs.children.map((p) => p.title)).toEqual(['Guide'])
    expect(docs.children[0].children.map((p) => p.title)).toEqual(['Guide home'])
    expect(website.getPage('/docs')?.title).toBe('/docs')
    expect(website.getPage('/docs/guide')?.title).toBe('Guide home')
  })

  it("a Website makes a parametric page from its own route, whatever the address below it", () => {
    const website = new Website({ content: site() })
    const found = website.getPage('/projects/7/files/a')
    expect(found?.route).toBe('/projects/7')
    expect(found?.subroutes).toBe(true)
    expect(found?.dynamicContext).toMatchObject({ templateRoute: '/projects/:id', paramValue: '7' })
  })
})
