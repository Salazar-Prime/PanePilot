import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url), root = resolve(dirname(script), '..')
if (!process.versions.electron) {
  const { build } = await import('esbuild')
  const temp = await mkdtemp(join(tmpdir(), 'panepilot-action-popup-ui-'))
  try {
    await build({ stdin: { contents: fixture(), loader: 'tsx', resolveDir: root },
      bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
      alias: { '@shared': join(root, 'src/shared') }, define: { 'import.meta.env.DEV': 'false' },
      outfile: join(temp, 'fixture.js') })
    const css = await readFile(join(root, 'src/renderer/src/styles.css'), 'utf8')
    await writeFile(join(temp, 'index.html'), `<html><head><style>${css}
      html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}
      #workspace{flex:1;display:flex;min-height:0}#sidebar{width:240px;padding:30px 15px;background:#0e1016}
      #editor{flex:1;margin:25px;background:#090b10;color:#adb3c0;border:0}
      .status-bar{flex:0 0 26px;height:26px}.session-row{margin:6px 0}
    </style></head><body><div id="root"></div><script src="fixture.js"></script></body></html>`)
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const code = await new Promise((done, reject) => {
      const child = spawn(createRequire(import.meta.url)('electron'), [script, temp], { env, stdio: 'inherit' })
      child.once('error', reject); child.once('exit', done)
    })
    if (code !== 0) process.exitCode = 1
  } finally { await rm(temp, { recursive: true, force: true }) }
} else {
  const { app, BrowserWindow } = await import('electron')
  const temp = process.argv[2]
  app.setPath('userData', join(temp, 'profile'))
  setTimeout(() => app.exit(1), 45_000).unref()
  void app.whenReady().then(async () => {
    if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
    const window = new BrowserWindow({ width: 1100, height: 700, show: false,
      webPreferences: { backgroundThrottling: false, sandbox: true } })
    const evaluate = (code) => window.webContents.executeJavaScript(code)
    const pause = (ms) => new Promise((done) => setTimeout(done, ms))
    const waitFor = async (code) => { for (let i = 0; i < 100; i++) { if (await evaluate(code)) return; await pause(20) }; throw Error(`UI did not settle: ${code}`) }
    const trigger = `document.querySelector('[aria-label="Project tools"] button')`
    const popup = `document.querySelector('.last-action-popover')`
    const pill = `document.querySelector('.action-completion-pill')`
    const hover = async () => {
      window.webContents.sendInputEvent({ type: 'mouseMove', x: 400, y: 300 })
      await pause(30)
      const point = await evaluate(`(()=>{const r=${trigger}.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
      window.webContents.sendInputEvent({ type: 'mouseMove', ...point }); await waitFor(`!!${popup}`)
    }
    try {
      await window.loadFile(join(temp, 'index.html')); await waitFor(`!!${trigger}`)
      assert.equal(await evaluate(`!!${pill}`), false, 'Saved completed runs never trigger notifications')
      await evaluate(`document.querySelector('[data-status-filter="working"]').click()`)
      await waitFor(`!!document.getElementById('status-session-menu')`)
      const reference = await evaluate(`(()=>{const el=document.getElementById('status-session-menu'),s=getComputedStyle(el);return {background:s.backgroundColor,border:s.borderColor,radius:s.borderRadius,shadow:s.boxShadow,header:getComputedStyle(el.querySelector('header')).padding}})()`)
      const menu = "document.getElementById('status-session-menu')"
      const filter = id => `document.querySelector('[data-status-filter="${id}"]')`
      const clear = "document.querySelector('.status-session-clear')"
      const clearAll = "document.querySelector('.status-session-clear-all')"
      assert.equal(await evaluate(`!!(${clear} || ${clearAll})`), false, 'Working cannot be cleared')
      await evaluate(`${filter('needs-input')}.click()`)
      await waitFor(`${menu}?.getAttribute('aria-label') === 'Needs input'`)
      assert.equal(await evaluate(`!!(${clear} || ${clearAll})`), false, 'Questions cannot be dismissed')
      await evaluate(`${filter('attention')}.click()`)
      await waitFor(`!!${clearAll}`)
      assert.deepEqual(await evaluate('window.cleared'), [], 'Opening a list does not acknowledge it')
      if (process.env.PANEPILOT_STATUS_SCREENSHOT) {
        await pause(220)
        await writeFile(process.env.PANEPILOT_STATUS_SCREENSHOT, (await window.webContents.capturePage()).toPNG())
      }
      await evaluate(`${clear}.focus();${clear}.click()`)
      await waitFor(`${filter('attention')}.textContent.trim() === '1 response ready'`)
      assert.deepEqual(await evaluate('window.cleared'), ['ready'])
      assert.equal(await evaluate('document.activeElement.dataset.statusSession'), 'remote-ready')
      await evaluate('window.notifyAgain()')
      await waitFor(`${filter('attention')}.textContent.trim() === '2 responses ready'`)
      await evaluate(`${clearAll}.click()`)
      await waitFor(`!${menu} && !${filter('attention')}`)
      assert.equal(await evaluate('document.activeElement.dataset.statusFilter'), 'working')
      assert.deepEqual(await evaluate('window.cleared'), ['ready', 'ready', 'remote-ready'], 'Clear all only touches visible responses')
      await evaluate(`${filter('blocked')}.click()`)
      await waitFor(`!!${clearAll}`)
      await evaluate(`window.failClear='remote-blocked';${clearAll}.click()`)
      await waitFor(`!!${menu}?.querySelector('[role="alert"]') && ${filter('blocked')}.textContent.trim() === '1 blocked'`)
      await evaluate(`window.failClear=null;${clear}.click()`)
      await waitFor(`!${menu} && !${filter('blocked')}`)
      assert.deepEqual(await evaluate('window.cleared.slice(3)'), ['blocked', 'remote-blocked', 'remote-blocked'], 'Failed notifications remain available to retry')
      assert.deepEqual(await evaluate('window.selectedTerminals'), [], 'Clearing never navigates')
      await evaluate(`${filter('needs-input')}.click()`)
      await waitFor(`!!${menu}`)
      await evaluate(`document.querySelector('[data-status-session="input"]').click()`)
      assert.deepEqual(await evaluate('window.selectedTerminals'), ['input'], 'Row click still navigates')
      await waitFor(`!${menu}`)
      await evaluate(`document.getElementById('editor').focus()`)
      const height = await evaluate(`document.querySelector('.status-bar').getBoundingClientRect().height`)
      await hover()
      assert.equal(await evaluate(`${popup}.querySelector('.last-action-run strong').textContent`), 'Tests', 'Fallback honors saved manual action order')
      assert.equal(await evaluate(`${popup}.querySelector('[role="status"]').textContent`), 'First actionReady to run')
      assert.equal(await evaluate(`document.activeElement.id`), 'editor', 'Hover does not steal focus')
      assert.equal(await evaluate(`window.calls.length`), 0, 'Hover never executes commands')
      assert.deepEqual(await evaluate(`(()=>{const el=${popup},s=getComputedStyle(el);return {background:s.backgroundColor,border:s.borderColor,radius:s.borderRadius,shadow:s.boxShadow,header:getComputedStyle(el.querySelector('header')).padding}})()`), reference, 'Uses the same bottom-bar popup skin')
      assert.equal(await evaluate(`document.querySelector('.status-bar').getBoundingClientRect().height`), height)
      assert.equal(await evaluate(`${popup}.closest('.status-workspace-nav')===null`), true, 'Popup escapes footer clipping')
      const point = await evaluate(`(()=>{const r=${popup}.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
      window.webContents.sendInputEvent({ type: 'mouseMove', ...point }); await pause(220)
      assert.equal(await evaluate(`!!${popup}`), true, 'Hover bridge keeps Run reachable')

      await evaluate(`${popup}.querySelector('.last-action-run').click();${popup}.querySelector('.last-action-run').click()`)
      await waitFor(`window.calls.length===1 && ${popup}.querySelector('.last-action-run').disabled`)
      assert.equal(await evaluate(`${popup}.querySelector('[role="status"] strong').textContent`), 'Starting…')
      await evaluate(`window.completeRun()`); await waitFor(`${popup}.querySelector('[role="status"] strong').textContent==='Running'`)
      assert.equal(await evaluate(`${popup}.querySelector('.status-running')!==null`), true)
      assert.equal(await evaluate(`window.opened`), 0, 'Run leaves the current capability open')
      await evaluate(`${popup}.querySelector('.last-action-run').click()`)
      assert.equal(await evaluate(`window.calls.length`), 1, 'Running action cannot be launched twice')
      await evaluate(`window.finishRun('completed');window.reorder(['p:build','p:tests'])`)
      await waitFor(`${popup}.querySelector('[role="status"] strong').textContent==='Finished'`)
      assert.equal(await evaluate(`${popup}.querySelector('.last-action-run strong').textContent`), 'Tests', 'Last run wins over grid order')
      await waitFor(`!!${pill}`)
      assert.equal(await evaluate(`${pill}.textContent`), 'Run completeTests · Local project')
      await evaluate(`document.getElementById('editor').focus();window.repeatCompletion()`)
      await pause(380)
      assert.equal(await evaluate(`document.querySelectorAll('.action-completion-pill').length`), 1, 'One notice per exact run, including duplicate events')
      assert.equal(await evaluate(`document.activeElement.id`), 'editor', 'Completion never steals input focus')
      assert.equal(await evaluate(`getComputedStyle(${pill}).pointerEvents`), 'none', 'Pill cannot block clicks underneath')
      const before = await evaluate(`${pill}.getBoundingClientRect().top`)
      await pause(250)
      assert.ok(await evaluate(`${pill}.getBoundingClientRect().top`) < before, 'Pill floats upward')
      assert.equal(await evaluate(`document.querySelector('.status-bar').getBoundingClientRect().height`), height)
      assert.equal(await evaluate(`${pill}.closest('.status-workspace-nav')===null`), true, 'Pill escapes footer clipping')
      assert.equal(await evaluate(`(()=>{const r=${pill}.getBoundingClientRect(),a=${trigger}.getBoundingClientRect();return r.bottom<a.top&&Math.abs((r.left+r.width/2)-(a.left+a.width/2))<2})()`), true, 'Pill rises from Actions')
      if (process.env.PANEPILOT_COMPLETION_SCREENSHOT) await writeFile(process.env.PANEPILOT_COMPLETION_SCREENSHOT, (await window.webContents.capturePage()).toPNG())
      await pause(2100); await waitFor(`!${pill}`)
      await evaluate(`window.repeatCompletion();window.changeProject('remote')`); await pause(50)
      await evaluate(`window.changeProject('p')`); await pause(50)
      assert.equal(await evaluate(`!!${pill}`), false, 'No replay from repeated events or project switches')
      await hover()

      await evaluate(`${popup}.querySelector('.status-session-close').click()`); await waitFor(`!${popup}`)
      assert.equal(await evaluate(`document.activeElement===${trigger}`), true)
      await evaluate(`${trigger}.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))`)
      await waitFor(`!!${popup} && document.activeElement.classList.contains('last-action-run')`)
      await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await waitFor(`!${popup}`)
      assert.equal(await evaluate(`document.activeElement===${trigger}`), true, 'Escape restores focus without reopening')

      await hover(); await evaluate(`${popup}.querySelector('.last-action-run').click()`); await waitFor(`window.calls.length===2`)
      await evaluate(`window.changeProject('remote');window.completeRun()`); await waitFor(`window.refreshed.length===2`)
      assert.deepEqual(await evaluate(`window.refreshed`), ['p', 'p'], 'Delayed launch only refreshes its original project')
      await evaluate(`document.getElementById('editor').focus()`); await hover()
      assert.equal(await evaluate(`${popup}.querySelector('.last-action-run strong').textContent`), 'Build')
      await evaluate(`${popup}.querySelector('.last-action-run').click()`); await waitFor(`window.calls.at(-1)==='remote:build'`)
      await evaluate(`window.rejectRun('SSH offline')`); await waitFor(`${popup}.querySelector('[role="alert"]').textContent==='SSH offline'`)
      await evaluate(`window.changeProject('empty')`); await waitFor(`!${popup}`); await hover()
      assert.equal(await evaluate(`${popup}.querySelector('.last-action-run')===null`), true)
      await evaluate(`${popup}.querySelector('.last-action-open').click()`)
      assert.equal(await evaluate(`window.opened`), 1)
      await evaluate(`window.changeProject('latex')`); await hover()
      await evaluate(`${popup}.querySelector('.last-action-run').click()`); await waitFor(`window.calls.at(-1)==='latex:build'`)
      await evaluate(`window.completeRun()`); await waitFor(`window.refreshed.at(-1)==='latex'`)
      assert.equal(await evaluate(`${popup}.querySelector('[role="status"] strong').textContent`), 'Running')

      // Backend events identify completion even before a fast run is hydrated,
      // and remain independent of the focused project or number of split panes.
      await evaluate(`document.getElementById('editor').focus();window.emitCompletion('failed','remote',7);window.emitCompletion('stopped','p',null);window.emitCompletion('old','p',null)`)
      await pause(40); assert.equal(await evaluate(`!!${pill}`), false, 'Failures, stops and ordinary completed snapshots stay quiet')
      await evaluate(`window.emitCompletion('background','remote',0)`); await waitFor(`!!${pill}`)
      assert.equal(await evaluate(`${pill}.textContent`), 'Run completeBackground build · SSH project')
      await evaluate(`window.emitCompletion('burst-1','p',0);window.emitCompletion('burst-2','p',0);window.emitCompletion('burst-3','p',0)`)
      await waitFor(`document.querySelectorAll('.action-completion-pill').length===3`)
      await pause(2900); await waitFor(`!${pill}`)

      await window.webContents.debugger.attach('1.3')
      await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      await pause(80)
      await evaluate(`window.emitCompletion('reduced-motion','latex',0)`); await waitFor(`!!${pill}`)
      await pause(400)
      assert.equal(await evaluate(`getComputedStyle(${pill}).transform`), 'none', 'Reduced motion only fades, without travel')
      await pause(2500); await waitFor(`!${pill}`)
      await window.webContents.debugger.detach()

      const colors = await evaluate(`(()=>{const selected=getComputedStyle(document.querySelector('#selected-row'));return {selected:selected.backgroundColor,inactive:getComputedStyle(document.querySelector('#inactive-row')).backgroundColor,attention:getComputedStyle(document.querySelector('#attention-row')).backgroundColor,yellow:getComputedStyle(document.querySelector('#attention-row .label')).color}})()`)
      assert.equal(colors.selected, 'rgb(44, 47, 54)'); assert.equal(colors.attention, colors.selected)
      assert.notEqual(colors.inactive, colors.selected); assert.equal(colors.yellow, 'rgb(242, 198, 109)', 'Attention yellow survives the greyer selection')
      assert.deepEqual(await evaluate('window.errors'), [])
      if (process.env.PANEPILOT_UI_SCREENSHOT) {
        await evaluate(`document.getElementById('editor').focus()`); await hover()
        await evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))'); await pause(200)
        await writeFile(process.env.PANEPILOT_UI_SCREENSHOT, (await window.webContents.capturePage()).toPNG())
      }
      process.stdout.write('Status notifications, action popup and completion pill passed: scoped clearing, retry, navigation, ordered fallback, direct Run, live status, exactly-once completion, upward fade, reduced motion, background/fast runs, bounded bursts, no false success/replay, input and footer safety, local/SSH/LaTeX parity, and sidebar selection.\n')
      window.destroy(); app.exit(0)
    } catch (cause) { process.stderr.write(`${cause.stack ?? cause}\n`); window.destroy(); app.exit(1) }
  })
}

function fixture() {
  return `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {LastActionTool} from './src/renderer/src/components/LastActionTool';
    import {ActionCompletionNotice} from './src/renderer/src/components/ActionCompletionNotice';
    import {StatusWorkspaceNav} from './src/renderer/src/components/StatusWorkspaceNav';
    import {StatusSessionMenu} from './src/renderer/src/components/StatusSessionMenu';
    import {StatusDot} from './src/renderer/src/components/StatusDot';
    const projects=Object.fromEntries(['p','remote','empty','latex'].map(id=>[id,{id,name:id==='p'?'Local project':id==='latex'?'LaTeX project':'SSH project',type:id==='latex'?'latex':'terminal',connectionId:id==='p'?'local':'ssh:fixture',archived:false,
      actions:id==='empty'?[]:['build','tests'].map(name=>({id:id+':'+name,projectId:id,name:name==='build'?'Build':'Tests',command:name==='build'?'npm run build':'npm test',lastSessionId:null})),sessions:[]}]));
    let projectId='p',runNumber=0;window.calls=[];window.refreshed=[];window.opened=0;window.errors=[];
    window.addEventListener('error',e=>window.errors.push(e.message));
    localStorage.setItem('panepilot.action-order.v1:p',JSON.stringify(['p:tests','p:build']));
    const stateListeners=new Set();let lastCompletion;
    const emit=event=>{lastCompletion=event;for(const listener of stateListeners)listener(event)};
    window.repeatCompletion=()=>emit(lastCompletion);
    window.emitCompletion=(id,projectId,exitCode)=>emit({sessionId:id,projectId,state:exitCode?'error':'completed',...(exitCode===null?{}:{actionCompletion:{name:'Background build',exitCode}})});
    window.projectConsole={terminals:{onState:listener=>{stateListeners.add(listener);return()=>stateListeners.delete(listener)}},actions:{run:async id=>{window.calls.push(id);return new Promise((resolve,reject)=>{window.completeRun=()=>{const owner=Object.values(projects).find(p=>p.actions.some(a=>a.id===id));const action=owner.actions.find(a=>a.id===id);const session={id:'run-'+(++runNumber),name:action.name,projectId:owner.id,kind:'action',createdAt:new Date().toISOString(),state:'running'};owner.sessions.push(session);action.lastSessionId=session.id;resolve(session)};window.rejectRun=message=>reject(Error(message))})}}};
    const refresh=async id=>{window.refreshed.push(id);render()};
    const referenceProject={...projects.p,sessions:[{id:'reference',projectId:'p',name:'Reference terminal',profile:'shell',state:'running',kind:'terminal',archived:false}]};
    const notification = (id, name, state, projectId='p') => ({...referenceProject.sessions[0], id, name, state, projectId});
    const remoteProject = {...projects.remote, sessions:[
      notification('remote-ready','Review deployment','response-ready','remote'),
      notification('remote-blocked','Publish','needs-attention','remote')
    ]};
    const ready = notification('ready','Check formatting','response-ready');
    referenceProject.sessions.push(ready, notification('input','Choose branch','needs-input'),
      notification('blocked','Build app','needs-attention'), {...notification('old','Archived','response-ready'),archived:true});
    window.cleared=[];window.selectedTerminals=[];
    window.notifyAgain=()=>{ready.state='response-ready';render()};
    window.projectConsole.terminals.acknowledge=async id=>{
      window.cleared.push(id);
      if(window.failClear===id)throw Error('Cannot acknowledge');
      [...referenceProject.sessions,...remoteProject.sessions].find(s=>s.id===id).state='idle';
      render();
    };
    function Fixture(){const project=projects[projectId];return <><main id="workspace"><aside id="sidebar"><p>Sidebar selection</p>{['inactive','selected','attention'].map((name,i)=><div id={name+'-row'} key={name} className={'session-row '+(i?'selected ':'')+(i===2?'attention-state':'')}><button className="sidebar-row-main"><StatusDot state={i===2?'needs-input':'idle'} compact/><span className="label">{i===0?'Other terminal':i===1?'Active terminal':'Needs your input'}</span></button></div>)}</aside><textarea id="editor" defaultValue="Current terminal stays active"/></main>
      <footer className="status-bar"><div/><div id="status-workspace-nav" className="status-workspace-nav"/><div className="status-right"><StatusSessionMenu projects={[referenceProject,remoteProject]} connections={[{id:'local',name:'This computer'},{id:'ssh:fixture',name:'Remote server'}]} onSelect={(_,id)=>window.selectedTerminals.push(id)}/></div></footer>
      <StatusWorkspaceNav active><nav className="workspace-tabs" aria-label="Project tools"><LastActionTool project={project} active={false} onOpen={()=>window.opened++} onChanged={()=>refresh(project.id)}/><button>Files</button></nav></StatusWorkspaceNav><ActionCompletionNotice projects={Object.values(projects)} activeProjectId={project.id}/></>}
    const root=createRoot(document.getElementById('root'));const render=()=>root.render(<Fixture/>);
    window.changeProject=id=>{projectId=id;render()};window.finishRun=state=>{for(const p of Object.values(projects))for(const s of p.sessions){s.state=state;emit({sessionId:s.id,projectId:p.id,state,actionCompletion:{name:s.name,exitCode:state==='completed'?0:1}})}render()};
    window.reorder=ids=>{localStorage.setItem('panepilot.action-order.v1:p',JSON.stringify(ids));window.dispatchEvent(new CustomEvent('panepilot-action-order-changed',{detail:{projectId:'p',ids}}))};render();
  `
}
