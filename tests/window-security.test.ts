import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { appDocument, isAppDocumentUrl, isTrustedIpcSender } from '../src/main/window-security'

const rendererFile = '/Applications/PanePilot.app/Contents/Resources/app.asar/out/renderer/index.html'
const packaged = appDocument(rendererFile)
const development = appDocument(rendererFile, 'http://localhost:5173/')

describe('application document identity', () => {
  it('accepts only the bundled renderer file, ignoring query and fragment', () => {
    const url = pathToFileURL(rendererFile).href
    expect(isAppDocumentUrl(packaged, url)).toBe(true)
    expect(isAppDocumentUrl(packaged, `${url}#section`)).toBe(true)
    expect(isAppDocumentUrl(packaged, `${url}?reload=1`)).toBe(true)
    expect(isAppDocumentUrl(packaged, 'file://localhost/Applications/PanePilot.app/Contents/Resources/app.asar/out/renderer/index.html')).toBe(true)
  })

  it('rejects other files, schemes, hosts and malformed values', () => {
    for (const url of [
      'file:///Applications/PanePilot.app/Contents/Resources/app.asar/out/renderer/other.html',
      'file:///Users/someone/Downloads/dropped.html',
      'file:///Applications/PanePilot.app/Contents/Resources/app.asar/out/renderer/index.html/extra',
      'file://attacker.example/Applications/PanePilot.app/Contents/Resources/app.asar/out/renderer/index.html',
      'https://attacker.example/landing.html',
      'http://localhost:5173/',
      'panepilot-preview://0f0e/index.html',
      'data:text/html,<script>1</script>',
      'about:blank',
      'javascript:void 0',
      'not a url',
      ''
    ]) expect(isAppDocumentUrl(packaged, url), url).toBe(false)
    expect(isAppDocumentUrl(packaged, null)).toBe(false)
    expect(isAppDocumentUrl(packaged, undefined)).toBe(false)
  })

  it('matches install paths that need escaping however the URL was encoded', () => {
    const spaced = '/Users/someone/My Apps/Pané #1/out/renderer/index.html'
    expect(isAppDocumentUrl(appDocument(spaced), pathToFileURL(spaced).href)).toBe(true)
    expect(isAppDocumentUrl(appDocument(spaced), 'file:///Users/someone/My%20Apps/Pan%C3%A9%20%231/out/renderer/index.html')).toBe(true)
    expect(isAppDocumentUrl(appDocument(spaced), 'file:///Users/someone/My%20Apps/Other/out/renderer/index.html')).toBe(false)
    // Chromium keeps a literal percent sign that Node's file URL parser rejects.
    const percent = '/Users/someone/100%/out/renderer/index.html'
    expect(isAppDocumentUrl(appDocument(percent), pathToFileURL(percent).href)).toBe(true)
    expect(isAppDocumentUrl(appDocument(percent), 'file:///Users/someone/100%/out/renderer/index.html')).toBe(true)
    expect(isAppDocumentUrl(appDocument(percent), 'file:///Users/someone/99%/out/renderer/index.html')).toBe(false)
  })

  it('limits development to the dev server origin', () => {
    expect(isAppDocumentUrl(development, 'http://localhost:5173/')).toBe(true)
    expect(isAppDocumentUrl(development, 'http://localhost:5173/index.html?t=1#x')).toBe(true)
    expect(isAppDocumentUrl(development, 'http://localhost:5174/')).toBe(false)
    expect(isAppDocumentUrl(development, 'https://localhost:5173/')).toBe(false)
    expect(isAppDocumentUrl(development, 'http://localhost.attacker.example:5173/')).toBe(false)
    expect(isAppDocumentUrl(development, pathToFileURL(rendererFile).href)).toBe(false)
  })
})

describe('IPC sender trust', () => {
  const appUrl = pathToFileURL(rendererFile).href
  const window = (url: string) => {
    const mainFrame = { url }
    return { contents: { mainFrame }, mainFrame }
  }

  it('trusts the main frame of the main window while it shows the application', () => {
    const { contents, mainFrame } = window(appUrl)
    expect(isTrustedIpcSender(packaged, contents, { sender: contents, senderFrame: mainFrame })).toBe(true)
  })

  it('rejects a foreign document that reached the main frame', () => {
    const { contents, mainFrame } = window('https://attacker.example/landing.html')
    expect(isTrustedIpcSender(packaged, contents, { sender: contents, senderFrame: mainFrame })).toBe(false)
  })

  it('rejects subframes, other windows, destroyed frames and a closed main window', () => {
    const { contents, mainFrame } = window(appUrl)
    const other = window(appUrl)
    expect(isTrustedIpcSender(packaged, contents, { sender: contents, senderFrame: { url: appUrl } })).toBe(false)
    expect(isTrustedIpcSender(packaged, contents, { sender: other.contents, senderFrame: other.mainFrame })).toBe(false)
    expect(isTrustedIpcSender(packaged, contents, { sender: contents, senderFrame: null })).toBe(false)
    expect(isTrustedIpcSender(packaged, undefined, { sender: contents, senderFrame: mainFrame })).toBe(false)
    expect(isTrustedIpcSender(packaged, null, { sender: contents, senderFrame: mainFrame })).toBe(false)
  })
})
