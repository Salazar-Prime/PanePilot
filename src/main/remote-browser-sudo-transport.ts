import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { open, rename, unlink } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { FilePreview } from '../shared/types'
import type { RemoteBrowserListing } from '../shared/remoteBrowser'
import { sudoBrowserScript } from './remote-browser-sudo-helper'

const LINE_LIMIT = 8 * 1024 * 1024
const QUEUE_LIMIT = 34
const READ_MS = 20_000
const DOWNLOAD_MS = 15 * 60_000
const PDF_LIMIT = 32 * 1024 * 1024
type Message = Record<string, unknown>
class RemoteReadError extends Error {}

class Lines {
  private buffer = Buffer.alloc(0)
  private iterator: AsyncIterator<Buffer | string>
  constructor(stream: NodeJS.ReadableStream) {
    this.iterator = (stream as NodeJS.ReadableStream & AsyncIterable<Buffer | string>)[Symbol.asyncIterator]()
  }
  async next(): Promise<Message> {
    while (true) {
      const index = this.buffer.indexOf(10)
      if (index >= 0) {
        if (index > LINE_LIMIT) throw new Error('Invalid remote browser response framing.')
        const line = this.buffer.subarray(0, index)
        this.buffer = this.buffer.subarray(index + 1)
        const message: unknown = JSON.parse(line.toString('utf8'))
        if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('Invalid remote browser response.')
        return message as Message
      }
      if (this.buffer.length > LINE_LIMIT) throw new Error('Invalid remote browser response framing.')
      const item = await this.iterator.next()
      if (item.done) throw new Error('The remote browser connection closed.')
      this.buffer = Buffer.concat([this.buffer, Buffer.isBuffer(item.value) ? item.value : Buffer.from(item.value)])
    }
  }
  clear(): void { this.buffer = Buffer.alloc(0) }
}

function rootPath(value: string): string {
  if (typeof value !== 'string' || !value.startsWith('/') || /[\0\r\n]/.test(value)) throw new Error('A normalized absolute folder path is required.')
  const normalized = posix.normalize(value).replace(/\/$/, '')
  if (!normalized || normalized.length > 4096) throw new Error('Choose a folder below the filesystem root.')
  return normalized
}
function parseChunk(m: Message): Buffer {
  if (typeof m.chunk !== 'string' || !m.chunk.length || m.chunk.length > 87384 ||
      m.chunk.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(m.chunk)) throw new Error('Invalid remote file transfer chunk.')
  return Buffer.from(m.chunk, 'base64')
}

