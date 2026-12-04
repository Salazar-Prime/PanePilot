// Package the full-glass icon; retain the original hybrid and blueprint separately.
// Run: npm run icons:generate (macOS), or npm run icons:check on any platform.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyGlassColorMatch, decodePng, encodePng } from './match-icon-glass.mjs'
import { transparentGlassIcon, checkTransparentIcon, matteSettings } from './icon-transparency.mjs'

const script = fileURLToPath(import.meta.url)
const root = resolve(dirname(script), '..')
const manifestPath = 'assets/branding/manifest.json'
const sourcePath = 'assets/branding/panepilot-glass.png'
const transparentPath = 'assets/branding/panepilot-glass-transparent.png'
const shippingSourceSha256 = '2cedff32da639116c6de3925660358e55d04060e0429e261e18471abab7eda96'
const referencePath = 'assets/branding/panepilot-hybrid.png'
const originalReferenceSha256 = '2e2575b43c4047544e86a709a01c6d78396928d3c9d80592596026cbd1a47041'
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

function svgWrapper(png, size, variant = 'full-glass app icon') {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-labelledby="title"><title id="title">PanePilot — ${variant}</title><image width="${size}" height="${size}" href="data:image/png;base64,${png.toString('base64')}"/></svg>\n`
}

async function check() {
  await verifyGlassColorMatch()
  const manifest = JSON.parse(await readFile(join(root, manifestPath), 'utf8'))
  assert.equal(manifest.generatorSha256, hash(await readFile(script)), 'Icon exporter changed; run npm run icons:generate')
  assert.equal(manifest.defaultVariant, 'glass', 'Only the full-glass icon ships in the app')
  assert.equal(manifest.source.path, sourcePath)
  assert.equal(manifest.source.sha256, shippingSourceSha256, 'The full-glass master must remain the app source')
  assert.equal(hash(await readFile(join(root, sourcePath))), shippingSourceSha256, 'Do not change the app master while resizing')
  assert.equal(hash(await readFile(join(root, referencePath))), originalReferenceSha256, 'The original half-and-half artwork must remain unchanged')
  assert.deepEqual(manifest.source.pixels, [1254, 1254])
  assert.equal(manifest.transformation, 'exterior-alpha-mask-then-uniform-resize')
  assert.equal(manifest.transparentOuterPadding, true)
  assert.deepEqual(manifest.matteSettings, matteSettings)
  const transparent = await readFile(join(root, transparentPath))
  const masked = transparentGlassIcon(decodePng(await readFile(join(root, sourcePath))))
  assert.ok(transparent.equals(encodePng(masked)), 'The transparent master must be the reproducible alpha-only cutout')
  checkTransparentIcon(masked)
  for (const [path, expected] of Object.entries(manifest.files)) {
    const bytes = await readFile(join(root, path))
    assert.equal(hash(bytes), expected.sha256, `Icon asset changed: ${path}; regenerate the exports`)
    if (expected.pixels) {
      assert.deepEqual(pngDimensions(bytes), expected.pixels, path)
      if (path.startsWith('build/') || path === transparentPath) checkTransparentIcon(decodePng(bytes, expected.pixels))
    }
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
    else {
      assert.deepEqual(pngDimensions(bytes), [size, size], type)
      checkTransparentIcon(decodePng(bytes, [size, size], { alphaOnly: true }))
    }
  }
  console.log('Transparent full-glass icon verified; original artwork preserved; alpha-only cutout and all ten macOS representations match.')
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
    const artwork = await readFile(join(root, sourcePath))
    assert.equal(hash(artwork), shippingSourceSha256, 'Package the full-glass master, not a blueprint or vector redraw')
    assert.equal(hash(await readFile(join(root, referencePath))), originalReferenceSha256)
    assert.deepEqual(pngDimensions(artwork), [1254, 1254])
    const masked = transparentGlassIcon(decodePng(artwork))
    checkTransparentIcon(masked)
    const transparentArtwork = encodePng(masked)
    await save(transparentPath, transparentArtwork, [1254, 1254])
    await save('assets/branding/panepilot-glass-transparent.svg', svgWrapper(transparentArtwork, 1254))
    for (const variant of ['glass', 'hybrid', 'blueprint']) {
      const relative = `assets/branding/panepilot-${variant}.png`
      const bytes = await readFile(join(root, relative))
      const pixels = pngDimensions(bytes)
      assert.deepEqual(pixels, [1254, 1254], 'Matched family canvases')
      files[relative] = { sha256: hash(bytes), pixels }
      await save(`assets/branding/panepilot-${variant}.svg`, svgWrapper(bytes, pixels[0], variant))
    }
    for (const relative of ['assets/branding/panepilot-mark.svg', 'assets/branding/variant-prompts.md', 'assets/branding/color-match.json', 'assets/branding/sources/glass-completion.png', 'scripts/match-icon-glass.mjs', 'scripts/icon-transparency.mjs']) {
      files[relative] = { sha256: hash(await readFile(join(root, relative))) }
    }
    await app.whenReady()
    window = new BrowserWindow({ width: 1024, height: 1024, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !['data:', 'about:'].includes(new URL(details.url).protocol) }))
    await window.loadURL('data:text/html,<meta charset="utf-8">')
    const data = 'data:image/png;base64,' + transparentArtwork.toString('base64')
    const referenceData = 'data:image/png;base64,' + (await readFile(join(root, referencePath))).toString('base64')
    const colorProof = JSON.parse(await readFile(join(root, 'assets/branding/color-match.json'), 'utf8'))
    // Independent browser decoding also checks that the copied colors really match
    // on screen, rather than relying solely on our lossless PNG decoder.
    const decodedMatch = await window.webContents.executeJavaScript(`(async () => {
      const decode=async(src)=>{const image=new Image();image.src=src;await image.decode();
        const canvas=document.createElement('canvas');canvas.width=canvas.height=1254;
        const context=canvas.getContext('2d');context.drawImage(image,0,0);
        return context.getImageData(0,0,1254,1254).data;};
      const [reference,master]=await Promise.all([decode(${JSON.stringify(referenceData)}),decode(${JSON.stringify(data)})]);
      let maxDifference=0,samples=0;
      for(const {rectangle:[x0,y0,x1,y1]} of ${JSON.stringify(colorProof.pixelProof.patches)}) {
        for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)for(let c=0;c<4;c++){
          const i=(y*1254+x)*4+c;maxDifference=Math.max(maxDifference,Math.abs(reference[i]-master[i]));samples++;
        }
      }
      return {maxDifference,samples};
    })()`)
    assert.equal(decodedMatch.maxDifference, 0, 'Browser-decoded glass colors match the hybrid exactly')
    assert.ok(decodedMatch.samples > 100_000)
    console.log(`Browser-decoded color match: ${decodedMatch.samples} channel samples, zero difference.`)
    const render = async (size) => {
      const result = await window.webContents.executeJavaScript(`(async () => {
        const image = new Image(); image.src = ${JSON.stringify(data)}; await image.decode();
        if(image.naturalWidth!==1254||image.naturalHeight!==1254)throw new Error('Unexpected master dimensions');
        const canvas=document.createElement('canvas'); canvas.width=canvas.height=${size};
        const context=canvas.getContext('2d'); context.imageSmoothingQuality='high';
        context.drawImage(image,0,0,${size},${size});
        const rgba=context.getImageData(0,0,${size},${size}).data;
        const alpha=(x,y)=>rgba[(y*${size}+x)*4+3];
        return {png:canvas.toDataURL('image/png').split(',')[1],corners:[alpha(0,0),alpha(${size - 1},0),alpha(0,${size - 1}),alpha(${size - 1},${size - 1})]};
      })()`)
      assert.deepEqual(result.corners, [0, 0, 0, 0], 'The outer icon backdrop must remain transparent at every size')
      return Buffer.from(result.png, 'base64')
    }
    const main = await render(1024)
    const ui = await render(128)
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
      version: 5, defaultVariant: 'glass', canvas: [1024, 1024],
      source: { path: sourcePath, sha256: shippingSourceSha256, pixels: [1254, 1254] },
      originalReference: { path: referencePath, sha256: originalReferenceSha256, pixels: [1254, 1254] },
      colorMatchProof: 'assets/branding/color-match.json',
      transformation: 'exterior-alpha-mask-then-uniform-resize', transparentOuterPadding: true, matteSettings,
      generatorSha256: hash(await readFile(script)), files
    }, null, 2) + '\n')
    await check()
    const previewPath = process.argv.find((argument) => argument.startsWith('--preview='))?.slice('--preview='.length)
    if (previewPath) {
      const preview = await window.webContents.executeJavaScript(`(async () => {
        const image=new Image();image.src=${JSON.stringify(data)};await image.decode();
        const canvas=document.createElement('canvas');canvas.width=1536;canvas.height=552;
        const context=canvas.getContext('2d');
        for(let panel=0;panel<3;panel++){
          context.fillStyle=['#ffffff','#20242b','#dddddd'][panel];context.fillRect(panel*512,0,512,552);
          if(panel===2)for(let y=0;y<552;y+=24)for(let x=0;x<512;x+=24){
            if((x/24+y/24)%2===0){context.fillStyle='#ffffff';context.fillRect(1024+x,y,24,24);}
          }
          context.drawImage(image,panel*512,0,512,512);
          context.fillStyle=panel===1?'#ffffff':'#20242b';context.font='16px sans-serif';
          context.fillText(['Light background','Dark background','Transparency checkerboard'][panel],panel*512+24,536);
        }
        return canvas.toDataURL('image/png').split(',')[1];
      })()`)
      const destination = resolve(root, previewPath)
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, Buffer.from(preview, 'base64'))
    }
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
      const child = spawn(electron, [script, `--profile=${profile}`, ...process.argv.slice(2)], { env, stdio: 'inherit' })
      const timeout = setTimeout(() => { child.kill(); reject(new Error('Icon export timed out.')) }, 60_000)
      child.once('error', (error) => { clearTimeout(timeout); reject(error) })
      child.once('exit', (code) => { clearTimeout(timeout); done(code ?? 1) })
    })
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
