import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import type { Connection, PdfDocument } from '../shared/types'
import type { LatexPdfLocation, LatexSourceLocation, LatexSyncIdentity } from '../shared/latexIntelligence'
import { normalizeProjectRelativePath } from './latex-paths'
import { runRemotePythonAsync } from './remote-file-service'

const exec = promisify(execFile)
const decompress = promisify(gunzip)
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const stale = 'Source navigation is out of date. Recompile the PDF, then try Show in PDF again.'
const missing = 'SyncTeX data is unavailable. Recompile in PanePilot to enable Show in PDF.'

export function validateSourceLocation(location: LatexSourceLocation): LatexSourceLocation {
  if (!location || typeof location.path !== 'string' || location.path.length > 1024 || /[\x00-\x1f]/.test(location.path) ||
      !Number.isSafeInteger(location.line) || location.line < 1 || location.line > 1_000_000 ||
      !Number.isSafeInteger(location.column) || location.column < 1 || location.column > 1_000_000) throw Error('Choose a valid LaTeX source position.')
  return { ...location, path: normalizeProjectRelativePath(location.path, 'LaTeX source', { extension: '.tex' }) }
}

export function parseSyncTexOutput(output: string): LatexPdfLocation {
  const records = output.split(/(?=^Page:)/m)
  for (const record of records) {
    const field = (name: string) => Number(new RegExp(`^${name}:\\s*([-+\\d.eE]+)\\s*$`, 'm').exec(record)?.[1] ?? NaN)
    const page = field('Page'), x = field('h'), bottom = field('v'), width = field('W'), height = field('H')
    if (!Number.isSafeInteger(page) || page < 1 || page > 100_000) continue
    const left = Number.isFinite(x) ? x : field('x')
    const top = Number.isFinite(bottom) ? bottom - (Number.isFinite(height) ? height : 0) : field('y')
    if (![left, top].every((n) => Number.isFinite(n) && Math.abs(n) < 100_000)) continue
    return { page, x: Math.max(0, left), y: Math.max(0, top),
      width: Math.max(8, Math.min(2000, Number.isFinite(width) ? width : 120)),
      height: Math.max(8, Math.min(2000, Number.isFinite(height) ? height : 14)) }
  }
  throw Error('No typeset location was found for this line. Try a line of text or an equation, then recompile if needed.')
}

async function boundedFile(root: string, path: string, limit: number) {
  const target = await fs.realpath(resolve(root, path))
  if (!target.startsWith(root.endsWith(sep) ? root : root + sep)) throw Error('The requested file is outside the project folder.')
  const fd = await fs.open(target, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const before = await fd.stat({ bigint: true })
    if (!before.isFile() || before.size > BigInt(limit)) throw Error('SyncTeX project files exceed the supported size limit.')
    const buffer = Buffer.alloc(Number(before.size) + 1)
    const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0)
    const after = await fd.stat({ bigint: true })
    if (bytesRead !== Number(before.size) || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw Error(stale)
    return { target, bytes: buffer.subarray(0, bytesRead), stat: after }
  } finally { await fd.close() }
}

