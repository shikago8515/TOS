import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./AppIcon.vue', import.meta.url), 'utf8')

describe('AppIcon SVG paths', () => {
  it('starts every absolute path with a valid SVG moveto command', () => {
    const paths = [...source.matchAll(/<path\s+d="([^"]+)"/g)].map((match) => match[1] || '')
    expect(paths.length).toBeGreaterThan(0)
    expect(paths.filter((path) => !/^[Mm]/.test(path))).toEqual([])
  })

  it('keeps the refresh icon paths self-contained and parser-safe', () => {
    const refreshTemplate = source.match(/iconName === 'refresh'([\s\S]*?)<\/template>/)?.[1] || ''
    const paths = [...refreshTemplate.matchAll(/<path\s+d="([^"]+)"/g)].map((match) => match[1] || '')

    expect(paths).toHaveLength(4)
    expect(paths.every((path) => /^[Mm]/.test(path))).toBe(true)
    expect(paths.every((path) => !/^A/i.test(path))).toBe(true)
  })
})
