import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
const delay = ms => new Promise(done => setTimeout(done, ms))

export async function remoteBrowserWorkflow({ api, evaluate, waitFor, clickText, setPaletteQuery, remote, mainWindow, electron, temp, registeredHandlers, browsers }) {
  await waitFor('document.querySelector(".sidebar-brand .brand-mark img")?.naturalWidth>0')
  const local = (await api('projects.list()')).find(item => item.connectionId === 'local' && item.type === 'terminal')
    ?? await api(`projects.create(${JSON.stringify({ name: 'Local browser fixture', connectionId: 'local', folder: join(temp, 'projects', 'terminal'), type: 'terminal' })})`)
  const project = await api(`projects.create(${JSON.stringify({ name: 'Remote browser fixture', connectionId: remote.id, folder: '/fixture/remote', type: 'terminal' })})`)
  mainWindow.webContents.reload()
  await clickText('.project-row .sidebar-row-main', local.name)
  const rightClick = async selector => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:90,clientY:105}))`)
    await waitFor('!!document.querySelector(".context-menu")')
  }
  const searchPalette = async () => {
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"k",metaKey:true,bubbles:true,cancelable:true}))')
    await waitFor('!!document.querySelector(".command-palette input")')
    await setPaletteQuery('explore remote files')
    await waitFor('document.querySelector(".command-palette input").value==="explore remote files"')
  }
  const dismiss = async () => {
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))')
    await waitFor('!document.querySelector(".command-palette, .context-menu")')
  }
  const nextBrowser = async () => {
    for (let attempt = 0; attempt < 150 && !browsers.length; attempt++) await delay(20)
    assert.equal(browsers.length, 1)
    return browsers.shift()
  }

  await rightClick('[data-sidebar-connection-id="local"] .connection-heading')
  assert.equal(await evaluate('document.querySelector(".context-menu").textContent.includes("Explore remote files")'), false)
  await dismiss()
  await rightClick(`[data-sidebar-connection-id="${remote.id}"] .connection-heading`)
  await clickText('.context-menu button span', 'Explore remote files…')
  const home = await nextBrowser()
  try {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await home.webContents.executeJavaScript('!!document.querySelector(".rb-file-row")')) break
      await delay(20)
    }
    const context = await home.webContents.executeJavaScript('window.remoteBrowser.context()')
    assert.equal(context.connectionId, remote.id)
    assert.equal(context.projectName, null)
    assert.equal(context.initialPath, '~')
    assert.equal(await home.webContents.executeJavaScript('!!document.querySelector(".rb-file-row")'), true)
    assert.equal(await evaluate('document.querySelector(".project-identity strong").textContent'), local.name)
  } finally { home.destroy() }

  // An SSH project in the other pane must not add any browser commands.
  await rightClick(`[data-sidebar-project-id="${project.id}"] .project-row`)
  await clickText('.context-menu button span', 'Open in split pane')
  await waitFor('document.querySelectorAll(".workspace-pane[aria-hidden=false]").length===1')
  await evaluate(`document.querySelector('.workspace-pane').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`)
  await searchPalette()
  assert.equal(await evaluate('!!document.querySelector(".command-empty")'), true)
  await dismiss()
  await evaluate(`document.querySelector('.workspace-pane[aria-hidden=false]').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`)
  await searchPalette()
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".command-copy strong"), item => item.textContent)'), ['Explore remote files…'])
  await clickText('.command-copy strong', 'Explore remote files…')
  const browser = await nextBrowser()
  const run = code => browser.webContents.executeJavaScript(code, true).catch(error => { throw new Error(`${code}\n${error.message}`) })
  const until = async code => {
    for (let attempt = 0; attempt < 300; attempt++) { if (await run(code)) return; await delay(20) }
    throw new Error(`Remote browser did not settle: ${code}\n${await run('document.body.innerText')}`)
  }
  const choose = async (name, twice = false) => {
    const row = `Array.from(document.querySelectorAll('.rb-file-row')).find(row=>row.querySelector('.rb-entry-name > span')?.textContent===${JSON.stringify(name)})`
    await until(`!!(${row}) && document.querySelector('.rb-file-list').getAttribute('aria-busy')==='false'`)
    await run(`${row}.${twice ? "dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))" : 'click()'}`)
  }
  await until(`document.querySelector('[aria-label="Remote path"]')?.value==='/fixture/remote' && document.querySelector('.rb-file-row')`)
  assert.equal(await run('typeof window.projectConsole'), 'undefined', 'The sandboxed browser has no application mutation bridge.')
  assert.equal(await run('typeof require'), 'undefined')
  assert.equal(await run('typeof process'), 'undefined')
  assert.equal(browser.webContents.getLastWebPreferences().sandbox, true)
  assert.equal((await run('window.remoteBrowser.context()')).projectName, project.name)
  const childEvent = { sender: browser.webContents, senderFrame: browser.webContents.mainFrame }
  const mainEvent = { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame }
  for (const channel of ['terminals:start', 'projects:delete', 'files:save', 'remote-browser:open']) {
    assert.throws(() => registeredHandlers.get(channel)(childEvent), /own window/, `${channel} is main-only`)
  }
  assert.throws(() => registeredHandlers.get('remote-browser:context')(mainEvent), /own window/)
  assert.throws(() => registeredHandlers.get('remote-browser:upload')(mainEvent, '/fixture/remote', []), /own window/)
  const change = registeredHandlers.get('remote-browser:change-file')
  assert.throws(() => change(mainEvent, {}), /own window/)
  await assert.rejects(change(childEvent, { action: 'delete', path: '/fixture/remote/README.md', revision: 'stale' }), /regular file/)
  await assert.rejects(change(childEvent, { action: 'delete', path: '/elsewhere/README.md', revision: 'fixture-README.md' }), /regular file/)
  const localDraft = join(temp, 'projects/terminal/draft.txt')
  await assert.rejects(registeredHandlers.get('remote-browser:upload')(childEvent, '/fixture/remote/child', [localDraft]), /destination folder/)
  assert.match(await run(`window.remoteBrowser.upload('/fixture/remote', [new File(['x'], 'fake.txt')]).then(()=>'', e=>e.message)`), /saved on this computer/)
  assert.throws(() => registeredHandlers.get('remote-browser:unlock-sudo')(mainEvent, '/fixture/protected', 'unused'), /own window/)
  assert.throws(() => registeredHandlers.get('remote-browser:context')({ ...childEvent, senderFrame: { url: browser.webContents.getURL() } }), /own window/)

  await choose('README.md')
  await until('document.querySelector(".markdown-body h1")?.textContent.includes("Remote project") && document.querySelector(".markdown-body img")?.naturalWidth===16')
  assert.equal(await run('window.remoteInjected'), undefined)
  assert.equal(await run('document.querySelectorAll(".markdown-body script").length'), 0)
  assert.equal(await run('window.remoteBrowser.transfers().then(items=>items.length)'), 0, 'Previewing does not save a download.')
  if (process.env.PANEPILOT_REMOTE_BROWSER_SCREENSHOT) await writeFile(join(temp, 'remote-browser.png'), (await browser.webContents.capturePage()).toPNG())
  const fileAction = async (name, label) => {
    await until('!document.querySelector(".rb-upload-button").disabled')
    await run(`Array.from(document.querySelectorAll('.rb-entry-name > span')).find(item=>item.textContent===${JSON.stringify(name)})
      .dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:180,clientY:310}))`)
    await until('document.querySelectorAll(".context-menu button").length===3')
    await run(`Array.from(document.querySelectorAll('.context-menu button')).find(item=>item.textContent===${JSON.stringify(label)}).click()`)
  }
  await fileAction('README.md', 'Duplicate…')
  await until('document.activeElement?.id==="rb-file-name" && document.activeElement.value==="README copy.md"')
  if (process.env.PANEPILOT_NAME_DIALOG_SCREENSHOT) {
    await delay(100)
    await writeFile(join(temp, 'name-dialog.png'), (await browser.webContents.capturePage()).toPNG())
  }
  await run('document.querySelector(".rb-name-submit").click()')
  await choose('README copy.md')
  await until('document.querySelector(".markdown-body h1")?.textContent.includes("Remote project")')
  await fileAction('README copy.md', 'Rename…')
  await until('document.activeElement?.id==="rb-file-name" && document.activeElement.selectionEnd===11')
  await run(`{const input=document.querySelector('#rb-file-name');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Renamed.md');input.dispatchEvent(new Event('input',{bubbles:true}))}`)
  await until('!document.querySelector(".rb-name-submit").disabled')
  await run('document.querySelector(".rb-name-submit").click()')
  await until('document.querySelector(".rb-preview-heading strong").textContent==="Renamed.md" && !!document.querySelector(".markdown-body")')
  const showMessage = electron.dialog.showMessageBox
  let prompts = 0
  try {
    electron.dialog.showMessageBox = async (owner, options) => {
      assert.equal(owner, browser)
      assert.equal(options.defaultId, 0)
      assert.equal(options.cancelId, 0)
      assert.match(options.detail, /fixture-ssh/)
      assert.ok(options.detail.includes('/fixture/remote/Renamed.md'))
      return { response: prompts++ }
    }
    await fileAction('Renamed.md', 'Delete…')
    await until('!document.querySelector(".rb-upload-button").disabled')
    assert.equal(await readFile(join(temp, 'remote-copy-state'), 'utf8'), 'Renamed.md')
    await fileAction('Renamed.md', 'Delete…')
    await until('!document.querySelector(".rb-file-list").textContent.includes("Renamed.md") && !document.querySelector(".markdown-body")')
    assert.equal(prompts, 2)
    assert.equal(await readFile(join(temp, 'remote-copy-state'), 'utf8'), '')
  } finally { electron.dialog.showMessageBox = showMessage }
  await choose('README.md')
  await until('!!document.querySelector(".markdown-body a")')
  await run(`Array.from(document.querySelectorAll('.markdown-body a')).find(link=>link.textContent==='Read the guide').click()`)
  await until('document.querySelector(".markdown-body")?.textContent.includes("REMOTE_GUIDE_OK")')
  await choose('slow.txt'); await choose('README.md')
  await until('document.querySelector(".markdown-body h1")?.textContent.includes("Remote project")')
  await delay(500)
  assert.equal(await run('document.querySelector(".rb-preview-heading strong").textContent'), 'README.md', 'Late preview cannot steal selection.')

  await run(`document.querySelector('.rb-preview-actions [aria-pressed]').click()`)
  await until(`document.querySelector('.rb-source .hljs-section')?.textContent.includes('Remote project')`)
  assert.equal(await run(`document.querySelector('.rb-preview-heading span').textContent`), 'Markdown source')
  await run(`document.querySelector('.rb-preview-actions [aria-pressed]').click()`)
  await until('!!document.querySelector(".markdown-body h1")')

  await choose('report.py')
  await until('!!document.querySelector(".rb-source .hljs-keyword")')
  assert.equal(await run(`document.querySelector('.rb-preview-heading span').textContent`), 'Python source')
  assert.equal(await run(`document.querySelector('.rb-source').textContent.includes('import Path\\r\\n\\r\\ndef')`), true)
  assert.equal(await run(`new Set(['keyword','string','number','comment'].map(token =>
    getComputedStyle(document.querySelector('.rb-source .hljs-' + token)).color)).size`), 4)
  if (process.env.PANEPILOT_SOURCE_SCREENSHOT) await writeFile(join(temp, 'source.png'), (await browser.webContents.capturePage()).toPNG())
  await choose('index.html')
  await until(`document.querySelector('.rb-source .hljs-name')?.textContent==='script'`)
  assert.equal(await run(`document.querySelector('.rb-source').textContent`), '<script>window.remoteInjected=true</script><img src="missing">\n')
  assert.equal(await run(`Boolean(document.querySelector('.rb-source script, .rb-source img') || window.remoteInjected)`), false)
  await choose('notes.tex')
  await until(`document.querySelector('.rb-source .hljs-comment')?.textContent==='% Source only'`)
  await choose('raw.unknown')
  await until(`document.querySelector('.rb-source')?.textContent==='<strong>Plain text</strong>'`)
  assert.equal(await run(`document.querySelectorAll('.rb-source code *').length`), 0)
  assert.equal(await run('window.remoteBrowser.transfers().then(items=>items.length)'), 0)

  await choose('paper.pdf')
  await until('document.querySelectorAll("[data-pdf-page]").length>=3 && document.querySelector("[data-pdf-page] canvas")?.width>100')
  const pdfSnapshot = await run(`window.remoteBrowser.getPdfSnapshot('/fixture/remote/paper.pdf')`)
  await run(`window.remoteBrowser.releasePdfSnapshot(${JSON.stringify(pdfSnapshot.snapshotId)})`)
  await choose('child', true)
  await until(`document.querySelector('[aria-label="Remote path"]').value==='/fixture/remote/child'`)
  await choose('..', true)
  await until(`document.querySelector('[aria-label="Remote path"]').value==='/fixture/remote'`)
  await run(`document.querySelector('[title="Show hidden files"] input').click()`)
  await until(`document.querySelector('.rb-file-list').textContent.includes('.hidden')`)
  await choose('many', true)
  await until('document.querySelector(".rb-list-summary").textContent.includes("Listing limited")')
  assert.ok(await run('document.querySelectorAll(".rb-file-row").length < 70'), 'Large folders are virtualized.')
  await run(`document.querySelector('.rb-file-list').scrollTop=100000`)
  await until('document.querySelector(".rb-file-list").textContent.includes("file-29")')
  await run(`document.querySelector('[aria-label="Back"]').click()`)
  await until(`document.querySelector('[aria-label="Remote path"]').value==='/fixture/remote'`)
  await choose('README.md')
  await until('!!document.querySelector(".markdown-body")')
  const before = await run('document.querySelector(".rb-explorer").getBoundingClientRect().width')
  await run(`document.querySelector('.rb-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))`)
  assert.ok(await run('document.querySelector(".rb-explorer").getBoundingClientRect().width') > before)
  browser.setSize(800, 540)
  await delay(100)
  assert.equal(await run('document.documentElement.scrollWidth<=window.innerWidth'), true, 'Compact layout stays within the window.')
  browser.setSize(1180, 790)

  const originalDialog = electron.dialog.showSaveDialog
  const destination = join(temp, 'browser-download.md')
  let slowDestination
  try {
    electron.dialog.showSaveDialog = async (owner, options) => {
      assert.equal(owner, browser)
      assert.ok(options.defaultPath.endsWith('README.md'))
      return { canceled: false, filePath: destination }
    }
    await run(`document.querySelector('.rb-download-button').click()`)
    await until('document.querySelector(".rb-transfer-complete")?.textContent.includes("README.md")')
    assert.equal(await readFile(destination, 'utf8'), 'REMOTE_DOWNLOAD_OK')
    electron.dialog.showSaveDialog = async () => ({ canceled: true })
    await run(`window.remoteBrowser.download('/fixture/remote/README.md')`)
    assert.equal((await run('window.remoteBrowser.transfers()')).length, 1)
    slowDestination = join(temp, 'cancelled-download.txt')
    electron.dialog.showSaveDialog = async () => ({ canceled: false, filePath: slowDestination })
    await run(`window.remoteBrowser.download('/fixture/remote/slow.txt')`)
    await until('document.querySelector(".rb-transfer-downloading")?.textContent.includes("slow.txt")')
    const transfer = (await run('window.remoteBrowser.transfers()')).find(item => item.state === 'downloading')
    await run(`window.remoteBrowser.cancelTransfer(${JSON.stringify(transfer.id)})`)
    await until('!!document.querySelector(".rb-transfer-cancelled")')
    assert.equal((await readdir(temp)).some(name => name.endsWith('.panepilot-download') || name === 'cancelled-download.txt'), false)

    // A real disk-backed File must cross the sandboxed preload, not a path string.
    const cdp = browser.webContents.debugger
    cdp.attach('1.3')
    try {
      const setFile = async (selector, file) => {
        const { root } = await cdp.sendCommand('DOM.getDocument')
        const { nodeId } = await cdp.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector })
        await cdp.sendCommand('DOM.setFileInputFiles', { nodeId, files: [file] })
      }
      await run(`{ const picker=document.createElement('input'); picker.type='file'; picker.id='test-source'; picker.hidden=true; document.body.append(picker) }`)
      await setFile('#test-source', localDraft)
      const drag = type => run(`(() => {
        const data = new DataTransfer()
        data.items.add(document.getElementById('test-source').files[0])
        return document.querySelector('.rb-preview').dispatchEvent(new DragEvent('${type}', { dataTransfer:data, bubbles:true, cancelable:true }))
      })()`)
      assert.equal(await drag('dragenter'), false)
      assert.equal(await drag('dragover'), false)
      await until('document.querySelector(".rb-drop-target code")?.textContent==="/fixture/remote"')
      if (process.env.PANEPILOT_UPLOAD_SCREENSHOT) {
        await delay(100)
        await writeFile(join(temp, 'upload.png'), (await browser.webContents.capturePage()).toPNG())
      }
      assert.equal(await drag('drop'), false)
      await until('!document.querySelector(".rb-drop-target") && document.querySelector(".rb-transfer-complete")?.textContent.includes("Uploaded") && document.querySelector(".rb-file-list").textContent.includes("draft.txt")')
      assert.equal(await readFile(join(temp, 'uploaded.txt'), 'utf8'), 'Saved files source.\n')
      assert.equal(await run('document.querySelector(".rb-preview-heading strong").textContent'), 'README.md')
      assert.equal(await run('document.querySelector(".rb-transfer-complete").querySelector("button")'), null, 'No local Reveal action for uploads.')
      await run('document.getElementById("test-source").remove()')
      const slowUpload = join(temp, 'wait.txt')
      await writeFile(slowUpload, 'cancel upload')
      await setFile('.rb-navigation input[type=file]', slowUpload)
      await until('document.querySelector(".rb-transfer-uploading")?.textContent.includes("1 B / ")')
      await run('document.querySelector(".rb-transfer-uploading button").click()')
      await until('document.querySelector(".rb-transfer-cancelled")?.textContent.includes("wait.txt")')

      // Finishing in a previous folder must not jump the user back to it.
      const finishUpload = join(temp, 'finish.txt')
      await writeFile(finishUpload, 'finish in the background')
      await setFile('.rb-navigation input[type=file]', finishUpload)
      await until('document.querySelector(".rb-transfer-uploading")?.textContent.includes("1 B / ")')
      await choose('child', true)
      await until(`document.querySelector('[aria-label="Remote path"]').value==='/fixture/remote/child'`)
      await writeFile(join(temp, 'finish-upload'), '')
      await until('document.querySelector(".rb-transfer-complete")?.textContent.includes("finish.txt")')
      assert.equal(await run(`document.querySelector('[aria-label="Remote path"]').value`), '/fixture/remote/child')
      await assert.rejects(registeredHandlers.get('remote-browser:upload')(childEvent, '/fixture/remote', [localDraft]), /destination folder/)
    } finally { cdp.detach() }
    await run(`{const input=document.querySelector('[aria-label="Remote path"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'/fixture/protected');input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[aria-label="Go to path"]').click()}`)
    await until('!!document.querySelector(".rb-error-action")')
    await run('document.querySelector(".rb-error-action").click()')
    await until('document.querySelector(".rb-sudo-modal")?.open === true && document.activeElement?.type === "password"')
    if (process.env.PANEPILOT_REMOTE_SUDO_SCREENSHOT) {
      await writeFile(join(temp, 'remote-sudo.png'), (await browser.webContents.capturePage()).toPNG())
    }
    await run(`{const input=document.querySelector('.rb-sudo-modal input[type=password]');input.value='fixture-sudo-only';input.dispatchEvent(new Event('input',{bubbles:true}));input.form.requestSubmit()}`)
    await until('document.querySelector(".rb-sudo-scope")?.textContent.includes("/fixture/protected") && !document.querySelector(".rb-sudo-modal[open]")')
    await choose('protected.txt')
    await assert.rejects(change(childEvent, { action: 'delete', path: '/fixture/protected/protected.txt' }), /read-only/)
    assert.ok(await run('document.querySelector(".rb-upload-button").disabled'))
    await assert.rejects(registeredHandlers.get('remote-browser:upload')(childEvent, '/fixture/protected', [localDraft]), /read-only/)
    await until('document.querySelector(".rb-source")?.textContent==="ELEVATED_PREVIEW_OK"')
    assert.match(await run(`window.remoteBrowser.preview('/fixture/protected-sibling/secret').then(()=>'', e=>e.message)`), /outside/)
    const elevatedDestination = join(temp, 'sudo-downloaded.txt')
    electron.dialog.showSaveDialog = async () => ({ canceled: false, filePath: elevatedDestination })
    await run('document.querySelector(".rb-download-button").click()')
    await until('document.querySelector(".rb-transfer-complete")?.textContent.includes("protected.txt")')
    assert.equal(await readFile(elevatedDestination, 'utf8'), 'ELEVATED_DOWNLOAD_OK')
    const elevatedPdf = await run(`window.remoteBrowser.getPdfSnapshot('/fixture/protected/paper.pdf')`)
    assert.ok(elevatedPdf.dataBase64.startsWith('JVBERi0'))
    await run('document.querySelector(\'[aria-label="Lock sudo access"]\').click()')
    await until('!document.querySelector(".rb-sudo-scope") && !document.querySelector(".rb-source") && !document.querySelector(".rb-file-list")?.textContent.includes("protected.txt")')
    assert.match(await run(`window.remoteBrowser.acceptPdfSnapshot(${JSON.stringify(elevatedPdf.snapshotId)}).then(()=>'', e=>e.message)`), /no longer open/)
    assert.match(await run(`window.remoteBrowser.list('/fixture/protected',false).then(()=>'', e=>e.message)`), /permission denied/i)

    // Returning to an ordinary folder revokes the previous helper even through
    // direct IPC. Closing the child still cancels work without touching main.
    await run(`window.remoteBrowser.unlockSudo('/fixture/protected','fixture-sudo-only')`)
    await run(`window.remoteBrowser.list('/fixture/remote',false)`)
    await until('!document.querySelector(".rb-sudo-scope")')
    assert.match(await run(`window.remoteBrowser.list('/fixture/protected',false).then(()=>'', e=>e.message)`), /permission denied/i)
    electron.dialog.showSaveDialog = async () => ({ canceled: false, filePath: slowDestination })
    await run(`window.remoteBrowser.download('/fixture/remote/slow.txt')`)
    await until('!!document.querySelector(".rb-transfer-downloading")')
    browser.destroy()
    for (let attempt = 0; attempt < 200; attempt++) {
      if (!(await readdir(temp)).some(name => name.endsWith('.panepilot-download'))) break
      await delay(20)
    }
    assert.equal((await readdir(temp)).some(name => name.endsWith('.panepilot-download') || name === 'cancelled-download.txt'), false)
    assert.equal(mainWindow.isDestroyed(), false)
  } finally { electron.dialog.showSaveDialog = originalDialog; if (!browser.isDestroyed()) browser.destroy() }
}
