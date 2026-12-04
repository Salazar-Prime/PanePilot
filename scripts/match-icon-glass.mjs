// Deterministic source-pixel compositing, explicitly requested by the owner.
// No image generation, drawing, resampling, external dependencies, or color profiles.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const referencePath = 'assets/branding/panepilot-hybrid.png'
const basePath = 'assets/branding/sources/glass-completion.png'
const outputPath = 'assets/branding/panepilot-glass.png'
const proofPath = 'assets/branding/color-match.json'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const referenceHash = '2e2575b43c4047544e86a709a01c6d78396928d3c9d80592596026cbd1a47041'
const baseHash = '125b007007214669f057a5d7821cae62f29e04c1e1f85186d221873ed25e3d8e'

const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const result = Buffer.alloc(data.length + 12)
  result.writeUInt32BE(data.length)
  result.write(type, 4, 4, 'ascii')
  data.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}
export function decodePng(bytes, expectedPixels = [1254, 1254], { alphaOnly = false } = {}) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  const idat = []
  let width, height, channels
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset), end = offset + length + 12
    assert.ok(end <= bytes.length, 'PNG chunk bounds')
    assert.equal(crc32(bytes.subarray(offset + 4, end - 4)), bytes.readUInt32BE(end - 4), 'PNG CRC')
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    const data = bytes.subarray(offset + 8, end - 4)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4)
      if (expectedPixels) assert.deepEqual([width, height], expectedPixels, 'No coordinate remapping of the masters')
      assert.equal(data[8], 8); assert.ok([2, 6].includes(data[9]))
      assert.deepEqual([...data.subarray(10)], [0, 0, 0], 'Standard noninterlaced PNG')
      channels = data[9] === 2 ? 3 : 4
    } else if (type === 'IDAT') idat.push(data)
    // Native ICNS PNGs may carry color metadata. It cannot change alpha, but
    // raw RGB matching must continue to reject it unless explicitly handled.
    else if (!alphaOnly && ['iCCP', 'sRGB', 'gAMA', 'cHRM', 'cICP'].includes(type)) throw new Error('Handle explicit source color metadata deliberately before matching raw samples.')
    offset = end
  }
  const stride = width * channels
  const filtered = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height })
  assert.equal(filtered.length, (stride + 1) * height)
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = filtered[y * (stride + 1)]
    assert.ok(filter <= 4, 'PNG row filter')
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x
      const left = x >= channels ? raw[i - channels] : 0
      const up = y ? raw[i - stride] : 0
      const upperLeft = y && x >= channels ? raw[i - stride - channels] : 0
      const p = left + up - upperLeft
      const distances = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upperLeft)]
      const paeth = distances[0] <= distances[1] && distances[0] <= distances[2] ? left : distances[1] <= distances[2] ? up : upperLeft
      const predictor = [0, left, up, Math.floor((left + up) / 2), paeth][filter]
      raw[i] = (filtered[y * (stride + 1) + x + 1] + predictor) & 255
    }
  }
  const pixels = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    raw.copy(pixels, i * 4, i * channels, i * channels + 3)
    pixels[i * 4 + 3] = channels === 4 ? raw[i * 4 + 3] : 255
  }
  return { width, height, pixels }
}
export function encodePng({ width, height, pixels }) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6
  const rows = Buffer.alloc(height * (width * 4 + 1))
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}
const smooth = (lo, hi, value) => {
  const t = Math.max(0, Math.min(1, (value - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}
// These construction annotations are filled from clean original background pixels.
const cleanupRects = [[413, 497, 574, 502], [463, 744, 490, 773]]
function copyWeight(x, y) {
  let weight = 1 - smooth(600, 621, x) // Exclude the hybrid's center construction seam.
  for (const [x0, y0, x1, y1] of cleanupRects) {
    const distance = Math.max(x0 - x, y0 - y, x - x1, y - y1)
    weight *= smooth(0, 5, distance)
  }
  return weight
}
function material(pixels, i) {
  const [r, g, b] = pixels.subarray(i, i + 3)
  if (r > 115 && g > 170 && b > 140) return 'mint'
  if (g > r + 8 && g > b + 2 && g > 20 && b > r + 3) return 'forest'
  return null
}
function gentleGradient(image, x, y) {
  const i = (y * image.width + x) * 4
  for (const [dx, dy] of [[-3, 0], [3, 0], [0, -3], [0, 3]]) {
    const j = ((y + dy) * image.width + x + dx) * 4
    for (let c = 0; c < 3; c++) if (Math.abs(image.pixels[i + c] - image.pixels[j + c]) > 24) return false
  }
  return true
}
function colorCurve({ count, x, y, xx, xy }) {
  assert.ok(count > 1000, 'Enough shared, non-edge material samples')
  const variance = xx - x * x / count
  const slope = Math.max(.85, Math.min(1.15, variance > 0 ? (xy - x * y / count) / variance : 1))
  const offset = Math.max(-24, Math.min(24, y / count - slope * x / count))
  // Bounded, continuous corrections avoid extrapolation artifacts in unseen shades.
  return Array.from({ length: 256 }, (_, value) => {
    const delta = Math.max(-20, Math.min(20, slope * value + offset - value))
    return value + delta * smooth(0, 18, value) * (1 - smooth(230, 255, value))
  })
}
function match(reference, base) {
  const statistics = Object.fromEntries(['forest', 'mint'].map((name) => [name,
    Array.from({ length: 3 }, () => ({ count: 0, x: 0, y: 0, xx: 0, xy: 0 }))
  ]))
  for (let y = 104; y < 1150; y += 2) for (let x = 106; x < 595; x += 2) {
    if (copyWeight(x, y) !== 1 || !gentleGradient(base, x, y) || !gentleGradient(reference, x, y)) continue
    const i = (y * base.width + x) * 4, kind = material(base.pixels, i)
    if (!kind || material(reference.pixels, i) !== kind) continue
    for (let c = 0; c < 3; c++) {
      const s = statistics[kind][c], a = base.pixels[i + c], b = reference.pixels[i + c]
      s.count++; s.x += a; s.y += b; s.xx += a * a; s.xy += a * b
    }
  }
  const maps = Object.fromEntries(Object.entries(statistics).map(([kind, channels]) => [kind, channels.map(colorCurve)]))
  const cleanReference = Buffer.from(reference.pixels)
  const background = (pixels, i) => pixels[i] < 110 && pixels[i + 1] < 205 && pixels[i + 2] < 185
  // Inpaint the small annotation backgrounds from neighboring original pixels.
  // Existing mint edges are protected using the clean completion's silhouette.
  for (const [rectangle, [x0, y0, x1, y1]] of cleanupRects.entries()) {
    for (let y = y0 - 4; y <= y1 + 4; y++) for (let x = x0 - 4; x <= x1 + 4; x++) {
      const i = (y * reference.width + x) * 4
      if (!background(base.pixels, i)) continue
      if (rectangle === 0 && reference.pixels[i] > 135 && reference.pixels[i + 1] > 205 && reference.pixels[i + 2] > 180) continue
      const sum = [0, 0, 0]; let total = 0
      for (let distance = 2; distance <= 36; distance += 2) {
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const sx = x + dx * distance, sy = y + dy * distance
          if (cleanupRects.some(([a, b, c, d]) => sx >= a - 5 && sx <= c + 5 && sy >= b - 5 && sy <= d + 5)) continue
          const j = (sy * reference.width + sx) * 4
          if (!background(base.pixels, j) || !background(reference.pixels, j)) continue
          const weight = 1 / (distance * distance * (dx * dx + dy * dy))
          for (let c = 0; c < 3; c++) sum[c] += reference.pixels[j + c] * weight
          total += weight
        }
      }
      if (!total) continue
      const distance = Math.max(x0 - x, y0 - y, x - x1, y - y1)
      const weight = 1 - smooth(0, 5, distance)
      for (let c = 0; c < 3; c++) cleanReference[i + c] = Math.round(reference.pixels[i + c] * (1 - weight) + sum[c] / total * weight)
    }
  }
  const gradedPixels = Buffer.from(base.pixels)
  for (let y = 0; y < base.height; y++) for (let x = 0; x < base.width; x++) {
    const i = (y * base.width + x) * 4
    const [r, g, b] = base.pixels.subarray(i, i + 3)
    const green = smooth(0, 12, g - r) * smooth(-2, 7, b - r) * smooth(12, 30, g)
    const mint = smooth(75, 140, r) * smooth(135, 180, g) * smooth(90, 145, b)
    for (let c = 0; c < 3; c++) {
      const value = base.pixels[i + c]
      const graded = value * (1 - green) + green * ((1 - mint) * maps.forest[c][value] + mint * maps.mint[c][value])
      gradedPixels[i + c] = Math.round(graded)
    }
  }
  // Continue the left's local illumination gently into the completed right half.
  const rowDeltas = []
  for (let y = 0; y < base.height; y++) {
    const sum = [0, 0, 0]; let count = 0
    for (let x = 560; x <= 600; x++) {
      const i = (y * base.width + x) * 4, kind = material(reference.pixels, i)
      if (copyWeight(x, y) !== 1 || !kind || material(base.pixels, i) !== kind) continue
      for (let c = 0; c < 3; c++) sum[c] += reference.pixels[i + c] - gradedPixels[i + c]
      count++
    }
    rowDeltas.push(sum.map((value) => count ? Math.max(-20, Math.min(20, value / count)) : 0))
  }
  const smoothedDeltas = rowDeltas.map((_, y) => {
    const rows = rowDeltas.slice(Math.max(0, y - 8), Math.min(base.height, y + 9))
    return [0, 1, 2].map((c) => rows.reduce((sum, row) => sum + row[c], 0) / rows.length)
  })
  const pixels = Buffer.from(gradedPixels)
  for (let y = 0; y < base.height; y++) for (let x = 0; x < base.width; x++) {
    const i = (y * base.width + x) * 4
    const [r, g, b] = base.pixels.subarray(i, i + 3)
    const local = (1 - smooth(600, 850, x)) * smooth(0, 12, g - r) * (1 - smooth(225, 250, Math.min(r, g, b)))
    const original = 1 - smooth(600, 621, x)
    for (let c = 0; c < 3; c++) {
      const graded = Math.max(0, Math.min(255, gradedPixels[i + c] + local * smoothedDeltas[y][c]))
      pixels[i + c] = Math.round(graded * (1 - original) + cleanReference[i + c] * original)
    }
    assert.equal(reference.pixels[i + 3], 255); assert.equal(pixels[i + 3], 255)
  }
  return { image: { width: base.width, height: base.height, pixels }, samples: Object.fromEntries(Object.entries(statistics).map(([kind, channels]) => [kind, channels[0].count])) }
}
const patches = [
  ['upper forest tile', 250, 150, 300, 200], ['middle forest tile', 150, 500, 200, 550],
  ['lower forest tile', 180, 850, 230, 900], ['top mint band', 480, 280, 580, 320],
  ['mint stem', 330, 520, 380, 620], ['lower mint stem', 330, 850, 380, 940], ['mint bowl base', 480, 660, 580, 710]
]
function proof(reference, matched) {
  let identicalPixels = 0
  for (let y = 0; y < matched.height; y++) for (let x = 0; x < matched.width; x++) {
    if (copyWeight(x, y) !== 1) continue
    const i = (y * matched.width + x) * 4
    assert.ok(reference.pixels.subarray(i, i + 4).equals(matched.pixels.subarray(i, i + 4)), `Original pixel mismatch at ${x},${y}`)
    identicalPixels++
  }
  return { exactSourcePixels: identicalPixels, maxCopiedChannelDifference: 0, patches: patches.map(([name, x0, y0, x1, y1]) => {
    const sums = [0, 0, 0]
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      assert.equal(copyWeight(x, y), 1, 'Color checks use only unedited original glass')
      const i = (y * matched.width + x) * 4
      for (let c = 0; c < 3; c++) sums[c] += matched.pixels[i + c]
    }
    return { name, rectangle: [x0, y0, x1, y1], meanRGB: sums.map((sum) => Number((sum / ((x1 - x0) * (y1 - y0))).toFixed(4))), maxChannelDifference: 0 }
  }) }
}
export async function verifyGlassColorMatch() {
  const referenceBytes = await readFile(join(root, referencePath))
  assert.equal(sha256(referenceBytes), referenceHash)
  assert.equal(sha256(await readFile(join(root, basePath))), baseHash)
  const matchedBytes = await readFile(join(root, outputPath))
  const expected = JSON.parse(await readFile(join(root, proofPath), 'utf8'))
  assert.equal(expected.outputSha256, sha256(matchedBytes))
  assert.equal(expected.matcherSha256, sha256(await readFile(fileURLToPath(import.meta.url))))
  const actual = proof(decodePng(referenceBytes), decodePng(matchedBytes))
  assert.deepEqual(actual, expected.pixelProof)
  console.log(`Glass color match verified: ${actual.exactSourcePixels.toLocaleString('en-US')} original pixels identical; seven color patches have zero channel difference.`)
}
async function generate() {
  const referenceBytes = await readFile(join(root, referencePath)), baseBytes = await readFile(join(root, basePath))
  assert.equal(sha256(referenceBytes), referenceHash); assert.equal(sha256(baseBytes), baseHash)
  const reference = decodePng(referenceBytes), base = decodePng(baseBytes)
  const { image, samples } = match(reference, base)
  const bytes = encodePng(image)
  const pixelProof = proof(reference, decodePng(bytes))
  await writeFile(join(root, outputPath), bytes)
  await writeFile(join(root, proofPath), JSON.stringify({
    version: 1, method: 'original-left-pixels; bounded per-material color curves on existing right-side pixels',
    reference: { path: referencePath, sha256: referenceHash }, base: { path: basePath, sha256: baseHash },
    outputSha256: sha256(bytes), matcherSha256: sha256(await readFile(fileURLToPath(import.meta.url))),
    cleanupRectangles: cleanupRects, seamBlendX: [600, 621], samples, pixelProof
  }, null, 2) + '\n')
  await verifyGlassColorMatch()
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) await verifyGlassColorMatch()
  else await generate()
}