async function artifacts(root: string, mainFile: string, includeInputs = false) {
  const canonical = await fs.realpath(root)
  const pdf = await boundedFile(canonical, mainFile.replace(/\.tex$/i, '.pdf'), 32 * 1024 * 1024)
  const candidates = []
  for (const extension of ['.synctex.gz', '.synctex']) {
    try { candidates.push(await boundedFile(canonical, mainFile.replace(/\.tex$/i, extension), 8 * 1024 * 1024)) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
  candidates.sort((a, b) => a.stat.mtimeNs > b.stat.mtimeNs ? -1 : 1)
  const sidecar = candidates[0]
  if (!sidecar) throw Error(missing)
  const expanded = sidecar.target.endsWith('.gz') ? await decompress(sidecar.bytes, { maxOutputLength: 32 * 1024 * 1024 }) : sidecar.bytes
  return { canonical, pdf, sidecar, inputs: includeInputs ? expanded.toString('utf8') : '' }
}

/** Use TeX's exact recorded spelling. Absolute normalization alone loses
 * included paths such as ./../chapter.tex when querying private PDF copies. */
export function syncTexInputName(text: string, pdfPath: string, sourcePath: string, requestedPath: string): string {
  for (const match of text.matchAll(/^Input:\d+:(.+)$/gm)) {
    const name = match[1].trimEnd()
    if (name.length > 4096 || /[\x00-\x1f]/.test(name)) continue
    const candidate = resolve(dirname(pdfPath), name)
    if (candidate === sourcePath || candidate === requestedPath) return name
  }
  throw Error('This source file is not in the displayed build. Recompile, then try Show in PDF again.')
}

export const REMOTE_SYNCTEX = String.raw`
import gzip, hashlib, json, os, resource, shutil, stat, subprocess, sys, tempfile
p=json.load(sys.stdin); root=os.path.realpath(os.path.expanduser(p['root']))
stale='Source navigation is out of date. Recompile the PDF, then try Show in PDF again.'
def read(path,limit):
    target=os.path.realpath(os.path.join(root,path))
    if os.path.commonpath([root,target])!=root or target==root: raise RuntimeError('The requested file is outside the project folder.')
    fd=os.open(target,os.O_RDONLY|os.O_NONBLOCK|getattr(os,'O_NOFOLLOW',0))
    try:
        before=os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_size>limit: raise RuntimeError('SyncTeX project files exceed the supported size limit.')
        with os.fdopen(os.dup(fd),'rb') as f: data=f.read(limit+1)
        after=os.fstat(fd)
        if len(data)!=before.st_size or (before.st_size,before.st_mtime_ns,before.st_ctime_ns)!=(after.st_size,after.st_mtime_ns,after.st_ctime_ns): raise RuntimeError(stale)
        return target,data,after
    finally: os.close(fd)
def digest(data): return hashlib.sha256(data).hexdigest()
def artifacts(want_inputs=False):
    pdf=read(p['mainFile'][:-4]+'.pdf',33554432); candidates=[]
    for extension in ['.synctex.gz','.synctex']:
        try: candidates.append(read(p['mainFile'][:-4]+extension,8388608))
        except FileNotFoundError: pass
    if not candidates: raise RuntimeError('SyncTeX data is unavailable. Recompile in PanePilot to enable Show in PDF.')
    sidecar=max(candidates,key=lambda file:file[2].st_mtime_ns)
    expanded=sidecar[1]
    if sidecar[0].endswith('.gz'):
        import io
        with gzip.GzipFile(fileobj=io.BytesIO(sidecar[1])) as f:
            expanded=f.read(33554433)
            if len(expanded)>33554432: raise RuntimeError('SyncTeX data exceeds the supported size limit.')
    if digest(pdf[1])!=p['pdfHash']: raise RuntimeError(stale)
    return pdf,sidecar,(expanded.decode('utf-8',errors='replace') if want_inputs else '')
pdf,sidecar,inputs=artifacts(p['operation']=='view'); sidecar_hash=digest(sidecar[1])
if p['operation']=='identity': result=dict(sidecarHash=sidecar_hash)
else:
    if sidecar_hash!=p['sidecarHash']: raise RuntimeError(stale)
    source=read(p['location']['path'],1048576)
    if source[2].st_mtime_ns>pdf[2].st_mtime_ns: raise RuntimeError(stale)
    import re
    input_name=None
    for match in re.finditer(r'^Input:\d+:(.+)$',inputs,re.M):
        name=match.group(1).rstrip()
        if len(name)>4096 or any(ord(c)<32 for c in name): continue
        candidate=os.path.normpath(os.path.join(os.path.dirname(pdf[0]),name))
        if candidate in [source[0],os.path.normpath(os.path.join(root,p['location']['path']))]:
            input_name=name; break
    if input_name is None: raise RuntimeError('This source file is not in the displayed build. Recompile, then try Show in PDF again.')
    env=dict(os.environ); env.pop('SYNCTEX_VIEWER',None); env.pop('SYNCTEX_EDITOR',None)
    env['PATH']=env.get('PATH','')+':/Library/TeX/texbin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'
    executable=shutil.which('synctex',path=env['PATH'])
    if not executable: raise RuntimeError('Install the SyncTeX command-line tool on this project machine, then try again.')
    with tempfile.TemporaryDirectory(prefix='panepilot-synctex-') as temporary:
        output=os.path.join(temporary,os.path.basename(pdf[0]))
        extension='.synctex.gz' if sidecar[0].endswith('.gz') else '.synctex'
        for path,data in [(output,pdf[1]),(output[:-4]+extension,sidecar[1])]:
            fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
            with os.fdopen(fd,'wb') as f: f.write(data)
        command=[executable,'view','-i',str(p['location']['line'])+':'+str(p['location']['column'])+':'+input_name,'-o',output]
        # Never let SYNCTEX_VIEWER or -x execute a viewer command. Only query
        # private copies: synctex may delete competing sidecars during lookup.
        with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
            run=subprocess.run(command,cwd=os.path.dirname(pdf[0]),env=env,stdout=stdout,stderr=stderr,timeout=8,
                preexec_fn=lambda:resource.setrlimit(resource.RLIMIT_FSIZE,(524288,524288)))
            stdout.seek(0); text=stdout.read(262145)
            if len(text)>262144: raise RuntimeError('The SyncTeX result is too large.')
            if run.returncode: raise RuntimeError('SyncTeX could not locate this source position. Recompile and try again.')
    after_pdf,after_sidecar,_=artifacts(); after_source=read(p['location']['path'],1048576)
    if digest(after_sidecar[1])!=sidecar_hash or digest(after_source[1])!=digest(source[1]): raise RuntimeError(stale)
    result=dict(output=text.decode('utf-8',errors='replace'))
print(json.dumps(result))
`

export async function captureSyncIdentity(root: string, connection: Connection, mainFile: string, projectId: string, pdf: PdfDocument): Promise<LatexSyncIdentity | undefined> {
  const pdfHash = hash(Buffer.from(pdf.dataBase64, 'base64'))
  try {
    let sidecarHash: string
    if (connection.kind === 'ssh') {
      sidecarHash = (await runRemotePythonAsync<{ sidecarHash: string }>(connection.sshAlias ?? connection.name, REMOTE_SYNCTEX,
        { operation: 'identity', root, mainFile, pdfHash }, 512 * 1024, 15_000)).sidecarHash
    } else {
      const files = await artifacts(root, mainFile)
      if (hash(files.pdf.bytes) !== pdfHash) return undefined
      sidecarHash = hash(files.sidecar.bytes)
    }
    return { projectId, pdfHash, sidecarHash }
  } catch { return undefined } // A missing/old sidecar must never prevent reading the PDF.
}

export async function locateSourceInPdf(root: string, connection: Connection, mainFile: string, projectId: string,
  snapshot: PdfDocument, requested: LatexSourceLocation): Promise<LatexPdfLocation> {
  const location = validateSourceLocation(requested)
  const identity = snapshot.syncIdentity
  if (!identity || identity.projectId !== projectId) throw Error(missing)
  if (snapshot.path !== mainFile.replace(/\.tex$/i, '.pdf')) throw Error(stale)
  if (connection.kind === 'ssh') {
    const result = await runRemotePythonAsync<{ output: string }>(connection.sshAlias ?? connection.name, REMOTE_SYNCTEX,
      { operation: 'view', root, mainFile, ...identity, location }, 512 * 1024, 30_000)
    return parseSyncTexOutput(result.output)
  }
  const files = await artifacts(root, mainFile, true)
  if (hash(files.pdf.bytes) !== identity.pdfHash || hash(files.sidecar.bytes) !== identity.sidecarHash) throw Error(stale)
  const source = await boundedFile(files.canonical, location.path, 1024 * 1024)
  if (source.stat.mtimeNs > files.pdf.stat.mtimeNs) throw Error(stale)
  const inputName = syncTexInputName(files.inputs, files.pdf.target, source.target, resolve(files.canonical, location.path))
  const directory = await fs.mkdtemp(join(tmpdir(), 'panepilot-synctex-'))
  try {
    await fs.chmod(directory, 0o700)
    const output = join(directory, basename(files.pdf.target))
    const extension = files.sidecar.target.endsWith('.gz') ? '.synctex.gz' : '.synctex'
    await fs.writeFile(output, files.pdf.bytes, { mode: 0o600, flag: 'wx' })
    await fs.writeFile(output.replace(/\.pdf$/i, extension), files.sidecar.bytes, { mode: 0o600, flag: 'wx' })
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${process.env.PATH ?? ''}:/Library/TeX/texbin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin` }
    delete env.SYNCTEX_VIEWER; delete env.SYNCTEX_EDITOR
    let stdout: string
    try {
      ({ stdout } = await exec('synctex', ['view', '-i', `${location.line}:${location.column}:${inputName}`, '-o', output],
        { cwd: dirname(files.pdf.target), env, encoding: 'utf8', timeout: 8000, maxBuffer: 256 * 1024 }))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error('Install the SyncTeX command-line tool on this project machine, then try again.')
      throw Error('SyncTeX could not locate this source position. Recompile and try again.')
    }
    const after = await artifacts(root, mainFile)
    const afterSource = await boundedFile(files.canonical, location.path, 1024 * 1024)
    if (hash(after.pdf.bytes) !== identity.pdfHash || hash(after.sidecar.bytes) !== identity.sidecarHash || hash(afterSource.bytes) !== hash(source.bytes)) throw Error(stale)
    return parseSyncTexOutput(stdout)
  } finally { await fs.rm(directory, { recursive: true, force: true }) }
}
