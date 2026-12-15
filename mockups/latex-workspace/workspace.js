// Static studies. The controls change only the composition of the example paper.
const paths = {
  map: 'M3 4h18v16H3zM9 4v16M5.5 8h1M5.5 11h1',
  pane: 'M3 4h18v16H3zM15 4v16',
  page: 'M5 3h9l5 5v13H5zM14 3v6h5M8.5 13h7m-7 4h5',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  branch: 'M6 3v12a3 3 0 1 0 0 6 3 3 0 1 0 0-6M6 15C6 9 18 16 18 9a3 3 0 1 0 0-6 3 3 0 1 0 0 6',
  down: 'M6 9l6 6 6-6', right:'M9 6l6 6-6 6', left:'M15 6l-6 6 6 6',
  refresh: 'M20 10a8 8 0 1 0 0 5M20 4v6h-6',
  play: 'M6 4l13 8-13 8z', close:'M6 6l12 12M18 6L6 18',
  notes:'M4 3h16v13l-5 5H4zM15 21v-5h5M8 8h8M8 12h5',
  file:'M2 6h8l2 2h10v11H2zM2 8V4h7l2 2',
  server:'M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1',
  chat:'M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-6 4V5a1 1 0 0 1 1-1zM7 9h10m-10 4h6',
  comment:'M21 11a9 8 0 1 1-16 5l-1 5 5-2M21 11a9 8 0 1 0-16 5',
  outline:'M8 5h13M8 12h9M8 19h13M3 5h.4M3 12h.4M3 19h.4',
  more:'M5 12h.2M12 12h.2M19 12h.2', minus:'M5 12h14', plus:'M5 12h14M12 5v14',
  check:'M4 12l5 5L20 6', send:'M12 19V5M5 12l7-7 7 7',
  time:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',
  spark:'M10 4Q11 12 18 13Q11 14 10 22Q9 14 2 13Q9 12 10 4zM19 2v6M16 5h6',
  target:'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0zM12 1v6m0 10v6M1 12h6m10 0h6',
  focus:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  power:'M12 2v9M6 5a9 9 0 1 0 12 0', pen:'M4 20l1-5L17 3l4 4L9 19zM14 6l4 4',
  terminal:'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4', find:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0zM15 15l6 6'
}
const screenEl = document.querySelector('#screen')
const keys = document.querySelector('#keys')
const captions = ['One right pane shared by Chat, Comments and Edits.', 'Check the typeset page alongside the source.', 'Read and write with tools on selection.', 'Follow changes and comments in the margin.']
const icon = name => `<svg class="i ${name}" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`
const control = (action, name, label, title=label, cls='') =>
  `<button class="${cls}" data-tool="${action}" title="${title}" aria-label="${title}">${name ? icon(name) : ''}${label}</button>`
