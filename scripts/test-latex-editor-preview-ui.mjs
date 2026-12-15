// Real Manuscript + CodeMirror + Monaco document ownership. Synthetic source,
// delayed AI replies and IPC only; no provider, SSH host or user files are used.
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
  const temp = await mkdtemp(join(root, '.latex-editor-preview-'))
  try {
    await writeFile(join(temp, 'fixture.tsx'), fixture())
    const css = await readFile(join(root, 'src/renderer/src/styles.css'), 'utf8')
    await writeFile(join(temp, 'index.html'), `<html><head><meta charset="UTF-8"><style>${css}\nhtml,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}.fixture-workspace{height:100%;min-height:0}.fixture-workspace>.latex-manuscript{height:100%;flex:1;min-width:0}.fixture-workspace>.latex-inspector{width:310px;flex:none}.shared-panes{height:100%;display:flex}.shared-panes>div{height:100%;flex:1;min-width:0}</style></head><body><div id="root"></div><script type="module" src="/fixture.tsx"></script></body></html>`)
    const { build } = await import('vite')
    await build({ configFile: false, root: temp, base: './', logLevel: 'warn',
      resolve: { alias: { '@shared': join(root, 'src/shared') } },
      define: { 'process.env.NODE_ENV': '"production"' }, esbuild: { jsx: 'automatic', jsxDev: false },
      build: { outDir: join(temp, 'dist'), chunkSizeWarningLimit: 11000 } })
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    process.exitCode = await new Promise((done, reject) => {
      const child = spawn(createRequire(import.meta.url)('electron'), [script, temp], { env, stdio: 'inherit' })
      const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(Error('LaTeX editor preview fixture timed out')) }, 90_000)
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
    const window = new BrowserWindow({ width: 1320, height: 860, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    const errors = [], blocked = []
    window.webContents.on('console-message', (event) => { if (event.level === 'error' && !event.message.includes('ResizeObserver loop')) errors.push(event.message) })
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const allowed = ['file:', 'blob:', 'data:', 'about:'].includes(new URL(details.url).protocol)
      if (!allowed) blocked.push(details.url)
      callback({ cancel: !allowed })
    })
    const evaluate = (code) => window.webContents.executeJavaScript(`{\n${code}\n}`).catch((error) => { throw Error(`${code}\n${error.message}`) })
    const wait = async (condition) => {
      for (let attempt = 0; attempt < 350; attempt++) { if (await evaluate(condition)) return; await delay(20) }
      throw Error(`LaTeX editor fixture did not settle: ${condition}`)
    }
    const click = (selector, text) => evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(node=>node.textContent.trim()===${JSON.stringify(text)}).click()`)
    const instruction = async () => {
      await evaluate(`window.fixture.select('This sentence is too long.')`)
      await wait('!!document.querySelector(".latex-inline-chip")')
      await click('.latex-inline-chip', 'Edit')
      await evaluate(`const input=document.querySelector('[aria-label="Inline edit instruction"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Make this concise');input.dispatchEvent(new Event('input',{bubbles:true}))`)
      await click('.latex-inline-submit', 'Apply edit')
      await wait('!!window.fixture.pending()')
    }
    try {
      await window.loadFile(join(temp, 'dist/index.html'))
      await wait('!!document.querySelector(".latex-manuscript .cm-content")')
      assert.equal(await evaluate('!!document.querySelector(".latex-editor-engine, .monaco-editor")'), false)
      await evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});window.confirm=()=>true;document.dispatchEvent(new Event('visibilitychange'))`)
      await wait('window.fixture.text().includes("This sentence is too long.")')
      await evaluate(`window.fixture.insert(0, '% Save shortcut test\\n')`)
      await wait('!!document.querySelector(".latex-unsaved")')
      const saveKey = `new KeyboardEvent('keydown',{key:'s',code:'KeyS',metaKey:true,bubbles:true,cancelable:true})`
      assert.equal(await evaluate(`document.body.dispatchEvent(${saveKey})`), true, 'Another control owns its own Save shortcut')
      assert.equal(await evaluate('window.fixture.saved().startsWith("% Save shortcut test")'), false)
      assert.equal(await evaluate(`window.fixture.view().focus();window.fixture.view().contentDOM.dispatchEvent(${saveKey})`), false, 'CodeMirror handles Save')
      assert.equal(await evaluate('window.fixture.saved().startsWith("% Save shortcut test")'), true, 'Manual save completes before autosave')
      await evaluate(`window.fixture.select(${JSON.stringify(String.raw`f(x) = \frac{x^2}{1+x}`)})`)
      assert.equal(await evaluate(`window.fixture.previewMath()`), true, 'The math preview shortcut is handled by the editor')
      await wait('!!document.querySelector(".latex-math-preview .katex")')
      assert.ok(await evaluate('!!document.querySelector(".latex-math-preview math")'), 'Math previews include accessible MathML')
      if (process.env.PANEPILOT_LATEX_MATH_SCREENSHOT) {
        await evaluate('document.fonts.ready')
        await writeFile(process.env.PANEPILOT_LATEX_MATH_SCREENSHOT, (await window.webContents.capturePage()).toPNG())
      }
      await evaluate('window.fixture.escape()')
      await wait('!document.querySelector(".latex-math-preview")')
      await evaluate(`window.fixture.formula(${JSON.stringify(String.raw`\href{https://blocked.example/}{x}+\includegraphics{https://blocked.example/x.png}`)})`)
      await wait('!!document.querySelector(".latex-math-preview")')
      assert.equal(await evaluate('!!document.querySelector(".latex-math-preview img,.latex-math-preview a,.latex-math-preview iframe")'), false, 'Math cannot load images, create links or embed content')
      await evaluate('window.fixture.escape()')
      await evaluate(`window.fixture.complete(${JSON.stringify(String.raw`\cite{project`)})`)
      await wait('window.fixture.completions().some(item=>item.label==="project2026")')
      assert.ok(await evaluate('window.fixture.completions().find(item=>item.label==="project2026").info.includes("Project-wide bibliography")'))
      await evaluate(`window.fixture.complete(${JSON.stringify(String.raw`\ref{sec:other`)})`)
      await wait('window.fixture.completions().some(item=>item.label==="sec:other")')
      await evaluate('window.fixture.closeCompletion()')
      await evaluate('window.originalEditor=window.fixture.view().dom')
      await instruction()
      assert.equal(await evaluate('window.fixture.view().state.readOnly'), false, 'A pending inline edit leaves the manuscript writable')
      await evaluate(`window.fixture.insert(0,${JSON.stringify('Unrelated typing before the selection.\n')})`)
      assert.ok(await evaluate('window.fixture.text().includes("Unrelated typing")'), 'Typing remains available during the delayed edit')
      await evaluate(`window.fixture.finish('A concise sentence.')`)
      await wait('window.fixture.text().includes("A concise sentence.")')
      assert.ok(await evaluate('window.fixture.text().includes("Unrelated typing")'), 'The mapped replacement preserves typing before the tracked range')
      assert.equal(await evaluate('window.fixture.view().dom===window.originalEditor'), true, 'Applying AI text never remounts the editor')
      await wait('window.fixture.saved().includes("Unrelated typing")')
      const cleanSource = await evaluate('window.fixture.text()')
      await evaluate('document.querySelector(".latex-modes [aria-label=Review]").click()')
      await wait('!!document.querySelector(".latex-review-tag.edit del")')
      assert.equal(await evaluate('document.querySelector(".latex-review-tag.edit del").textContent'), 'This sentence is too long.')
      await evaluate('document.querySelector(".latex-review-tag.edit button").click()')
      await wait('!!document.querySelector(".latex-review-entry[aria-current=true] .latex-inline-history-detail")')
      assert.equal(await evaluate('window.fixture.text()'), cleanSource, 'Review is a decoration, not an edit')
      await evaluate('document.querySelector(".latex-modes button").click()')
      await wait('!document.querySelector(".latex-review-tag")')
      await click('.latex-inline-chat-button', 'Edits 1')
      await evaluate('document.querySelector(".latex-inline-history-summary").click()')
      await wait('!!document.querySelector(".latex-inline-history-detail")')
      assert.ok(await evaluate('document.querySelector(".latex-inline-history-detail").textContent.includes("This sentence is too long.")'))
      await evaluate(`window.fixture.insert(window.fixture.text().length,${JSON.stringify('\nNew thought before rollback.')})`)
      await click('.latex-inline-history-detail button', 'Restore original')
      await wait('window.fixture.text().includes("This sentence is too long.") && document.querySelector(".latex-inline-history-pill.rolled-back")')
      assert.ok(await evaluate('window.fixture.text().includes("New thought before rollback.")'), 'Rollback flushes and retains unrelated typing')
      assert.ok(await evaluate('window.fixture.saved().includes("New thought before rollback.")'))
      await evaluate(`document.querySelector('[aria-label="Close editorial history"]').click()`)
      await evaluate(`window.fixture.view().dispatch({selection:{anchor:0}});window.fixture.insert(0,'UNDO_MARKER ')`)
      await delay(550)
      await evaluate(`window.fixture.view().contentDOM.dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',metaKey:true,bubbles:true,cancelable:true}))`)
      await wait('!window.fixture.text().includes("UNDO_MARKER")')
      await wait('!document.querySelector(".latex-unsaved")')
      await evaluate(`window.fixture.select('This sentence is too long.')`)
      await evaluate('document.querySelector(".latex-show-in-pdf").click()')
      await wait('!!window.fixture.pdfRequest()')
      assert.equal(await evaluate('window.fixture.pdfRequest().path'), 'main.tex')

      await evaluate(`window.fixture.select('This sentence is too long.')`)
      await wait('!!document.querySelector(".latex-comment-chip")')
      await click('.latex-comment-chip', 'Comment')
      await evaluate(`const input=document.querySelector('[aria-label="Comment"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Check the argument here');input.dispatchEvent(new Event('input',{bubbles:true}))`)
      await click('.latex-comment-submit', 'Add comment')
      await wait('!!document.querySelector(".latex-comment-card") && !!document.querySelector(".cm-content .latex-comment-selection")')
      assert.ok(await evaluate('document.querySelector(".latex-comment-card").textContent.includes("Check the argument here")'))
      assert.equal(await evaluate('document.querySelector(".cm-line.latex-comment-gutter .latex-comment-selection")?.title'), 'Comment: Check the argument here')
      const noteTop = await evaluate('parseFloat(document.querySelector(".latex-comment-card").style.top)')
      await evaluate('window.fixture.view().scrollDOM.scrollTop+=20')
      await delay(100)
      assert.ok(await evaluate('parseFloat(document.querySelector(".latex-comment-card").style.top)') < noteTop, 'Proof notes follow editor scrolling')

      await evaluate('document.querySelector(".latex-modes [aria-label=Review]").click()')
      await wait('!!document.querySelector(".latex-review-tag.comment") && document.querySelectorAll(".latex-review-entry").length === 2')
      await click('.latex-review-filter button', 'Comments 1')
      await wait('document.querySelectorAll(".latex-review-entry").length === 1')
      await evaluate('document.querySelector(".latex-modes button").click()')
      await evaluate('window.fixture.externalChange()')
      await wait('window.fixture.text().includes("External source revision.")')
      assert.ok(await evaluate('window.fixture.text().includes("New thought before rollback.")'), 'Clean external source refreshes keep the rest of the source')

      await evaluate(`window.fixture.view().dispatch({selection:{anchor:5}});window.fixture.view().scrollDOM.scrollTop=1200`)
      await delay(100)
      const scroll = await evaluate('window.fixture.view().scrollDOM.scrollTop')
      assert.ok(scroll > 500, 'The fixture exercises a genuinely scrolled document')
      await evaluate('window.fixture.visibility(false)'); await delay(30)
      await evaluate('window.fixture.visibility(true)'); await delay(80)
      assert.equal(await evaluate('window.fixture.view().dom===window.originalEditor'), true)
      assert.ok(Math.abs(await evaluate('window.fixture.view().scrollDOM.scrollTop') - scroll) < 3, 'Capability switches preserve the mounted reader position')

      await evaluate('window.fixture.remount()')
      await wait('!!document.querySelector(".cm-content") && window.fixture.view().dom!==window.originalEditor')
      assert.ok(await evaluate('window.fixture.text().includes("New thought before rollback.")'))
      await delay(100)
      assert.equal(await evaluate('window.fixture.view().state.selection.main.from'), 5, 'Workspace remount restores the cursor')
      assert.ok(Math.abs(await evaluate('window.fixture.view().scrollDOM.scrollTop') - scroll) < 5, 'Workspace remount restores the reading position')

      await evaluate('document.querySelector(".fixture-workspace").style.width="550px"')
      await wait('getComputedStyle(document.querySelector(".latex-comments-toggle span")).display==="none"')
      assert.ok(await evaluate('const bar=document.querySelector(".latex-source-toolbar");bar.scrollWidth<=bar.clientWidth'), 'Narrow toolbar fits its pane')
      await evaluate('document.querySelector(".fixture-workspace").style.width=""')

      await evaluate(`window.fixture.project('remote')`)
      await wait('window.fixture.currentProject()==="remote" && !!document.querySelector(".cm-content")')
      await instruction()
      await evaluate(`window.fixture.replaceSelection('My overlapping revision.')`)
      await evaluate(`window.fixture.finish('A concise sentence.')`)
      await wait('!!document.querySelector(".latex-inline-history-error")')
      assert.ok(await evaluate('window.fixture.text().includes("My overlapping revision.")'), 'An overlapping local revision is never replaced by the delayed result')

      await evaluate('window.fixture.shared()')
      await wait('document.querySelectorAll(".shared-panes .cm-content").length===1')
      await evaluate(`window.fixture.sharedType(${JSON.stringify('Live shared draft 🧪\nSecond live line')})`)
      await evaluate('window.fixture.secondPane()')
      await wait('document.querySelectorAll(".shared-panes .cm-content").length===2')
      await wait(`window.fixture.sharedTexts().every(text=>text===${JSON.stringify('Live shared draft 🧪\nSecond live line')})`)
      assert.equal(await evaluate('window.fixture.sharedSource()'), 'Live shared draft 🧪\r\nSecond live line', 'The shared source retains its original CRLF convention')
      await evaluate('window.fixture.closeFirstPane()')
      await wait('document.querySelectorAll(".shared-panes .cm-content").length===1')
      assert.deepEqual(await evaluate('window.fixture.sharedTexts()'), ['Live shared draft 🧪\nSecond live line'])
      assert.equal(await evaluate('window.fixture.sharedModelDisposed()'), false, 'One pane cannot dispose a document owned by another')
      assert.deepEqual(blocked, [], 'The preview uses only bundled assets')
      assert.deepEqual(errors, [], 'No editor transaction or renderer errors')
      if (process.env.PANEPILOT_LATEX_EDITOR_SCREENSHOT) {
        await evaluate(`window.fixture.project('screenshot')`)
        await wait('!!document.querySelector(".latex-manuscript .cm-content")')
        await delay(200)
        await writeFile(process.env.PANEPILOT_LATEX_EDITOR_SCREENSHOT, (await window.webContents.capturePage()).toPNG())
      }
      console.log('LaTeX editor passed: safe math/MathML with bundled fonts, project citations/labels, source-navigation request, selection/AI replacement/rollback, concurrent and overlapping typing, autosave, undo, proof notes, external refresh, view retention, and shared document ownership. AI replies, reference index and file IPC are synthetic; no real agents or remote machines were invoked.')
      app.exit(0)
    } catch (error) { console.error(error); console.error(errors); app.exit(1) }
  })
}

