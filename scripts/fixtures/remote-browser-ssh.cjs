// Synthetic responses only; this executable never contacts a host or executes
// payload paths. Exact production Python readers are covered by unit fixtures.
exports.respondUpload = function respondUpload(script, data, fixtureRoot) {
  if (!script.includes('.panepilot-upload-')) return false
  const split = data.indexOf('\n')
  const header = JSON.parse(data.slice(0, split))
  const body = data.slice(split + 1)
  if (header.root !== '/' || header.directory !== 'fixture/remote' || header.size !== Buffer.byteLength(body)) process.exit(94)
  if (header.name === 'wait.txt' || header.name === 'finish.txt') {
    process.stdout.write(JSON.stringify({ bytes: 1 }) + '\n')
    const release = require('node:path').join(fixtureRoot, 'finish-upload')
    const timer = setInterval(() => {
      if (header.name === 'finish.txt' && require('node:fs').existsSync(release)) {
        clearInterval(timer)
        process.stdout.write(JSON.stringify({ bytes: header.size, path: '/fixture/remote/finish.txt' }) + '\n')
      }
    }, 25)
    setTimeout(() => process.exit(95), 15000).unref()
    return true
  }
  if (header.name !== 'draft.txt' || body !== 'Saved files source.\n') process.exit(96)
  require('node:fs').writeFileSync(require('node:path').join(fixtureRoot, 'uploaded.txt'), body, { flag: 'wx' })
  process.stdout.write(JSON.stringify({ bytes: header.size, path: '/fixture/remote/draft.txt' }) + '\n')
  return true
}

