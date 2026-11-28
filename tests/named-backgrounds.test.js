/**
 * A named background (`background: glow`): defined once by the site's theme or the foundation and
 * picked by name, drawn as any background is, its `surface` applied where the section names no
 * theme [2026-11-28]. The site's theme wins over the foundation's definition of the same name.
 */
import { describe, it, expect, afterEach } from 'vitest'
import Block from '../src/block.js'

const website = (backgrounds) => ({ themeData: { backgrounds } })

afterEach(() => {
  delete globalThis.uniweb
})

describe('Block.namedBackground', () => {
  it('the site\'s theme defines it: its value, and the surface it needs', () => {
    const named = Block.namedBackground('night', website({ night: { image: '/n.jpg', overlay: 0.5, surface: 'dark' } }))
    expect(named).toEqual({ value: { image: '/n.jpg', overlay: 0.5 }, surface: 'dark' })
  })

  it('the foundation defines it, and the site\'s theme wins over it', () => {
    globalThis.uniweb = { foundationConfig: { backgrounds: { dots: { color: 'card' }, night: { color: 'neutral-950' } } } }
    expect(Block.namedBackground('dots', website({}))).toEqual({ value: { color: 'card' }, surface: undefined })
    expect(Block.namedBackground('night', website({ night: '/n.jpg' }))).toEqual({ value: '/n.jpg', surface: undefined })
  })

  it('a name nothing defines is not one, and a value that is no name never is', () => {
    expect(Block.namedBackground('glow', website({}))).toBeNull()
    expect(Block.namedBackground('/images/a.jpg', website({ a: '/x.jpg' }))).toBeNull()
    expect(Block.namedBackground({ color: 'red' }, website({}))).toBeNull()
    expect(Block.namedBackground('constructor', website({}))).toBeNull()
  })
})

describe('a section naming one', () => {
  const block = (params, backgrounds) =>
    new Block({ type: 'Hero', params, content: {} }, 'b0', { website: website(backgrounds), parseOptions: () => ({}) })

  it('draws its value, in the theme\'s words, and reads in its surface', () => {
    const b = block({ background: 'night' }, { night: { gradient: { start: 'primary-900', end: 'neutral-950' }, surface: 'dark' } })
    expect(b.background).toMatchObject({ mode: 'gradient', gradient: { start: 'var(--primary-900)', end: 'var(--neutral-950)' } })
    expect(b.themeName).toBe('dark')
  })

  it('the section\'s own theme wins over the surface the background names', () => {
    const b = block({ background: 'night', theme: 'light' }, { night: { color: 'neutral-950', surface: 'dark' } })
    expect(b.themeName).toBe('light')
  })

  it('a word no background names is a color in the theme\'s words, as before', () => {
    const b = block({ background: 'muted' }, {})
    expect(b.background).toEqual({ mode: 'color', color: 'var(--muted)' })
  })
})

describe('a foundation\'s own CSS art', () => {
  it('a class its stylesheet draws, alone or over a layer', () => {
    globalThis.uniweb = { foundationConfig: { backgrounds: { dots: { className: 'bg-dots' }, glow: { color: 'card', className: 'bg-glow' } } } }
    expect(Block.namedBackground('dots', website({}))).toEqual({ value: { className: 'bg-dots', mode: 'art' }, surface: undefined })
    expect(Block.normalizeBackground(Block.namedBackground('glow', website({})).value)).toMatchObject({ mode: 'color', color: 'var(--card)', className: 'bg-glow' })
  })

  it('a site\'s theme names no class: content and theme hold no CSS', () => {
    expect(Block.namedBackground('dots', website({ dots: { className: 'bg-dots' } }))).toEqual({ value: null, surface: undefined })
  })

  it('a class that is no class name is left out', () => {
    globalThis.uniweb = { foundationConfig: { backgrounds: { x: { className: 'a"><script>' } } } }
    expect(Block.namedBackground('x', website({}))).toEqual({ value: null, surface: undefined })
  })
})
