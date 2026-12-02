// Measured Command P artwork and native macOS representations. No user app is launched.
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
const variants = ['glass', 'hybrid', 'blueprint']
const representations = [
  [16, 1], [16, 2], [32, 1], [32, 2], [128, 1],
  [128, 2], [256, 1], [256, 2], [512, 1], [512, 2]
]
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
// The four bands are exactly 80 units. Bowl corners share centers and R136/R56.
// The concave R48 branch junction is rounded independently of the band weights.
const p = 'M384 216H640A136 136 0 0 1 776 352V496A136 136 0 0 1 640 632H376A48 48 0 0 0 328 680V784A40 40 0 0 1 248 784V352A136 136 0 0 1 384 216Z M384 296H640A56 56 0 0 1 696 352V496A56 56 0 0 1 640 552H384A56 56 0 0 1 328 496V352A56 56 0 0 1 384 296Z'
const chevron = 'M404.686292 371.313708A16 16 0 0 1 427.313708 348.686292L491.313708 412.686292A16 16 0 0 1 491.313708 435.313708L427.313708 499.313708A16 16 0 0 1 404.686292 476.686292L457.372583 424Z'
const tile = 'M348 0H676C832.4 0 910.6 0 949.7 20.9C976.8 35.4 988.6 47.2 1003.1 74.3C1024 113.4 1024 191.6 1024 348V676C1024 832.4 1024 910.6 1003.1 949.7C988.6 976.8 976.8 988.6 949.7 1003.1C910.6 1024 832.4 1024 676 1024H348C191.6 1024 113.4 1024 74.3 1003.1C47.2 988.6 35.4 976.8 20.9 949.7C0 910.6 0 832.4 0 676V348C0 191.6 0 113.4 20.9 74.3C35.4 47.2 47.2 35.4 74.3 20.9C113.4 0 191.6 0 348 0Z'

function markSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><title>PanePilot Command P foreground</title><path d="${p}" fill="#c7f4da" fill-rule="evenodd"/><path d="${chevron}" fill="#c7f4da"/><rect x="536" y="472" width="88" height="32" rx="16" fill="#f0b845"/></svg>\n`
}

function iconSvg(variant, opticalSize = 1024) {
  const line = Math.max(3, 768 / opticalSize)
  const detail = opticalSize >= 128
  const blueprint = `<use href="#tile" fill="#08271e"/><use href="#tile" fill="url(#blueprint-light)"/>
    ${detail ? `<rect width="1024" height="1024" fill="url(#minor-grid)"/><rect width="1024" height="1024" fill="url(#major-grid)"/>
    <g fill="none" stroke="#b8eed0" stroke-opacity=".28" stroke-width="${line / 2}" stroke-dasharray="4 5"><circle cx="640" cy="352" r="136"/><circle cx="640" cy="352" r="56"/><circle cx="640" cy="496" r="136"/></g>
    <path d="M628 352H652M640 340V364M628 496H652M640 484V508M512 72V952M72 424H952" fill="none" stroke="#c7f4da" stroke-opacity=".4" stroke-width="${line / 2}"/>` : ''}
    <use href="#p" fill="#b4edce" fill-opacity="${detail ? '.045' : '.2'}" stroke="#c7f4da" stroke-width="${line}" stroke-linejoin="round"/>
    <use href="#chevron" fill="#b4edce" fill-opacity=".14" stroke="#c7f4da" stroke-width="${line}"/>
    <rect x="536" y="472" width="88" height="32" rx="16" fill="#f0b845" fill-opacity="${detail ? '.1' : '.9'}" stroke="#f0b845" stroke-width="${line}"/>
    ${detail ? '<circle cx="776" cy="424" r="4.5" fill="#f0b845"/><circle cx="544" cy="488" r="3.5" fill="#f0b845"/>' : ''}
    <use href="#tile" fill="none" stroke="#bcefd4" stroke-opacity=".78" stroke-width="${line}"/>`
  const glass = `<use href="#tile" fill="url(#forest)"/><use href="#tile" fill="url(#tile-light)"/>
    <g filter="url(#shadow)"><use href="#p" fill="url(#mint)" filter="url(#glass-bevel)"/></g>
    <g clip-path="url(#p-clip)"><rect width="1024" height="1024" fill="url(#surface-light)"/><use href="#p" fill="none" stroke="url(#glass-rim)" stroke-width="8"/><use href="#p" fill="none" stroke="#d7ffea" stroke-opacity=".22" stroke-width="2"/></g>
    <use href="#chevron" fill="url(#mint)"/><rect x="536" y="472" width="88" height="32" rx="16" fill="url(#amber)"/>
    <use href="#tile" fill="none" stroke="url(#glass-rim)" stroke-width="3"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" role="img" aria-labelledby="title description">
  <title id="title">PanePilot — ${variant === 'hybrid' ? 'glass and blueprint' : variant} Command P</title>
  <desc id="description">Forest green, mint, and amber. Measured 80-unit P bands. Transparent outer padding. ${detail ? 'Construction grid follows the same vector contours.' : 'Small-size artwork omits fine construction lines.'}</desc>
  <defs>
    <path id="p" d="${p}" fill-rule="evenodd"/><path id="chevron" d="${chevron}"/>
    <path id="tile" d="${tile}" transform="translate(72 72) scale(.859375)"/>
    <clipPath id="tile-clip"><use href="#tile"/></clipPath>
    <clipPath id="p-clip"><path d="${p}" clip-rule="evenodd"/></clipPath>
    <clipPath id="left"><rect width="512" height="1024"/></clipPath><clipPath id="right"><rect x="512" width="512" height="1024"/></clipPath>
    <linearGradient id="forest" x1="0" y1="0" x2=".7" y2="1"><stop stop-color="#1a4a3c"/><stop offset=".5" stop-color="#0e2f28"/><stop offset="1" stop-color="#061512"/></linearGradient>
    <radialGradient id="tile-light" cx=".16" cy=".04" r="1"><stop stop-color="#43cba0" stop-opacity=".34"/><stop offset=".72" stop-color="#43cba0" stop-opacity="0"/></radialGradient>
    <radialGradient id="blueprint-light" cx=".15" cy=".05" r="1"><stop stop-color="#205640" stop-opacity=".4"/><stop offset="1" stop-color="#08271e" stop-opacity="0"/></radialGradient>
    <linearGradient id="mint" x1="0" y1="0" x2=".7" y2="1"><stop stop-color="#edfff5"/><stop offset=".34" stop-color="#c7f4da"/><stop offset=".78" stop-color="#a4e5c2"/><stop offset="1" stop-color="#86d3aa"/></linearGradient>
    <radialGradient id="surface-light" cx=".18" cy=".08" r=".85"><stop stop-color="#fff" stop-opacity=".28"/><stop offset=".48" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#1c8e62" stop-opacity=".15"/></radialGradient>
    <linearGradient id="glass-rim" x1="0" y1="0" x2=".35" y2="1"><stop stop-color="#f4fff9" stop-opacity=".98"/><stop offset=".35" stop-color="#caffdf" stop-opacity=".24"/><stop offset=".65" stop-color="#54bf95" stop-opacity=".12"/><stop offset="1" stop-color="#b5ffdb" stop-opacity=".75"/></linearGradient>
    <linearGradient id="amber" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#ffdd8a"/><stop offset="1" stop-color="#f0b845"/></linearGradient>
    <filter id="shadow" x="-25%" y="-20%" width="150%" height="150%"><feDropShadow dx="0" dy="10" stdDeviation="13" flood-color="#010c08" flood-opacity=".5"/></filter>
    <filter id="glass-bevel" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur in="SourceAlpha" stdDeviation="3" result="bevel"/><feSpecularLighting in="bevel" surfaceScale="5" specularConstant=".6" specularExponent="24" lighting-color="#f2fff7" result="specular"><feDistantLight azimuth="225" elevation="55"/></feSpecularLighting><feComposite in="specular" in2="SourceAlpha" operator="in" result="highlight"/><feBlend in="SourceGraphic" in2="highlight" mode="screen"/></filter>
    <pattern id="minor-grid" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" fill="none" stroke="#a2e1bf" stroke-opacity=".12" stroke-width="${line / 3}"/></pattern>
    <pattern id="major-grid" width="128" height="128" patternUnits="userSpaceOnUse"><path d="M128 0H0V128" fill="none" stroke="#c7f4da" stroke-opacity=".24" stroke-width="${line / 2}"/></pattern>
  </defs>
  <g clip-path="url(#tile-clip)">${variant === 'hybrid' ? `<g clip-path="url(#left)">${glass}</g><g clip-path="url(#right)">${blueprint}</g><path d="M512 72V952" stroke="#c7f4da" stroke-opacity=".65" stroke-width="${line}"/>` : variant === 'glass' ? glass : blueprint}</g>
