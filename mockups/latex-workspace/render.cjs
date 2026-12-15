// Run with node_modules/.bin/electron mockups/latex-workspace/render.cjs
const { app, BrowserWindow } = require('electron')
const { join } = require('node:path')
const { writeFileSync } = require('node:fs')
const assert = require('node:assert/strict')
const names = ['01-quiet-desk', '02-proof-split', '03-focus', '04-review']
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1512, height: 966, show: false, frame: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, partition: 'latex-mockups' } })
  const run = code => win.webContents.executeJavaScript(code)
  const settle = () => new Promise(done => setTimeout(done, 240))
  await win.loadFile(join(__dirname, 'index.html'), { query: { capture:'1' } })
  await run('document.fonts.ready')
  for (const [i, name] of names.entries()) {
    await run(`document.querySelector('[data-view="${i+1}"]').click()`)
    await settle()
    assert.equal(await run('document.querySelectorAll(".line").length'), 32)
    const page = await win.webContents.capturePage()
    writeFileSync(join(__dirname,name+'.png'), page.toPNG())
    console.log(name,page.getSize())
  }
  await run('document.body.classList.remove("capture")')
  for (const width of [1280,1024,390]) {
    win.setContentSize(width,800)
    await settle()
    for (let n=1;n<=4;n++) {
      await run(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"${n}"}))`)
      assert.equal(await run('screenEl.className'), 'v'+n)
      const overflow=await run(`Array.from(document.querySelectorAll('.sourcebar,.scroller,.inspector>header,.proof>header,#gallery,.changes>header'))
        .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth])`)
      assert.deepEqual(overflow, [], `Check ${n} at ${width}: ${JSON.stringify(overflow)}`)
    }
  }
  await run('document.querySelector(".changes [data-tool=comments]").click()')
  assert.equal(await run('document.querySelectorAll(".note").length'), 2)
  await run('document.querySelector(".changes [data-tool=hide]").click()')
  assert.equal(await run('!!document.querySelector(".review")'),false)
  await run('document.querySelector(".sourcebar [data-tool=review]").click()')
  assert.equal(await run('!!document.querySelector(".review")'),true)
  await run('document.querySelector("#gallery [data-tool=keys]").click()')
  assert.equal(await run('keys.open'),true)
  win.destroy()
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })
