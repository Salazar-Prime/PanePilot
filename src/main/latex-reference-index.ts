import { constants, promises as fs } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type { Connection } from '../shared/types'
import { parseBibliography, sourceReferences, type LatexCompletionIndex } from '../shared/latexIntelligence'
import { runRemotePythonAsync } from './remote-file-service'

interface Scan { files: Array<{ path: string; content: string }>; truncated: boolean }
const BYTE_LIMIT = 8 * 1024 * 1024
const FILE_LIMIT = 256
const ENTRY_LIMIT = 20_000

export async function localReferenceFiles(root: string): Promise<Scan> {
  const canonical = await fs.realpath(root)
  const result: Scan = { files: [], truncated: false }
  let entries = 0, bytes = 0
  async function visit(directory: string, depth: number): Promise<void> {
    if (depth > 32 || entries >= ENTRY_LIMIT || result.files.length >= FILE_LIMIT) { result.truncated = true; return }
    const stream = await fs.opendir(directory).catch(() => { result.truncated = true; return null })
    if (!stream) return
    for await (const entry of stream) {
      if (++entries > ENTRY_LIMIT || result.files.length >= FILE_LIMIT) { result.truncated = true; break }
      if (entry.name.startsWith('.') || ['node_modules', 'vendor'].includes(entry.name) || entry.isSymbolicLink()) continue
      const target = resolve(directory, entry.name)
      if (entry.isDirectory()) { await visit(target, depth + 1); continue }
      if (!entry.isFile() || !/\.(bib|tex)$/i.test(entry.name)) continue
      let handle: Awaited<ReturnType<typeof fs.open>> | null = null
      try {
        const actual = await fs.realpath(target)
        if (!actual.startsWith(canonical.endsWith(sep) ? canonical : canonical + sep)) continue
        handle = await fs.open(actual, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
        const before = await handle.stat({ bigint: true })
        if (!before.isFile() || before.size > 1024n * 1024n || bytes + Number(before.size) > BYTE_LIMIT) { result.truncated = true; continue }
        const buffer = Buffer.alloc(Number(before.size) + 1)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        const after = await handle.stat({ bigint: true })
        if (bytesRead !== Number(before.size) || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || before.size !== after.size) { result.truncated = true; continue }
        const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))
        if (content.includes('\0')) continue
        bytes += bytesRead
        result.files.push({ path: relative(canonical, actual).split(sep).join('/'), content })
      } catch { result.truncated = true } finally { await handle?.close() }
    }
  }
  await visit(canonical, 0)
  return result
}

export const REMOTE_REFERENCE_FILES = String.raw`
import base64, json, os, stat, sys
p=json.load(sys.stdin)
root=os.path.realpath(os.path.expanduser(p['root']))
files=[]; entries=0; total=0; truncated=False
def visit(directory, depth):
    global entries,total,truncated
    if depth>32 or entries>=20000 or len(files)>=256:
        truncated=True; return
    try: stream=os.scandir(directory)
    except OSError:
        truncated=True; return
    with stream:
        for entry in stream:
            entries+=1
            if entries>20000 or len(files)>=256:
                truncated=True; break
            if entry.name.startswith('.') or entry.name in ['node_modules','vendor'] or entry.is_symlink(): continue
            if entry.is_dir(follow_symlinks=False):
                visit(entry.path,depth+1); continue
            if not entry.is_file(follow_symlinks=False) or os.path.splitext(entry.name)[1].lower() not in ['.bib','.tex']: continue
            fd=None
            try:
                target=os.path.realpath(entry.path)
                if os.path.commonpath([root,target])!=root: continue
                fd=os.open(target,os.O_RDONLY|os.O_NONBLOCK|getattr(os,'O_NOFOLLOW',0)); before=os.fstat(fd)
                if not stat.S_ISREG(before.st_mode) or before.st_size>1048576 or total+before.st_size>8388608:
                    truncated=True; continue
                with os.fdopen(os.dup(fd),'rb') as f: data=f.read(1048577)
                after=os.fstat(fd)
                if len(data)!=before.st_size or (before.st_size,before.st_mtime_ns,before.st_ctime_ns)!=(after.st_size,after.st_mtime_ns,after.st_ctime_ns):
                    truncated=True; continue
                content=data.decode('utf-8')
                if '\x00' in content: continue
                total+=len(data); files.append(dict(path=os.path.relpath(target,root).replace(os.sep,'/'),content=content))
            except (OSError,UnicodeError): truncated=True
            finally:
                if fd is not None: os.close(fd)
visit(root,0)
print(json.dumps(dict(files=files,truncated=truncated)))
`

export async function readReferenceIndex(root: string, connection: Connection): Promise<LatexCompletionIndex> {
  const scan = connection.kind === 'local' ? await localReferenceFiles(root)
    : await runRemotePythonAsync<Scan>(connection.sshAlias ?? connection.name, REMOTE_REFERENCE_FILES, { root }, 24 * 1024 * 1024, 30_000)
  const index: LatexCompletionIndex = { citations: [], labels: [], files: scan.files.length, truncated: scan.truncated, warnings: [] }
  const citations = new Set<string>(), labels = new Set<string>()
  let outputBytes = 0
  for (const file of scan.files.sort((a, b) => a.path.localeCompare(b.path))) {
    const references = /\.bib$/i.test(file.path)
      ? { citations: parseBibliography(file.content, file.path), labels: [] }
      : sourceReferences(file.content, file.path)
    for (const type of ['citations', 'labels'] as const) {
      const seen = type === 'citations' ? citations : labels
      for (const item of references[type]) {
        if (seen.has(item.key)) continue
        const size = Buffer.byteLength(JSON.stringify(item))
        if (citations.size + labels.size >= 5000 || outputBytes + size > 1024 * 1024) { index.truncated = true; break }
        outputBytes += size; seen.add(item.key)
        if (type === 'citations') index.citations.push(item as typeof index.citations[number])
        else index.labels.push(item)
      }
    }
    await setImmediate() // Large bibliographies must yield to Electron's event loop.
  }
  if (index.truncated) index.warnings.push('Project references are partial: scan limits or unreadable files were encountered.')
  return index
}

/** Small project-scoped TTL cache; concurrent panes share a single host scan. */
export class LatexReferenceIndex {
  private entries = new Map<string, { expires: number; value: Promise<LatexCompletionIndex> }>()
  private active = 0
  private queued: Array<() => void> = []
  private scan(root: string, connection: Connection): Promise<LatexCompletionIndex> {
    if (this.queued.length >= 24) return Promise.reject(Error('Project reference scans are busy. Suggestions will retry shortly.'))
    return new Promise((resolve, reject) => {
      const run = () => {
        this.active++
        void readReferenceIndex(root, connection).then(resolve, reject).finally(() => {
          this.active--; this.queued.shift()?.()
        })
      }
      if (this.active < 2) run()
      else this.queued.push(run)
    })
  }
  read(root: string, connection: Connection): Promise<LatexCompletionIndex> {
    const key = `${connection.id}\0${root}`
    const previous = this.entries.get(key)
    if (previous && previous.expires > Date.now()) return previous.value
    const value = this.scan(root, connection)
    const entry = { expires: Infinity, value }
    this.entries.delete(key); this.entries.set(key, entry)
    while (this.entries.size > 24) this.entries.delete(this.entries.keys().next().value!)
    void value.then(() => { entry.expires = Date.now() + 15_000 }, () => { if (this.entries.get(key) === entry) this.entries.delete(key) })
    return value
  }
}
