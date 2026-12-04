// Alpha-only removal of the dark, edge-connected matte around the approved tile.
// The luminous closed rim protects the dark interior from the exterior flood fill.
import assert from 'node:assert/strict'

export const matteSettings = Object.freeze({ threshold: 120, fadeStart: 40 })

export function transparentGlassIcon({ width, height, pixels }) {
  assert.ok(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)
  assert.equal(pixels.length, width * height * 4)
  const { threshold, fadeStart } = matteSettings
  const outside = new Uint8Array(width * height)
  const queue = new Int32Array(width * height)
  let length = 0
  const brightness = (index) => Math.max(pixels[index * 4], pixels[index * 4 + 1], pixels[index * 4 + 2])
  const visit = (index) => {
    if (!outside[index] && brightness(index) < threshold) {
      outside[index] = 1
      queue[length++] = index
    }
  }
  for (let x = 0; x < width; x++) { visit(x); visit((height - 1) * width + x) }
  for (let y = 0; y < height; y++) { visit(y * width); visit(y * width + width - 1) }
  for (let head = 0; head < length; head++) {
    const index = queue[head], x = index % width, y = Math.floor(index / width)
    if (x > 0) visit(index - 1)
    if (x + 1 < width) visit(index + 1)
    if (y > 0) visit(index - width)
    if (y + 1 < height) visit(index + width)
  }
  const result = Buffer.from(pixels)
  for (let index = 0; index < outside.length; index++) {
    assert.equal(pixels[index * 4 + 3], 255, 'The reference master must remain opaque')
    if (!outside[index]) continue
    // Feather only the outer side of the luminous rim, never the enclosed tile.
    const t = Math.max(0, Math.min(1, (brightness(index) - fadeStart) / (threshold - fadeStart)))
    result[index * 4 + 3] = Math.round(255 * t * t * (3 - 2 * t))
  }
  return { width, height, pixels: result }
}

export function checkTransparentIcon(image) {
  const { width, height, pixels } = image
  const alpha = (x, y) => pixels[(y * width + x) * 4 + 3]
  assert.deepEqual([alpha(0, 0), alpha(width - 1, 0), alpha(0, height - 1), alpha(width - 1, height - 1)],
    [0, 0, 0, 0], 'Icon corners must be completely transparent')
  assert.equal(alpha(Math.floor(width / 2), Math.floor(height / 2)), 255, 'The dark tile interior must stay opaque')
  let clear = 0, opaque = 0, partial = 0
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] === 0) clear++
    else if (pixels[index] === 255) opaque++
    else partial++
  }
  // At 16 px the resampling kernel covers most of the narrow padding; its
  // translucent edge pixels are expected, while corners remain exactly clear.
  const clearFraction = width <= 16 ? .04 : width <= 32 ? .15 : .2
  assert.ok(clear > width * height * clearFraction, 'Keep the exterior padding transparent')
  assert.ok(opaque > width * height * (width <= 16 ? .5 : .6), 'Keep the glass artwork opaque')
  return { clear, opaque, partial }
}