exports.respond = function respond(script, payload, fixtureRoot) {
  const fs = require('node:fs')
  const path = require('node:path')
  const requested = payload.path ?? ('/' + (payload.relativePath ?? '').replace(/^\//, ''))
  const entry = (name, kind = 'file') => ({ name, kind, path: '/fixture/remote/' + name,
    size: kind === 'file' ? 128 : null, modifiedAt: '2026-12-10T12:00:00Z', symlink: false, revision: 'fixture-' + name })
  const copyState = path.join(fixtureRoot, 'remote-copy-state')
  const copy = fs.existsSync(copyState) ? fs.readFileSync(copyState, 'utf8') : ''
  if (script.includes('def rename_exclusive()')) {
    if (payload.directory !== '/fixture/remote' || payload.revision !== 'fixture-' + payload.source) process.exit(97)
    if (payload.action === 'duplicate' && payload.source === 'README.md' && !copy && payload.name === 'README copy.md') {
      fs.writeFileSync(copyState, 'README copy.md')
    } else if (payload.action === 'rename' && payload.source === copy && payload.name === 'Renamed.md') {
      fs.writeFileSync(copyState, 'Renamed.md')
    } else if (payload.action === 'delete' && payload.source === copy && copy === 'Renamed.md') {
      fs.writeFileSync(copyState, '')
    } else process.exit(98)
    process.stdout.write('{}')
    return true
  }
  const markdown = '# Remote project\n\nPreview your files without a manual download.\n\n## Release checklist\n\n- [x] Browse the remote filesystem\n- [x] Keep the main workspace open\n- [ ] Review the PDF\n\n| Document | Format |\n| --- | --- |\n| Manuscript | PDF |\n| Notes | Markdown |\n\n[Read the guide](guide.md)\n\n![Pixel](pixel.svg)\n\n<script>window.remoteInjected=true</script>'
  const sources = new Map([
    ['report.py', [
      'from pathlib import Path',
      '',
      'def collect_reports(folder: Path, limit: int = 10):',
      '    # Show the newest reports first.',
      '    files = folder.glob("*.pdf")',
      '    recent = sorted(files, key=lambda f: f.stat().st_mtime, reverse=True)',
      '    return [file.name for file in recent[:limit]]',
      '',
      'if __name__ == "__main__":',
      '    for title in collect_reports(Path("reports")):',
      '        print(title)', ''
    ].join('\r\n')],
    ['index.html', '<script>window.remoteInjected=true</script><img src="missing">\n'],
    ['notes.tex', '\\section{Results}\nAccuracy 95\\% and rising. % Source only\n'],
    ['raw.unknown', '<strong>Plain text</strong>']
  ])
  const json = value => process.stdout.write(JSON.stringify(value))
  if (script.includes('homePath') && script.includes('showHidden')) {
    if (requested === '/fixture/protected') {
      process.stderr.write('Permission denied.'); process.exitCode = 1; return true
    }
    if (!['~', '/', '/fixture', '/fixture/remote', '/fixture/remote/child', '/fixture/remote/many'].includes(requested)) {
      process.stderr.write('Folder not found.'); process.exitCode = 1; return true
    }
    const current = requested === '~' ? '/fixture/remote' : requested
    const entries = current === '/fixture/remote' ? [entry('child', 'directory'), entry('many', 'directory'), entry('README.md'), entry('guide.md'), entry('paper.pdf'), entry('pixel.svg'), entry('slow.txt'), ...Array.from(sources.keys(), name => entry(name)), ...(payload.showHidden ? [entry('.hidden')] : [])]
      : current === '/fixture/remote/many' ? Array.from({ length: 5000 }, (_, index) => entry(`file-${index}.txt`))
        : current === '/fixture/remote/child' ? [] : [{ ...entry('remote', 'directory'), path: '/fixture/remote' }]
    if (current === '/fixture/remote' && fs.existsSync(path.join(fixtureRoot, 'uploaded.txt'))) entries.push(entry('draft.txt'))
    if (current === '/fixture/remote' && copy) entries.splice(3, 0, entry(copy))
    json({ path: current, homePath: '/fixture/remote', parentPath: current === '/' ? null : path.posix.dirname(current), entries, truncated: current.endsWith('/many') })
    return true
  }
  if (script.includes('mimes =') && requested.startsWith('/fixture/remote/')) {
    const name = path.posix.basename(requested)
    if (sources.has(name)) {
      json({ path: requested, content: sources.get(name), binary: false, truncated: false, imageMimeType: null, imageDataUrl: null })
      return true
    }
    if (copy && name === copy) {
      json({ path: requested, content: markdown, binary: false, truncated: false, imageMimeType: null, imageDataUrl: null })
      return true
    }
    if (!['README.md', 'guide.md', 'pixel.svg', 'slow.txt'].includes(name)) { process.stderr.write('File not found.'); process.exitCode = 1; return true }
    const image = name === 'pixel.svg'
    const result = { path: requested, content: image ? '' : name === 'README.md' ? markdown : name === 'slow.txt' ? 'Old slow preview' : '# Guide\n\nREMOTE_GUIDE_OK',
      binary: image, truncated: false, imageMimeType: image ? 'image/svg+xml' : null,
      imageDataUrl: image ? 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#8bcebc"/></svg>').toString('base64') : null }
    if (name === 'slow.txt') setTimeout(() => json(result), 450)
    else json(result)
    return true
  }
  if (payload.root === '/' && requested === '/fixture/remote/paper.pdf' && payload.maxBytes) {
    const data = fs.readFileSync(path.join(fixtureRoot, 'projects/terminal/report.pdf'))
    json({ size: data.length, modifiedAt: '2026-12-10T12:00:00Z', dataBase64: data.toString('base64') })
    return true
  }
  if (payload.root === '/' && script.includes('count += len(chunk)') && requested.startsWith('/fixture/remote/')) {
    if (requested.endsWith('/slow.txt')) { process.stdout.write('Partial transfer'); setTimeout(() => process.stdout.write('finished'), 10_000) }
    else process.stdout.write('REMOTE_DOWNLOAD_OK')
    return true
  }
  return false
}

// Simulate the wire protocol without evaluating the SSH command or invoking
// sudo. Transport tests separately run the actual helper unprivileged.
exports.respondSudo = function respondSudo(command, fixtureRoot) {
  const prompt = command.match(/^exec \/usr\/bin\/sudo -k -S -p '(PANEPILOT_SUDO_[a-f0-9]+)' -- \/usr\/bin\/python3 /)?.[1]
  if (!prompt) return false
  const input = require('node:readline').createInterface({ input: process.stdin })
  const send = value => process.stdout.write(JSON.stringify(value) + '\n')
  const root = '/fixture/protected'
  const date = '2026-12-17T12:00:00Z'
  const files = ['protected.txt', 'paper.pdf']
  let authenticated = false
  let initialized = false
  process.stderr.write(prompt)
  input.on('line', line => {
    if (!authenticated) {
      if (line !== 'fixture-sudo-only') { process.stderr.write(prompt); input.close(); process.exit(1) }
      authenticated = true
      send({ ready: true })
      return
    }
    const p = JSON.parse(line)
    if (!initialized && p.op === 'init' && p.root === root) {
      initialized = true
      send({ ok: true })
    } else if (initialized && p.op === 'list' && p.path === root) {
      send({ ok: true, value: { path: root, parentPath: '/fixture', homePath: '~', truncated: false,
        entries: files.map(name => ({ name, path: root + '/' + name, kind: 'file', size: 43, modifiedAt: date, symlink: false })) } })
    } else if (initialized && p.op === 'preview' && p.path === root + '/protected.txt') {
      send({ ok: true, value: { path: p.path, content: 'ELEVATED_PREVIEW_OK', binary: false, truncated: false, imageMimeType: null, imageDataUrl: null } })
    } else if (initialized && ['pdf', 'download'].includes(p.op) && files.some(name => p.path === root + '/' + name)) {
      const bytes = p.path.endsWith('.pdf') ? require('node:fs').readFileSync(require('node:path').join(fixtureRoot, 'projects/terminal/report.pdf')) : Buffer.from('ELEVATED_DOWNLOAD_OK')
      send({ chunk: bytes.toString('base64') })
      send({ ok: true, value: { modifiedAt: date } })
    } else send({ error: 'Permission denied.' })
  })
  return true
}
