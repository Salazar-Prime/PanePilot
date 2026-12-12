// Synthetic responses only; this executable never contacts a host or executes
// payload paths. Exact production Python readers are covered by unit fixtures.
exports.respond = function respond(script, payload, fixtureRoot) {
  const fs = require('node:fs')
  const path = require('node:path')
  const requested = payload.path ?? ('/' + (payload.relativePath ?? '').replace(/^\//, ''))
  const entry = (name, kind = 'file') => ({ name, kind, path: '/fixture/remote/' + name,
    size: kind === 'file' ? 128 : null, modifiedAt: '2026-12-10T12:00:00Z', symlink: false })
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
    if (!['~', '/', '/fixture', '/fixture/remote', '/fixture/remote/child', '/fixture/remote/many'].includes(requested)) {
      process.stderr.write('Folder not found.'); process.exitCode = 1; return true
    }
    const current = requested === '~' ? '/fixture/remote' : requested
    const entries = current === '/fixture/remote' ? [entry('child', 'directory'), entry('many', 'directory'), entry('README.md'), entry('guide.md'), entry('paper.pdf'), entry('pixel.svg'), entry('slow.txt'), ...Array.from(sources.keys(), name => entry(name)), ...(payload.showHidden ? [entry('.hidden')] : [])]
      : current === '/fixture/remote/many' ? Array.from({ length: 5000 }, (_, index) => entry(`file-${index}.txt`))
        : current === '/fixture/remote/child' ? [] : [{ ...entry('remote', 'directory'), path: '/fixture/remote' }]
    json({ path: current, homePath: '/fixture/remote', parentPath: current === '/' ? null : path.posix.dirname(current), entries, truncated: current.endsWith('/many') })
    return true
  }
  if (script.includes('mimes =') && requested.startsWith('/fixture/remote/')) {
    const name = path.posix.basename(requested)
    if (sources.has(name)) {
      json({ path: requested, content: sources.get(name), binary: false, truncated: false, imageMimeType: null, imageDataUrl: null })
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