export class SudoBrowserTransport {
  readonly root: string
  private readonly lines: Lines
  private closed = false
  private notified = false
  private stderr = ''
  private password: string | null
  private challengeCount = 0
  private authenticating = true
  private queue: Array<{ signal: AbortSignal; run: () => Promise<unknown>; resolve: (v: unknown) => void; reject: (e: Error) => void }> = []
  private busy = false
  private removeLifetimeListener = () => {}
  private constructor(private readonly child: ChildProcessWithoutNullStreams, root: string, password: string, private readonly sentinel: string, private readonly onClose: () => void) {
    this.root = root; this.password = password; this.lines = new Lines(child.stdout)
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (s: string) => this.stderrData(s))
    child.on('error', () => this.close())
    child.on('close', () => this.close())
    child.stdin.on('error', () => this.close())
  }
  static async open(alias: string, root: string, password: string, signal: AbortSignal, onClose: () => void): Promise<SudoBrowserTransport> {
    const normalized = rootPath(root)
    if (typeof alias !== 'string' || !alias || alias.startsWith('-') || /[\0\r\n]/.test(alias)) throw new Error('Invalid SSH alias.')
    if (Buffer.byteLength(password, 'utf8') > 1024 || /[\0\r\n]/.test(password)) throw new Error('The sudo password is invalid.')
    if (signal.aborted) throw new Error('Sudo access was cancelled.')
    const sentinel = `PANEPILOT_SUDO_${randomBytes(24).toString('hex')}`
    const quotedScript = sudoBrowserScript.replace(/'/g, "'\\''")
    const command = `exec /usr/bin/sudo -k -S -p '${sentinel}' -- /usr/bin/python3 -I -S -u -c '${quotedScript}'`
    const child = spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', alias, command], { stdio: 'pipe' })
    const t = new SudoBrowserTransport(child, normalized, password, sentinel, onClose)
    password = ''
    const abort = () => t.close()
    signal.addEventListener('abort', abort, { once: true })
    t.removeLifetimeListener = () => signal.removeEventListener('abort', abort)
    const deadline = setTimeout(abort, READ_MS)
    try {
      try {
        if ((await t.lines.next()).ready !== true || t.closed) throw new Error('Invalid sudo greeting.')
      } catch {
        throw new Error('Could not authenticate with sudo. Check the password and that the host allows non-interactive sudo with /usr/bin/python3.')
      }
      t.password = null
      t.stderr = ''
      t.authenticating = false
      await t.write({ op: 'init', root: normalized })
      const ack = await t.lines.next()
      if (typeof ack.error === 'string') throw new RemoteReadError(ack.error.slice(0, 300))
      if (ack.ok !== true || t.closed) throw new Error('The remote folder could not be unlocked.')
      return t
    } catch (error) {
      t.close()
      throw error instanceof RemoteReadError ? error : new Error(
        signal.aborted ? 'Sudo access was cancelled.' : 'Could not unlock the folder. Check the sudo password, folder path, and the host’s sudo and Python setup.'
      )
    } finally { clearTimeout(deadline) }
  }
  private stderrData(text: string): void {
    if (!this.authenticating || this.closed) return
    this.stderr = (this.stderr + text).slice(-4096)
    if (this.stderr.includes(this.sentinel)) {
      this.challengeCount++
      this.stderr = ''
      if (this.challengeCount !== 1 || this.password === null) return this.close()
      const secret = this.password; this.password = null
      this.child.stdin.write(`${secret}\n`, () => {})
    }
  }
  private async write(value: unknown): Promise<void> {
    if (this.closed) throw new Error('The remote browser connection is closed.')
    await new Promise<void>((resolve, reject) => this.child.stdin.write(`${JSON.stringify(value)}\n`, error => error ? reject(new Error('The remote browser connection closed.')) : resolve()))
  }
  private request<T>(op: string, path: string, signal: AbortSignal, timeout = READ_MS,
    onChunk?: (bytes: Buffer) => Promise<void>, showHidden?: boolean): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal.aborted || this.closed) return reject(new Error('Sudo access is locked.'))
      if (this.queue.length + Number(this.busy) >= QUEUE_LIMIT) return reject(new Error('The remote browser is busy.'))
      let started = false
      const expired = () => cancel(new Error('The remote browser request timed out.'))
      const aborted = () => cancel(new Error('The remote browser request was cancelled.'))
      const deadline = setTimeout(expired, timeout)
      const cleanup = () => {
        clearTimeout(deadline)
        signal.removeEventListener('abort', aborted)
      }
      const fail = (error: Error) => { cleanup(); reject(error) }
      const cancel = (error: Error) => {
        if (started) this.close()
        else {
          const i = this.queue.indexOf(item)
          if (i !== -1) this.queue.splice(i, 1)
        }
        fail(error)
      }
      const item = {
        signal, reject: fail, resolve: (value: unknown) => { cleanup(); resolve(value as T) },
        run: async () => {
          started = true
          try {
            await this.write({ op, path, showHidden })
            while (true) {
              const message = await this.lines.next()
              if (this.closed) throw new Error('Sudo access is locked.')
              if ('chunk' in message) {
                if (!onChunk) throw new Error('Unexpected remote transfer chunk.')
                await onChunk(parseChunk(message))
                continue
              }
              if (message.ok === true) return message.value
              if (typeof message.error === 'string') throw new RemoteReadError(message.error.slice(0, 300))
              throw new Error('Invalid remote browser response.')
            }
          } catch (error) {
            if (!(error instanceof RemoteReadError)) this.close()
            throw error instanceof RemoteReadError ? error : new Error('The elevated file request did not complete.')
          }
        }
      }
      signal.addEventListener('abort', aborted, { once: true })
      this.queue.push(item)
      void this.pump()
    })
  }
  private async pump(): Promise<void> {
    if (this.busy || this.closed) return
    while (this.queue.length && !this.closed) {
      const item = this.queue.shift()!
      if (item.signal.aborted) { item.reject(new Error('The remote browser request was cancelled.')); continue }
      this.busy = true
      try { item.resolve(await item.run()) } catch (e) { item.reject(e instanceof Error ? e : new Error('Remote browser request failed.')) }
      this.busy = false
    }
  }
  list(path: string, hidden: boolean, signal: AbortSignal): Promise<RemoteBrowserListing> {
    return this.request('list', path, signal, READ_MS, undefined, hidden)
  }
  preview(path: string, signal: AbortSignal): Promise<FilePreview> { return this.request('preview', path, signal).then(value => value as FilePreview) }
  async pdf(path: string, signal: AbortSignal): Promise<{ bytes: Buffer; modifiedAt: string }> {
    const chunks: Buffer[] = []; let total = 0
    const metadata = await this.request<{ modifiedAt: string }>('pdf', path, signal, READ_MS, async bytes => {
      total += bytes.length; if (total > PDF_LIMIT) throw new Error('The PDF exceeds 32 MB.')
      chunks.push(bytes)
    })
    if (typeof metadata?.modifiedAt !== 'string' || !Number.isFinite(Date.parse(metadata.modifiedAt))) {
      this.close()
      throw new Error('Invalid remote PDF metadata.')
    }
    return { bytes: Buffer.concat(chunks), modifiedAt: metadata.modifiedAt }
  }
  async download(path: string, destination: string, signal: AbortSignal, progress: (n: number) => void): Promise<void> {
    if (signal.aborted || this.closed) throw new Error('Sudo access is locked.')
    const temporary = join(dirname(destination), `.panepilot-sudo-${randomBytes(16).toString('hex')}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    let total = 0
    let reportedAt = 0
    try {
      await this.request('download', path, signal, DOWNLOAD_MS, async bytes => {
        let offset = 0
        while (offset < bytes.length) { const result = await file.write(bytes, offset, bytes.length - offset, null); if (!result.bytesWritten) throw new Error('Unable to write downloaded file.'); offset += result.bytesWritten }
        total += bytes.length
        if (Date.now() - reportedAt >= 100) {
          reportedAt = Date.now()
          progress(total)
        }
      })
      await file.sync()
      await file.close()
      if (signal.aborted || this.closed) throw new Error('The remote browser request was cancelled.')
      await rename(temporary, destination)
      progress(total)
    } catch (error) { await file.close().catch(() => {}); await unlink(temporary).catch(() => {}); throw error }
  }
  private notify(): void { if (!this.notified) { this.notified = true; this.onClose() } }
  close(): void {
    if (!this.closed) {
      this.closed = true; this.password = null; this.stderr = ''; this.child.stdin.destroy(); this.child.kill()
      this.child.stdout.destroy()
      this.lines.clear()
      this.removeLifetimeListener()
      for (const item of this.queue.splice(0)) item.reject(new Error('The remote browser connection is closed.'))
    }
    this.notify()
  }
}