function fixture() {
  const source = String.raw`\documentclass{article}
\begin{document}
\section{Introduction}
This sentence is too long.

Let $f(x) = \frac{x^2}{1+x}$ describe the response.
\begin{equation}
  E = mc^2
\end{equation}
\label{sec:introduction}

` + Array.from({ length: 150 }, (_, index) => `Paragraph ${index + 1}. Manuscript text for scrolling and editing.\n`).join('') + '\\end{document}\n'
  return `
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{EditorView}from'@codemirror/view';
import{startCompletion,closeCompletion,currentCompletions}from'@codemirror/autocomplete';
import{useLatexDesk}from'../src/renderer/src/components/LatexDesk';
import{LatexManuscript}from'../src/renderer/src/components/LatexManuscript';
import{CodeMirrorLatexEditor}from'../src/renderer/src/components/CodeMirrorLatexEditor';
import{monaco}from'../src/renderer/src/lib/monaco';
const initial=${JSON.stringify(source)};const sources=new Map();let job=null,projectId='local',patch=()=>{},sharedPatch=()=>{},histories=[],comments=[],pdfRequest=null;
const saved=()=>sources.get(projectId)??initial;
const position=(source,line,column)=>source.split('\\n').slice(0,line-1).reduce((sum,line)=>sum+line.length+1,0)+column-1;
const view=()=>EditorView.findFromDOM(document.querySelector('.cm-editor'));
window.fixture={view,text:()=>view().state.doc.toString(),saved,pending:()=>job,currentProject:()=>projectId,
 pdfRequest:()=>pdfRequest,
 previewMath(){view().focus();const event=new KeyboardEvent('keydown',{key:'M',code:'KeyM',keyCode:77,metaKey:true,shiftKey:true,bubbles:true,cancelable:true});view().contentDOM.dispatchEvent(event);return event.defaultPrevented},
 formula(text){const at=view().state.doc.length;view().dispatch({changes:{from:at,insert:'\\n$'+text+'$'},selection:{anchor:at+3}});this.previewMath()},
 escape(){view().contentDOM.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))},
 complete(text){closeCompletion(view());const at=view().state.doc.length;view().dispatch({changes:{from:at,insert:'\\n'+text},selection:{anchor:at+text.length+1}});startCompletion(view())},
 completions:()=>currentCompletions(view().state),closeCompletion:()=>closeCompletion(view()),
 select(text){const at=view().state.doc.toString().indexOf(text);if(at<0)throw Error('Selection not found');view().dispatch({selection:{anchor:at,head:at+text.length},effects:EditorView.scrollIntoView(at)})},
 insert(at,text){view().dispatch({changes:{from:at,insert:text},selection:{anchor:at+text.length}})},
 replaceSelection(text){const selection=view().state.selection.main;view().dispatch({changes:{from:selection.from,to:selection.to,insert:text},selection:{anchor:selection.from+text.length}})},
 finish(replacement){const request=job;job=null;const original=sources.get(request.project)??initial;const at=position(original,request.selection.startLine,request.selection.startColumn);const end=position(original,request.selection.endLine,request.selection.endColumn);const edit={id:'edit-'+Date.now(),projectId:request.project,path:'main.tex',terminalSessionId:'fake-runner',instruction:request.instruction,originalText:request.selection.text,replacementText:replacement,modelOutput:'Applied the concise revision.',prefixContext:original.slice(0,at),suffixContext:original.slice(end),startLine:request.selection.startLine,endLine:request.selection.endLine,startColumn:request.selection.startColumn,endColumn:request.selection.endColumn,status:'applied',error:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),rolledBackAt:null};sources.set(request.project,original.slice(0,at)+replacement+original.slice(end));histories=[edit,...histories];patch({histories:[...histories]});request.resolve(edit)},
 externalChange(){sources.set(projectId,saved()+'External source revision.');window.dispatchEvent(new Event('focus'))},
 visibility(visible){patch({visible})},remount(){patch({nonce:Date.now()})},project(id){projectId=id;histories=[];comments=[];patch({project:id,shared:false,visible:true,histories:[]})},
 shared(){patch({shared:true})},secondPane(){sharedPatch({second:true})},closeFirstPane(){sharedPatch({first:false})},
 sharedType(value){const view=EditorView.findFromDOM(document.querySelector('.shared-panes .cm-editor'));view.dispatch({changes:{from:0,to:view.state.doc.length,insert:value}})},
 sharedTexts(){return Array.from(document.querySelectorAll('.shared-panes .cm-editor'),node=>EditorView.findFromDOM(node).state.doc.toString())},
 sharedSource(){return monaco.editor.getModel(monaco.Uri.parse('panepilot-latex/shared-fixture/main.tex')).getValue()},
 sharedModelDisposed(){return monaco.editor.getModel(monaco.Uri.parse('panepilot-latex/shared-fixture/main.tex'))?.isDisposed()??true}
};
window.projectConsole={latex:{referenceIndex:async()=>({citations:[{key:'project2026',title:'Project-wide bibliography',author:'A. Writer',year:'2026',path:'refs/library.bib'}],labels:[{key:'sec:other',path:'chapters/other.tex'}],files:3,truncated:false,warnings:[]}),readSource:async(id,path,revision)=>({path,revision:String(sources.get(id)??initial),content:revision===(sources.get(id)??initial)?null:sources.get(id)??initial}),
saveSource:async(id,path,content,expected)=>{const before=sources.get(id)??initial;if(before!==expected&&before!==content)return{saved:false,file:{path,revision:before,content:before}};sources.set(id,content);return{saved:true,file:{path,revision:content,content}}}},files:{preview:async(id,path)=>({path,content:sources.get(id)??initial,binary:false,truncated:false}),showInFolder:async()=>{}},system:{}};
const sharedInitial=${JSON.stringify('Initial shared source\r\nSecond source line')};
function Shared(){const[state,setState]=useState({first:true,second:false,a:sharedInitial,b:sharedInitial});sharedPatch=update=>setState(current=>({...current,...update}));return <div className="shared-panes">{state.first&&<div><CodeMirrorLatexEditor path="panepilot-latex/shared-fixture/main.tex" value={state.a} savedValue={sharedInitial} readOnly={false} onSave={()=>{}} onChange={a=>setState(current=>({...current,a}))} onMount={()=>{}} graphicPreview={async()=>null} openGraphic={()=>{}}/></div>}{state.second&&<div><CodeMirrorLatexEditor path="panepilot-latex/shared-fixture/main.tex" value={state.b} savedValue={sharedInitial} readOnly={false} onSave={()=>{}} onChange={b=>setState(current=>({...current,b}))} onMount={()=>{}} graphicPreview={async()=>null} openGraphic={()=>{}}/></div>}</div>}
function App(){const[state,setState]=useState({project:'local',visible:true,nonce:0,shared:false,histories:[],section:null});patch=update=>setState(current=>({...current,...update}));const id=state.project;
const details={projectId:id,mainFile:'main.tex',contextFolder:'context',overleafUrl:null,compiler:'auto'};
const workspace={details,contextAvailable:true,sections:[{id:'intro',projectId:id,title:'Introduction',level:2,sourceFile:'main.tex',startLine:3,endLine:160,ordinal:0}]};
const desk=useLatexDesk(true,()=>{},()=>{});
return state.shared?<Shared/>:<div className="fixture-workspace" style={{display:state.visible?'flex':'none'}}><LatexManuscript desk={desk} key={id+state.nonce} visible={state.visible} project={{id,name:'Editor preview',type:'latex',connectionId:id==='remote'?'ssh:fixture-only':'local',folder:'/fixture',latex:details}} workspace={workspace} inlineEdits={state.histories} comments={comments} inlineRunning={false} selectedSectionId={state.section} chatCounts={new Map()} changes={null} onSelectSection={section=>patch({section})} onOpenContext={()=>{}} onClearChanges={async()=>{}} onWorkspaceRefresh={async()=>{}} onOpenFile={()=>{}}
onShowInPdf={request=>{pdfRequest=request}} onInlineEdit={(selection,instruction)=>new Promise(resolve=>{job={project:id,selection,instruction,resolve}})}
onRollbackInlineEdit={async(editId)=>{const edit=histories.find(edit=>edit.id===editId);const value=sources.get(id);const at=value.indexOf(edit.replacementText);if(at<0||value.indexOf(edit.replacementText,at+1)>=0)throw Error('Cannot safely locate replacement');sources.set(id,value.slice(0,at)+edit.originalText+value.slice(at+edit.replacementText.length));edit.status='rolled-back';patch({histories:[...histories]});return edit}}
onDeleteInlineEdit={async(editId)=>{histories=histories.filter(edit=>edit.id!==editId);patch({histories:[...histories]})}}
onCreateComment={async(selection,body)=>{const comment={...selection,id:'comment',projectId:id,selectedText:selection.text,body,prefixContext:'',suffixContext:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};comments=[...comments,comment];patch({});return comment}} onDeleteComment={async()=>{comments=[];patch({})}}/><div className="latex-inspector" data-tool={desk.tool??"closed"}><div className="latex-inspector-content" ref={desk.setTarget}/></div></div>}
createRoot(document.getElementById('root')).render(<App/>);
` }