</svg>\n`.replace(/[ \t]+$/gm, '')
}

function pngDimensions(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature')
  assert.equal(bytes[25], 6, 'RGBA PNG with explicit alpha')
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
}

async function check() {
  const manifest = JSON.parse(await readFile(join(root, manifestPath), 'utf8'))
  assert.equal(manifest.generatorSha256, hash(await readFile(script)), 'Icon generator changed; run npm run icons:generate')
  assert.deepEqual(manifest.geometry.bandWidths, { stem: 80, top: 80, right: 80, bottom: 80 })
  for (const [path, expected] of Object.entries(manifest.files)) {
    const bytes = await readFile(join(root, path))
    assert.equal(hash(bytes), expected.sha256, `Icon asset changed: ${path}; regenerate the family`)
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
  console.log('Icon family verified: exact 80-unit bands; RGBA PNGs; all ten native macOS representations; source and export hashes match.')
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
    const path = join(root, relative)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, bytes)
    files[relative] = { sha256: hash(bytes), ...(pixels ? { pixels } : {}) }
  }
  try {
    await app.whenReady()
    window = new BrowserWindow({ width: 1024, height: 1024, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !['data:', 'about:'].includes(new URL(details.url).protocol) }))
    await window.loadURL('data:text/html,<meta charset="utf-8">')
    const render = async (source, size, measure = false) => {
      const data = 'data:image/svg+xml;base64,' + Buffer.from(source).toString('base64')
      const result = await window.webContents.executeJavaScript(`(async () => {
        const image = new Image(); image.src = ${JSON.stringify(data)}; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width=canvas.height=${size};
        const context=canvas.getContext('2d'); context.imageSmoothingQuality='high'; context.drawImage(image,0,0,${size},${size});
        const pixels=context.getImageData(0,0,${size},${size}).data;
        const alpha=(x,y)=>pixels[(y*${size}+x)*4+3];
        const count=(axis,fixed,start,end)=>{let n=0;for(let i=start;i<end;i++)if((axis==='x'?alpha(i,fixed):alpha(fixed,i))>127)n++;return n};
        return {png:canvas.toDataURL('image/png').split(',')[1], corners:[alpha(0,0),alpha(${size - 1},0),alpha(0,${size - 1}),alpha(${size - 1},${size - 1})],
          widths:${measure} ? {stem:count('x',720,220,360),top:count('y',560,180,330),right:count('x',424,670,810),bottom:count('y',560,520,670)} : null};
      })()`)
      assert.deepEqual(result.corners, [0, 0, 0, 0], 'Transparent outer corners, no rectangular matte')
      if (measure) assert.deepEqual(result.widths, { stem: 80, top: 80, right: 80, bottom: 80 })
      return Buffer.from(result.png, 'base64')
    }
    await save('assets/branding/panepilot-mark.svg', markSvg())
    await render(markSvg(), 1024, true)
    for (const variant of variants) {
      const source = iconSvg(variant)
      await save(`assets/branding/panepilot-${variant}.svg`, source)
      await save(`assets/branding/panepilot-${variant}.png`, await render(source, 1024), [1024, 1024])
    }
    await save('build/icon.svg', iconSvg('hybrid'))
    await save('build/icon.png', await render(iconSvg('hybrid'), 1024), [1024, 1024])
    await save('build/icon-ui.png', await render(iconSvg('hybrid', 32), 128), [128, 128])
    await save('docs/app/favicon.svg', iconSvg('hybrid', 32))
    for (const [points, scale] of representations) {
      const size = points * scale
      const name = `build/icon.iconset/icon_${points}x${points}${scale === 2 ? '@2x' : ''}.png`
      await save(name, await render(iconSvg('hybrid', points), size), [size, size])
    }
    execFileSync('iconutil', ['--convert', 'icns', '--output', join(root, 'build/icon.icns'), join(root, 'build/icon.iconset')])
    files['build/icon.icns'] = { sha256: hash(await readFile(join(root, 'build/icon.icns'))) }
    await writeFile(join(root, manifestPath), JSON.stringify({
      version: 1, defaultVariant: 'hybrid', canvas: [1024, 1024],
      geometry: { bandWidths: { stem: 80, top: 80, right: 80, bottom: 80 }, outerBowlRadius: 136, innerBowlRadius: 56 },
      transparentOuterPadding: true, smallSizeDetailLimit: 128,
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
