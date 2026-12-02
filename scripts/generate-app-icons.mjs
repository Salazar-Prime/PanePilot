// Package the owner-selected original artwork; never redraw, mask, or recolor it.
// Run: npm run icons:generate (macOS), or npm run icons:check on any platform.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url)
const root = resolve(dirname(script), '..')
const manifestPath = 'assets/branding/manifest.json'
const sourcePath = 'assets/branding/panepilot-hybrid.png'
const approvedSourceSha256 = '2e2575b43c4047544e86a709a01c6d78396928d3c9d80592596026cbd1a47041'
const representations = [
  [16, 1], [16, 2], [32, 1], [32, 2], [128, 1],
  [128, 2], [256, 1], [256, 2], [512, 1], [512, 2]
]
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

function pngDimensions(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature')
  assert.ok([2, 6].includes(bytes[25]), 'RGB or RGBA PNG, with no indexed palette')
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
}

function svgWrapper(png, size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-labelledby="title"><title id="title">PanePilot — original glass and blueprint artwork</title><image width="${size}" height="${size}" href="data:image/png;base64,${png.toString('base64')}"/></svg>\n`
}

async function check() {
  const manifest = JSON.parse(await readFile(join(root, manifestPath), 'utf8'))
  assert.equal(manifest.generatorSha256, hash(await readFile(script)), 'Icon exporter changed; run npm run icons:generate')
  assert.equal(manifest.source.sha256, approvedSourceSha256, 'The selected original, not a redraw, must remain the source')
  assert.equal(hash(await readFile(join(root, sourcePath))), approvedSourceSha256, 'Original artwork must remain byte-for-byte unchanged')
  assert.deepEqual(manifest.source.pixels, [1254, 1254])
  assert.equal(manifest.transformation, 'uniform-resize-only')
  for (const [path, expected] of Object.entries(manifest.files)) {
    const bytes = await readFile(join(root, path))
    assert.equal(hash(bytes), expected.sha256, `Icon asset changed: ${path}; regenerate the exports`)
    if (expected.pixels) assert.deepEqual(pngDimensions(bytes), expected.pixels, path)
  }
  const icns = await readFile(join(root, 'build/icon.icns'))
  assert.equal(icns.toString('ascii', 0, 4), 'icns')
  assert.equal(icns.readUInt32BE(4), icns.length)
  const chunks = new Map()
  for (let offset = 8; offset < icns.length;) {
    const length = icns.readUInt32BE(offset + 4)
    assert.ok(length >= 8 && offset + length <= icns.length, 'Valid ICNS chunk bounds')
    chunks.set(icns.toString('ascii', offset, offset + 4), icns.subarray(offset + 8, offset + length))
    offset += length
  }
  for (const [type, size] of Object.entries({ icp4: 16, ic11: 32, icp5: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 })) {
    // Apple's iconutil may encode the 16/32-point 1x slots as compressed ARGB.
    const nativeType = chunks.has(type) ? type : ({ icp4: 'ic04', icp5: 'ic05' })[type]
    assert.ok(nativeType && chunks.has(nativeType), `Required macOS representation ${type}`)
    const bytes = chunks.get(nativeType)
    if (nativeType === 'ic04' || nativeType === 'ic05') assert.equal(bytes.toString('ascii', 0, 4), 'ARGB', nativeType)
    else assert.deepEqual(pngDimensions(bytes), [size, size], type)
  }
  console.log('Original artwork verified byte-for-byte; resize-only exports and all ten native macOS representations match their hashes.')
}

async function generate() {
  const { app, BrowserWindow } = await import('electron')
  const profile = process.argv.find((argument) => argument.startsWith('--profile='))?.slice('--profile='.length)
  assert.ok(profile, 'The parent process supplies an isolated icon-export profile.')
  app.setPath('userData', profile)
  app.setPath('sessionData', join(profile, 'session'))
  app.on('window-all-closed', () => {})
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
  let window
  let exitCode = 0
  const files = {}
  async function save(relative, bytes, pixels) {
    await mkdir(dirname(join(root, relative)), { recursive: true })
    await writeFile(join(root, relative), bytes)
    files[relative] = { sha256: hash(bytes), ...(pixels ? { pixels } : {}) }
  }
  try {
    const original = await readFile(join(root, sourcePath))
    assert.equal(hash(original), approvedSourceSha256, 'Do not regenerate from the rejected vector reconstruction')
    assert.deepEqual(pngDimensions(original), [1254, 1254])
    files[sourcePath] = { sha256: hash(original), pixels: [1254, 1254] }
    // Retain earlier full-glass/full-blueprint explorations, but never ship them.
    for (const path of ['panepilot-glass.svg', 'panepilot-glass.png', 'panepilot-blueprint.svg', 'panepilot-blueprint.png', 'panepilot-mark.svg']) {
      const relative = `assets/branding/${path}`
      const bytes = await readFile(join(root, relative))
      files[relative] = { sha256: hash(bytes), ...(path.endsWith('.png') ? { pixels: pngDimensions(bytes) } : {}) }
    }
    await app.whenReady()
    window = new BrowserWindow({ width: 1024, height: 1024, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !['data:', 'about:'].includes(new URL(details.url).protocol) }))
    await window.loadURL('data:text/html,<meta charset="utf-8">')
    const data = 'data:image/png;base64,' + original.toString('base64')
    const render = async (size) => {
      const result = await window.webContents.executeJavaScript(`(async () => {
        const image = new Image(); image.src = ${JSON.stringify(data)}; await image.decode();
        if(image.naturalWidth!==1254||image.naturalHeight!==1254)throw new Error('Unexpected original dimensions');
        const canvas=document.createElement('canvas'); canvas.width=canvas.height=${size};
        const context=canvas.getContext('2d'); context.imageSmoothingQuality='high';
        context.drawImage(image,0,0,${size},${size});
        const rgba=context.getImageData(0,0,${size},${size}).data;
        const alpha=(x,y)=>rgba[(y*${size}+x)*4+3];
        return {png:canvas.toDataURL('image/png').split(',')[1],corners:[alpha(0,0),alpha(${size - 1},0),alpha(0,${size - 1}),alpha(${size - 1},${size - 1})]};
      })()`)
      assert.deepEqual(result.corners, [255, 255, 255, 255], 'Preserve the original opaque backdrop; do not apply a new mask')
      return Buffer.from(result.png, 'base64')
    }
    const main = await render(1024)
    const ui = await render(128)
    await save('assets/branding/panepilot-hybrid.svg', svgWrapper(original, 1254))
    await save('build/icon.png', main, [1024, 1024])
    await save('build/icon-ui.png', ui, [128, 128])
    await save('build/icon.svg', svgWrapper(ui, 128))
    await save('docs/app/favicon.svg', svgWrapper(ui, 128))
    for (const [points, scale] of representations) {
      const size = points * scale
      await save(`build/icon.iconset/icon_${points}x${points}${scale === 2 ? '@2x' : ''}.png`, await render(size), [size, size])
    }
    execFileSync('iconutil', ['--convert', 'icns', '--output', join(root, 'build/icon.icns'), join(root, 'build/icon.iconset')])
    files['build/icon.icns'] = { sha256: hash(await readFile(join(root, 'build/icon.icns'))) }
    await writeFile(join(root, manifestPath), JSON.stringify({
      version: 2, defaultVariant: 'original-hybrid', canvas: [1024, 1024],
      source: { path: sourcePath, sha256: approvedSourceSha256, pixels: [1254, 1254] },
      transformation: 'uniform-resize-only', transparentOuterPadding: false,
      generatorSha256: hash(await readFile(script)), files
    }, null, 2) + '\n')
    await check()
  } catch (error) {
    console.error(error)
    exitCode = 1
  } finally {
    window?.destroy()
    app.exit(exitCode)
  }
}

if (process.argv.includes('--check')) {
  await check()
} else if (process.versions.electron) {
  // Electron emits ready after its ESM entry finishes evaluating.
  void generate().catch((error) => { console.error(error); process.exitCode = 1 })
} else {
  assert.equal(process.platform, 'darwin', 'Generate native .icns assets on macOS; checked-in exports work on all platforms.')
  const env = { ...process.env, NODE_ENV: 'production' }
  delete env.ELECTRON_RUN_AS_NODE
  const electron = createRequire(import.meta.url)('electron')
  const profile = await mkdtemp(join(tmpdir(), 'panepilot-icon-export-'))
  try {
    process.exitCode = await new Promise((done, reject) => {
      const child = spawn(electron, [script, `--profile=${profile}`], { env, stdio: 'inherit' })
      const timeout = setTimeout(() => { child.kill(); reject(new Error('Icon export timed out.')) }, 60_000)
      child.once('error', (error) => { clearTimeout(timeout); reject(error) })
      child.once('exit', (code) => { clearTimeout(timeout); done(code ?? 1) })
    })
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
