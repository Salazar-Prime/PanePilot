// Real launcher and modal shortcuts with captured synthetic start requests.
// No provider, user workspace, tmux server or SSH connection is accessed.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url)
const root = resolve(dirname(script), '..')
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
if (!process.versions.electron) {
  const temp = await mkdtemp(join(root, '.terminal-launcher-ui-'))
  try {
    await writeFile(join(temp, 'fixture.tsx'), fixture())
    const css = await readFile(join(root, 'src/renderer/src/styles.css'), 'utf8')
    await writeFile(join(temp, 'index.html'), `<html><head><meta charset="UTF-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/fixture.tsx"></script></body></html>`)
    const { build } = await import('vite')
    await build({ configFile: false, root: temp, base: './', logLevel: 'warn',
      define: { 'process.env.NODE_ENV': '"production"' }, esbuild: { jsx: 'automatic' },
      build: { outDir: join(temp, 'dist') } })
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    process.exitCode = await new Promise((done, reject) => {
      const child = spawn(createRequire(import.meta.url)('electron'), [script, temp], { env, stdio: 'inherit' })
      const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(Error('Terminal launcher fixture timed out')) }, 45_000)
      child.once('error', (error) => { clearTimeout(timeout); reject(error) })
      child.once('exit', (code) => { clearTimeout(timeout); done(code ?? 1) })
    })
  } finally { await rm(temp, { recursive: true, force: true }) }
} else {
  const { app, BrowserWindow } = await import('electron')
  const temp = process.argv[2]
  app.setPath('userData', join(temp, 'profile')); app.setPath('sessionData', join(temp, 'session'))
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
  void app.whenReady().then(async () => {
    const window = new BrowserWindow({ width: 960, height: 820, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    const errors = []
    window.webContents.on('console-message', (event) => { if (event.level === 'error') errors.push(event.message) })
    const evaluate = (code) => window.webContents.executeJavaScript(`{\n${code}\n}`)
    const wait = async (condition) => {
      for (let attempt = 0; attempt < 200; attempt++) { if (await evaluate(condition)) return; await delay(20) }
      throw Error(`Launcher fixture did not settle: ${condition}`)
    }
    const key = (digit, ctrl = false) => evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(digit)},code:${JSON.stringify(digit === 'Enter' ? 'Enter' : `Digit${digit}`)},metaKey:${!ctrl},ctrlKey:${ctrl},bubbles:true,cancelable:true}))`)
    const field = '.launcher-thread-row input'
    const type = (selector, value) => evaluate(`(() => {const input=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    try {
      await window.loadFile(join(temp, 'dist/index.html'))
      await wait('document.activeElement===document.querySelector(".launcher-name-row input")')
      assert.equal(await evaluate('document.querySelector(".launcher-thread-row label span").textContent'), 'Codex thread ID')
      const codexId = '01975d42-5c29-7000-8b5c-95c32b24b84b'
      const claudeId = 'c216c634-00cf-4f27-924f-3afd54de0314'
      await type(field, codexId)
      await key('4')
      await wait('document.querySelector("[data-profile=claude]").getAttribute("aria-pressed")==="true"')
      assert.equal(await evaluate('document.querySelector(".launcher-thread-row label span").textContent'), 'Claude session ID')
      assert.equal(await evaluate(`document.querySelector('${field}').value`), '', 'Codex ID must not leak into Claude.')
      assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".modal-shortcut-hint"),n=>n.textContent)'), ['1', '2', '3', '4', '5', '6'])
      await key('5'); await wait(`document.activeElement===document.querySelector('${field}')`)
      await type(field, ` ${claudeId} `)
      await key('6'); assert.equal(await evaluate('document.querySelector(".launcher-danger-row input").checked'), false)
      await key('3'); await wait(`document.querySelector('${field}').value===${JSON.stringify(codexId)}`)
      await key('2'); await wait('!document.querySelector(".launcher-thread-row") && !document.querySelector(".launcher-danger-row")')
      await key('4'); await wait(`document.querySelector('${field}').value===${JSON.stringify(` ${claudeId} `)}`)
      await type('.launcher-name-row input', 'Existing Claude conversation')
      if (process.env.PANEPILOT_UI_SCREENSHOT) await writeFile(process.env.PANEPILOT_UI_SCREENSHOT, (await window.webContents.capturePage()).toPNG())

      // First launch fails: retain exact input and allow correction/retry.
      await evaluate('window.fixture.fail=true')
      await key('Enter')
      await wait('!!document.querySelector(".form-error")')
      assert.equal(await evaluate(`document.querySelector('${field}').value`), ` ${claudeId} `)
      assert.deepEqual(await evaluate('window.fixture.requests[0]'), {
        projectId: 'fixture-project', name: 'Existing Claude conversation', profile: 'claude',
        claudeSessionId: claudeId, dangerousMode: false
      })
      await evaluate('window.fixture.fail=false;window.fixture.hold=true')
      await key('Enter', true)
      await wait('!!window.fixture.finish && document.querySelector("button[type=submit]").disabled')
      await key('Enter'); await key('Enter', true)
      assert.equal(await evaluate('window.fixture.requests.length'), 2, 'Repeated submit must not launch twice.')
      await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))')
      assert.equal(await evaluate('!!document.querySelector(".launcher-modal")'), true, 'Busy Escape does not close the launcher.')
      await evaluate('window.fixture.finish()'); await wait('!document.querySelector(".launcher-modal")')

      // Fresh Claude and shell submissions never carry either hidden ID draft.
      await evaluate('window.fixture.hold=false;document.getElementById("open").click()')
      await wait('!!document.querySelector(".launcher-modal")')
      await key('4'); await wait('document.querySelector(".launcher-thread-row label span").textContent==="Claude session ID"')
      await key('Enter'); await wait('!document.querySelector(".launcher-modal")')
      assert.deepEqual(await evaluate('window.fixture.requests[2]'), { projectId: 'fixture-project', profile: 'claude', dangerousMode: true })
      await evaluate('document.getElementById("open").click()'); await wait('!!document.querySelector(".launcher-modal")')
      await type(field, codexId); await key('4'); await type(field, claudeId); await key('2')
      await wait('!document.querySelector(".launcher-thread-row")')
      await key('Enter'); await wait('!document.querySelector(".launcher-modal")')
      assert.deepEqual(await evaluate('window.fixture.requests[3]'), { projectId: 'fixture-project', profile: 'shell', dangerousMode: false })
      assert.deepEqual(errors, [])
      process.stdout.write('Terminal launcher UI passed: Claude session field, independent provider drafts, shortcut order/focus, trimmed exact ID payload, YOLO choice, fresh/shell isolation, failure retention, retry and duplicate-submit guard.\n')
      window.destroy(); app.exit(0)
    } catch (cause) {
      process.stderr.write(`${cause.stack ?? cause}\n`)
      window.destroy(); app.exit(1)
    }
  })
}

function fixture() {
  return `import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{TerminalLauncher}from'../src/renderer/src/components/TerminalLauncher';
    window.fixture={requests:[],fail:false,hold:false};
    function Fixture(){const[open,setOpen]=useState(true);return <><button id="open" onClick={()=>setOpen(true)}>New terminal</button>{open&&<TerminalLauncher projectId="fixture-project" onClose={()=>setOpen(false)} onStart={async input=>{window.fixture.requests.push(JSON.parse(JSON.stringify(input)));if(window.fixture.fail)throw Error('Fixture launch failed');if(window.fixture.hold)await new Promise(resolve=>window.fixture.finish=resolve)}}/>}</>}
    createRoot(document.getElementById('root')).render(<Fixture/>);`
}
