/**
 * A section's background in the theme's words: a color, a gradient's ends and an overlay
 * gradient's ends may each be a palette shade (`primary-100`, `neutral-900/40`) or a semantic
 * token (`section`, `muted`, `primary`…), so they follow the section's surface, the scheme and the
 * palette [2026-11-28]. A CSS value an author wrote stays as written. ⛔ Until then only the string
 * shorthand read a palette name, and no form read a token.
 */

import { describe, it, expect } from 'vitest'
import Block from '../src/block.js'

const bg = (raw) => Block.normalizeBackground(raw)

describe('a background in the theme\'s words', () => {
  it('a token or a palette shade, as the shorthand', () => {
    expect(bg('muted')).toEqual({ mode: 'color', color: 'var(--muted)' })
    expect(bg('primary-50')).toEqual({ mode: 'color', color: 'var(--primary-50)' })
    expect(bg('neutral-900/40')).toEqual({ mode: 'color', color: 'color-mix(in srgb, var(--neutral-900) 40%, transparent)' })
  })

  it('a color in the object form', () => {
    expect(bg({ color: 'primary-600' })).toMatchObject({ mode: 'color', color: 'var(--primary-600)' })
    expect(bg({ color: 'card' })).toMatchObject({ mode: 'color', color: 'var(--card)' })
  })

  it('a gradient\'s two ends, in the app\'s own shape', () => {
    expect(bg({ gradient: { start: 'primary-100', end: 'section', angle: 180 } }).gradient).toEqual({
      start: 'var(--primary-100)', end: 'var(--section)', angle: 180,
    })
  })

  it('an overlay gradient\'s ends', () => {
    const out = bg({ image: '/a.jpg', overlay: { enabled: true, gradient: { start: 'neutral-950/80', end: 'transparent' } } })
    expect(out.overlay.gradient.start).toBe('color-mix(in srgb, var(--neutral-950) 80%, transparent)')
    expect(out.overlay.gradient.end).toBe('transparent')
  })

  it('CSS an author wrote stays as written', () => {
    expect(bg('var(--muted)').color).toBe('var(--muted)')
    expect(bg("'#faf9f7'".slice(1, -1)).color).toBe('#faf9f7')
    expect(bg('linear-gradient(180deg, #fff, #000)')).toEqual({ mode: 'gradient', gradient: 'linear-gradient(180deg, #fff, #000)' })
    expect(bg({ gradient: { start: 'rgba(0,0,0,0.5)', end: '#fff' } }).gradient).toMatchObject({ start: 'rgba(0,0,0,0.5)', end: '#fff' })
  })

  it('a word that is no token or shade passes as written, as a CSS color name does', () => {
    expect(bg('white').color).toBe('white')
    expect(bg({ color: 'rebeccapurple' }).color).toBe('rebeccapurple')
  })
})

describe('a pinned context that follows the scheme: its own colors are per scheme', () => {
  it('medium: the context\'s own tokens are left to the stylesheet\'s per-scheme rules, not inlined', () => {
    const t = Block.normalizeSectionTheme({ mode: 'medium', contexts: { medium: { section: 'neutral-200', dark: { section: 'neutral-800' } } } })
    expect(t.followsScheme).toBe(true)
    expect(t.effectiveTokens).toBeNull()
    expect(t.overrides.contexts.medium).toEqual({ section: 'var(--neutral-200)' })
    expect(t.overrides.darkContexts.medium).toEqual({ section: 'var(--neutral-800)' })
  })

  it('a token beside mode that the context does not set stays inline, for any scheme', () => {
    const t = Block.normalizeSectionTheme({ mode: 'medium', link: 'primary-700', contexts: { medium: { section: 'neutral-200' } } })
    expect(t.effectiveTokens).toEqual({ link: 'var(--primary-700)' })
  })

  it('light and dark pinned are the scheme\'s own: their tokens stay inline, as before', () => {
    const t = Block.normalizeSectionTheme({ mode: 'dark', contexts: { dark: { section: 'primary-950' } } })
    expect(t.followsScheme).toBe(false)
    expect(t.effectiveTokens).toEqual({ section: 'var(--primary-950)' })
  })

  it('a site\'s own context follows the scheme where the theme gives it a dark version', () => {
    expect(Block.contextFollowsScheme('brand', { darkContexts: { brand: {} } })).toBe(true)
    expect(Block.contextFollowsScheme('brand', { contexts: { brand: { section: 'x', dark: { section: 'y' } } } })).toBe(true)
    expect(Block.contextFollowsScheme('mint', { contexts: { mint: { section: 'x' } } })).toBe(false)
    expect(Block.contextFollowsScheme('dark', {})).toBe(false)
    expect(Block.contextFollowsScheme('medium', {})).toBe(true)
  })
})
