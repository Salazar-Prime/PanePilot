import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodePng, encodePng } from '../scripts/match-icon-glass.mjs'
import { transparentGlassIcon, checkTransparentIcon } from '../scripts/icon-transparency.mjs'

const sourceBytes = readFileSync(new URL('../assets/branding/panepilot-glass.png', import.meta.url))
const source = decodePng(sourceBytes)
const result = transparentGlassIcon(source)

describe('pixel-preserving app icon transparency', () => {
  it('changes alpha only, without mutating or resampling the approved artwork', () => {
    let differences = 0
    for (let index = 0; index < source.pixels.length; index++) {
      if (index % 4 !== 3 && source.pixels[index] !== result.pixels[index]) differences++
    }
    expect(differences).toBe(0)
    expect(source.pixels.equals(decodePng(sourceBytes).pixels)).toBe(true)
    expect([result.width, result.height]).toEqual([1254, 1254])
  })

  it('clears the exterior while preserving the dark tile and its sampled colors', () => {
    const stats = checkTransparentIcon(result)
    expect(stats.clear).toBeGreaterThan(480_000)
    expect(stats.opaque).toBeGreaterThan(1_000_000)
    expect(stats.partial).toBeGreaterThan(0)
    expect(stats.partial).toBeLessThan(10_000)
    const proof = JSON.parse(readFileSync(new URL('../assets/branding/color-match.json', import.meta.url), 'utf8'))
    for (const { rectangle: [x0, y0, x1, y1] } of proof.pixelProof.patches) {
      for (let y = y0; y < y1; y++) {
        const start = (y * source.width + x0) * 4, end = (y * source.width + x1) * 4
        expect(result.pixels.subarray(start, end).equals(source.pixels.subarray(start, end))).toBe(true)
      }
    }
  })

  it('does not mistake an enclosed dark interior for background', () => {
    const pixels = Buffer.alloc(7 * 7 * 4)
    for (let index = 0; index < 49; index++) pixels.set([10, 10, 10, 255], index * 4)
    for (let y = 2; y <= 4; y++) for (let x = 2; x <= 4; x++) {
      if (x === 2 || x === 4 || y === 2 || y === 4) pixels.set([40, 180, 100, 255], (y * 7 + x) * 4)
    }
    const masked = transparentGlassIcon({ width: 7, height: 7, pixels })
    expect(masked.pixels[3]).toBe(0)
    expect([...masked.pixels.subarray((3 * 7 + 3) * 4, (3 * 7 + 3) * 4 + 4)]).toEqual([10, 10, 10, 255])
    expect(masked.pixels[(2 * 7 + 3) * 4 + 3]).toBe(255)
  })

  it('feathers only exterior alpha and preserves the original RGB samples', () => {
    const pixels = Buffer.from([0, 0, 0, 255, 20, 80, 60, 255, 0, 0, 0, 255])
    const masked = transparentGlassIcon({ width: 3, height: 1, pixels })
    expect([...masked.pixels]).toEqual([0, 0, 0, 0, 20, 80, 60, 128, 0, 0, 0, 0])
  })

  it('round-trips alpha through the lossless PNG codec', () => {
    expect(decodePng(encodePng(result)).pixels.equals(result.pixels)).toBe(true)
  })

  it('rejects the former opaque background and an accidentally transparent interior', () => {
    expect(() => checkTransparentIcon(source)).toThrow('corners must be completely transparent')
    const broken = { ...result, pixels: Buffer.from(result.pixels) }
    broken.pixels[(627 * broken.width + 627) * 4 + 3] = 0
    expect(() => checkTransparentIcon(broken)).toThrow('interior must stay opaque')
  })
})