const tool = (action, name, title) => control(action, name, '', title)
const sections = ['Introduction','Related work','Evaluation protocol','Data and sampling','Calibration error','Robustness checks','Results','Discussion','Conclusion','Appendix']
const levels = ['1','2','3','3.1','3.2','3.3','4','5','6','A']
const title = 'Evaluating LLM Reliability'
const nav = [['pen','Manuscript','write'],['page','PDF Preview','proof'],['play','Actions'],['notes','Notes'],['file','Files'],['chat','LLM Chats','chat'],['time','Activity']]
let variant, panel, map, sidebar, picked, currentNote, selectedSection
const now = () => sections[selectedSection]
function shell() {
  return `<header class="chrome">
    <div class="traffic"><b></b><b></b><b></b></div>
    ${tool('projects','map','Toggle projects')}
    <div class="identity"><span class="tex">T<sub>E</sub>X</span><strong>${title}</strong><span>research / reliability</span></div>
    ${tool('keys','outline','Shortcuts')}${icon('notes')}${icon('branch')}${icon('more')}
  </header>`
}
function projects() {
  const group = (name, rows) => `<h5>${icon('server')}${name}${icon('down')}</h5>` +
    rows.map(([label, letter, color, status]) => `<div class="project ${label===title?'current':''}"><b class="${color}">${letter}</b><span>${label}</span><i class="dot ${status}"></i></div>`).join('')
  return `<aside class="projects"><header><b>${icon('terminal')}</b>PanePilot ${tool('projects','map','Collapse projects')}</header>
    ${group('This Mac', [['PanePilot','P','blue','live'],['Reading list','R','grey',''],['Speech notes','S','rose','']])}
    ${group('mockingBeat',[[title,'T','green','live'],['Evaluation harness','E','blue','ready'],['Corpus tools','C','grey',''],['Dataset audit','D','rose','']])}
    <div class="spacer"></div><div>${icon('layers')} Archived projects</div><div>${icon('plus')} New project</div>
  </aside>`
}
function footer() {
  return `<footer class="status"><div><i class="dot ok"></i> SSH · mockingBeat</div><div>
    ${nav.map(([glyph,label,action])=>`<button ${action?'data-tool="'+action+'"':'disabled'} class="${action==='write'?'on':''}">${icon(glyph)}${label}</button>`).join('')}
    </div><div><i class="dot live"></i>2 working <i class="dot ready"></i>1 response ready ${icon('power')}</div></footer>`
}
function outline() {
  return `<aside class="tree">
    <header>Outline <span class="spacer"></span>${icon('refresh')}${tool('map','map','Hide outline')}</header>
    <div class="root">${icon('page')} main.tex</div>
    ${sections.map((label,index)=>`<button data-section="${index}" class="${levels[index].length>1?'sub':''} ${index===selectedSection?'selected':''}"><small>${levels[index]}</small>${label}</button>`).join('')}
    <div class="spacer"></div><div class="resources">${icon('file')} context/</div>
  </aside>`
}
function rail() {
  return `<aside class="rail">${tool('map','outline','Show outline')}${tool('chat','spark','Writing chat')}${tool('comments','chat','Comments')}${tool('edits','time','Edits')}<div class="spacer"></div>${tool('keys','more','Keyboard guide')}</aside>`
}
function equation() {
  return `<div class="formula">ECE <i>=</i> <span class="sum"><sup>M</sup>∑<sub>m = 1</sub></span>
    <span class="frac"><i>|B<sub>m</sub>|</i><i>n</i></span>
    <span>| acc(<i>B<sub>m</sub></i>) − conf(<i>B<sub>m</sub></i>) |</span></div>`
}
function typeset() {
  return `<article class="paper">
    <header>Evaluating LLM Reliability <span>Evaluation protocol</span></header>
    <h2>${levels[selectedSection]} &nbsp; ${now()}</h2>
    <p>When a model reports 80% confidence, we expect four out of five of those answers to be correct. We test this relationship on a held-out set of 2,400 questions.</p>
    <p>We group predictions into <i>M</i> bins of equal width. For each bin <i>B<sub>m</sub></i>, we compare accuracy with mean confidence, following Guo et al. (2017).</p>
    <div class="print-eq">${equation()}<span>(3)</span></div>
    <p>Each bin contributes in proportion to its sample count. A lower score indicates better calibration, but does not necessarily imply higher accuracy.</p>
    <svg class="plot" viewBox="0 0 340 188" role="img" aria-label="Reliability diagram, measured accuracy falls below reported confidence">
      <path d="M45 16H317M45 48H317M45 80H317M45 112H317" stroke="#dcdfe3" stroke-width=".7"/>
      <path d="M45 16V144H317" fill="none" stroke="#434654"/>
      <path d="M45 144L317 16" stroke="#7e8796" stroke-dasharray="5 4"/>
      <path d="M45 136L113 111L181 86L249 68L317 43V60L249 81L181 99L113 124L45 144Z" fill="#598cb7" opacity=".2"/>
      <path d="M45 140L113 117L181 92L249 74L317 52" stroke="#365d8e" stroke-width="2.2" fill="none"/>
      <g fill="#365d8e">${[140,117,92,74,52].map((y,i)=>`<circle cx="${45+68*i}" cy="${y}" r="3.7"/>`).join('')}</g>
      <g text-anchor="middle" font-size="10" font-family="system-ui" fill="#444858">
        ${['0','0.25','0.50','0.75','1.0'].map((t,i)=>`<text x="${45+68*i}" y="159">${t}</text><text x="29" y="${147-32*i}">${t}</text>`).join('')}
        <text x="180" y="182">Reported confidence</text><text transform="translate(9 80) rotate(-90)">Accuracy</text>
      </g>
    </svg>
    <p class="caption"><strong>Figure 2.</strong> Observed accuracy by confidence bin. The dashed line represents perfect calibration.</p>
    <h2>3.3 &nbsp; Robustness checks</h2>
    <p>We vary the number of bins and repeat the evaluation across five random seeds.</p>
    <center>6</center>
  </article>`
}
function proof() {
  return `<aside class="proof"><header>${icon('page')}main.pdf<span class="spacer"></span>
    ${icon('left')}6 <span>/ 14</span>${icon('right')}<i></i>${icon('minus')} 100% ${icon('plus')}
    <span class="spacer"></span><span class="recompile">${icon('refresh')}Recompile</span>${tool('proof','close','Close PDF')}</header>
    <div class="pages">${typeset()}</div></aside>`
}
const article = [
  '\\subsection{Calibration error}',
  '\\label{sec:calibration}',
  '',
  'When a model reports 80\\% confidence, we expect four out of five',
  'of those answers to be correct. We test this relationship on a',
  'held-out set of 2,400 questions.',
  '',
  'We group predictions into $M$ bins of equal width. For each bin',
  '$B_m$, we compare accuracy with mean confidence, following',
  '\\citet{guo2017calibration}.',
  '',
  '\\begin{equation}',
  '  \\mathrm{ECE} = \\sum_{m=1}^{M} \\frac{|B_m|}{n}',
  '    \\left| \\mathrm{acc}(B_m) - \\mathrm{conf}(B_m) \\right|',
  '  \\label{eq:ece}',
  '\\end{equation}',
  '',
  'Each bin contributes in proportion to its sample count. A lower',
  'score indicates better calibration, but does not necessarily',
  'imply higher accuracy.',
  '',
  '\\begin{figure}[t]',
  '  \\centering',
  '  \\includegraphics[width=.84\\linewidth]{figures/reliability.pdf}',
  '  \\caption{Observed accuracy by confidence bin. The dashed line',
  '    represents perfect calibration.}',
  '  \\label{fig:reliability}',
  '\\end{figure}',
  '',
  '\\subsection{Robustness checks}',
  'We vary the number of bins and repeat the evaluation across',
  'five random seeds.'
]
function color(line) {
  return line.replace(/(\\[a-zA-Z%]+)|([{}$])|(\b\d+(?:,\d+)?\b)/g, (s,t,b)=>`<span class="${t?'cmd':b?'delim':'num'}">${s}</span>`)
}
function source() {
  const editing = variant===4
  const math = variant===1
  const body = article.map((text,index) => {
    let content=color(index===0 ? text.replace('Calibration error',now()) : text)
    if (index===5 && editing) content=content.replace('held-out set', '<del>sample</del><ins>held-out set</ins>')
    if (index===7 && editing) content=content.replace('bins of equal width','<mark>bins of equal width</mark>')
    if (index===17 && editing) content=content.replace('in proportion to','<ins>in proportion to</ins>')
    if (index===3 && picked) content=content.replace('we expect four out of five','<strong>we expect four out of five</strong>')
    if (index===19 && editing) content=content.replace('higher accuracy','<mark>higher accuracy</mark>')
    const anchor = [5,7,17,19].indexOf(index)
    const extra = (index===3 && picked) ? `<div class="selection">${control('chat','spark','Edit with AI')}${control('comments','chat','Comment')}${tool('pick','close','Dismiss')}</div>` : ''
    return `<div class="line ${index===12?'cursor':''} ${panel==='proof' && index>=11 && index<=15?'sync':''} ${editing&&currentNote===anchor?'chosen':''}">
      <small>${118+index}</small><code>${content||' '}</code>
      ${editing&&anchor!==-1?`<button class="pin p${anchor%2}" data-note="${anchor}">${anchor+1}</button>`:''}
      ${extra}</div>
      ${index===15 && math?`<div class="math">${equation()}<small>(3)</small></div>`:''}`
  }).join('')
  return `<section class="source">
    <header class="sourcebar">
      ${!map?tool('map','outline','Show outline'):''}
      <div class="crumb">${icon('page')}methods.tex ${icon('right')}<b>${levels[selectedSection]} &nbsp;${now()}</b></div>
      <span class="saved">${icon('check')}Saved</span>
      <span class="spacer"></span>
      ${variant===4?control('review','layers','Review 4','Review changes','pressed'):''}
      ${panel==='proof'?control('locate','target','Show in PDF','Show in PDF','pressed'):control('proof','page','PDF','Show in PDF')}
      ${panel && variant!==3 ? '' : tool('comments','chat','Comments')+tool('edits','time','Edits')+control('chat','spark','Chat')}
      ${variant!==3?tool('focus','focus','Focus mode'):tool('write','focus','Exit focus')}
    </header>
    <div class="scroller"><div class="lines">${body}</div></div>
    <div class="readout"><span>Ln 130, Col 18</span><span>UTF-8</span><span class="spacer"></span>LuaLaTeX · Auto compile off ${icon('down')}</div>
  </section>`
}
const notes = [
  ['Edit','Specify the evaluation set','Replaced “sample” with “held-out set” to distinguish it from training data.','123'],
  ['Comment','How many bins?','Give the value of M here. Is it the same for every dataset in Table 2?','125'],
  ['Edit','Simplify the explanation','Changed “as a function of” to “in proportion to” so the weighting is explicit.','135'],
  ['Comment','Accuracy vs. calibration','Add a numerical example of a well-calibrated model with low accuracy.','137']
]
function review() {
  return `<div class="changes"><header>Review <span>4</span><div class="spacer"></div>
      ${tool('prev','left','Previous annotation')}${tool('next','right','Next annotation')}${tool('hide','close','Close review')}</header>
    <div class="filter">${['review','comments','edits'].map((id,i)=>control(id,'',['All 4','Comments 2','Edits 2'][i],id,panel===id?'pressed':'')).join('')}</div>
    <div class="changes-list">${notes.map(([type,heading,copy,line],i)=>(panel==='review'||panel===type.toLowerCase()+'s')?`
      <button data-note="${i}" class="note p${i%2} ${currentNote===i?'highlight':''}">
        <span><b>${i+1}</b>${type==='Edit'?'Inline edit':'Comment'} <small>methods.tex · L${line}</small></span>
        <strong>${heading}</strong><p>${copy}</p>
        ${i===currentNote?`<em>${type==='Edit'?icon('time')+' Restore original':icon('target')+' View selection'}</em>`:''}
      </button>`:'').join('')}</div>
    </div>`
}
function chats() {
  return `<div class="agent">
    <header><i class="dot ok"></i>Check the definition ${icon('down')}<span class="spacer"></span>${icon('plus')}</header>
    <div class="agent-text">
      <small>You <span>10:42</span></small>
      <p>Does the equation match the description of the bins?</p>
      <small class="by">${icon('spark')} Codex <span>10:42</span></small>
      <p>Yes. The term <i>|B<sub>m</sub>| / n</i> weights each bin by the fraction of predictions it contains.</p>
      <p>There’s one detail a reader will need in order to reproduce the result.</p>
      <blockquote>We group predictions into M bins of equal width.</blockquote>
      <p>Specify the number of bins here, and keep the sensitivity analysis in Section 3.3.</p>
      <button data-tool="comments" class="link">${icon('target')} methods.tex · 125</button>
    </div>
    <div class="composer"><div>${icon('target')} § ${levels[selectedSection]} &nbsp;${now()}</div>
      <p>Ask about this section…</p><div><b>Ask</b> Edit<span class="spacer"></span>Codex ${icon('send')}</div></div>
  </div>`
}
function inspector() {
  if (!panel) return ''
  if (panel==='proof') return proof()
  if (variant===4 && panel!=='chat') return `<aside class="review">${review()}</aside>`
  return `<aside class="inspector"><header>
    ${['chat','comments','edits'].map((id,i)=>control(id,['spark','chat','time'][i],['Chat','Comments','Edits'][i],id,panel===id?'pressed':'')).join('')}
    <div class="spacer"></div>${tool(panel,'pane','Hide tools')}</header>${panel==='chat'?chats():review()}</aside>`
}
function draw() {
  screenEl.className='v'+variant
  const focusMap = `<aside class="chapters">${levels.map((id,i)=>`<button data-section="${i}" title="${sections[i]}" class="${i===selectedSection?'selected':''}"><i></i><span>${id} &nbsp;${sections[i]}</span></button>`).join('')}</aside>`
  screenEl.innerHTML = shell()+`<div class="body">
    ${sidebar?projects():''}${variant===2&&!sidebar?rail():''}
    ${map?outline():variant===3?focusMap:''}
    ${source()}${inspector()}</div>`+footer()
  document.querySelectorAll('[data-view]').forEach(btn=>btn.setAttribute('aria-pressed', Number(btn.dataset.view)===variant))
  document.querySelector('#explain').textContent=captions[variant-1]
}
function choose(n) {
  variant=n; sidebar=innerWidth>1310 && (n===1 || n===4); map=n===1 && innerWidth>920; picked=n===3; currentNote=1; selectedSection=4
  panel=[null,'chat','proof',null,'review'][n]
  draw()
}
function showNote(index) {
  currentNote=index
  draw()
  document.querySelector('.line.chosen')?.scrollIntoView({block:'nearest'})
  document.querySelector('.note.highlight')?.scrollIntoView({block:'nearest'})
}
const query=new URLSearchParams(location.search)
if(query.has('capture')) document.body.classList.add('capture')
choose([1,2,3,4].includes(+query.get('view'))?+query.get('view'):1)
document.addEventListener('click',event=>{
  const button=event.target.closest('button')
  if(!button) return
  const {view,tool:action,section,note}=button.dataset
  if (view) return choose(+view)
  if (action==='keys') return keys.showModal()
  if (action==='close') return keys.close()
  if (section!==undefined) selectedSection=+section
  if (note!==undefined) {
    if (panel!=='comments' && panel!=='edits') panel='review'
    return showNote(+note)
  }
  if (action==='prev'||action==='next') {
    const step=panel==='review'?1:2
    return showNote((currentNote+4+(action==='prev'?-step:step))%4)
  }
  if (action==='write') return choose(1)
  if (action==='focus') return choose(3)
  if (action==='locate') {
    for (const el of document.querySelectorAll('.print-eq,.line.cursor')) {
      el.scrollIntoView({block:'center'})
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
        el.animate([{opacity:0.4},{opacity:1}],{duration:300})
    }
    return
  }
  if (action==='projects') {
    sidebar=!sidebar
    if (innerWidth<=1310 && sidebar) map=false
  }
  if (action==='map') {
    map=!map
    if (innerWidth<=1310 && map) sidebar=false
  }
  if (action==='pick') picked=!picked
  if (action==='hide') panel=null
  if (['proof','comments','edits','chat','review'].includes(action)) {
    panel=panel===action&&!button.closest('.filter')?null:action
    if (panel==='comments') currentNote=1
    if (panel==='edits') currentNote=0
  }
  draw()
})
document.addEventListener('keydown',event=>{
  if (keys.open||event.metaKey||event.ctrlKey||event.altKey) return
  if (/^[1-4]$/.test(event.key)) choose(+event.key)
  if (event.key==='?') keys.showModal()
  if (event.key==='Escape') { if(panel) panel=null; else if(picked) picked=false; else map=false; draw() }
})
