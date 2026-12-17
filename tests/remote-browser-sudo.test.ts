import { chmod, mkdtemp, mkdir, realpath, rm, writeFile, readFile, stat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sudoBrowserScript } from '../src/main/remote-browser-sudo-helper'
import { SudoBrowserTransport } from '../src/main/remote-browser-sudo-transport'

// The fake SSH executable accepts only the exact fixed remote-command form.
// It never evaluates command text and never runs the system sudo binary.
let fixture: string
const originalPath = process.env.PATH
const alias = 'sudo-browser-fixture'

beforeEach(async () => {
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'panepilot-sudo-browser-')))
  const bin = join(fixture, 'bin')
  await mkdir(bin)
  const helper = join(fixture, 'helper.py')
  await writeFile(helper, sudoBrowserScript)
  const shim = join(bin, 'ssh')
  await writeFile(shim, "#!/usr/bin/env node\nconst { spawn } = require('node:child_process');\nconst args = process.argv.slice(2), command = args.at(-1) || '';\nif (args.at(-2) !== ALIAS) process.exit(91);\nconst m = command.match(/^exec \\/usr\\/bin\\/sudo -k -S -p '(PANEPILOT_SUDO_[a-f0-9]+)' -- \\/usr\\/bin\\/python3 -I -S -u -c /);\nif (!m) process.exit(92);\nconst launch = () => {\n const child = spawn('/usr/bin/python3', ['-I','-S','-u',HELPER]);\n process.stdin.pipe(child.stdin);\n child.stdout.pipe(process.stdout);\n child.stderr.pipe(process.stderr);\n process.on('SIGTERM', () => child.kill());\n child.on('exit', code => { process.stdin.destroy(); process.exitCode = code || 0; });\n};\nprocess.stdin.once('data', chunk => {\n const i = chunk.indexOf(10);\n if (i < 0 || chunk.subarray(0, i).toString() !== 'fixture-password') {\n  process.stderr.write('Sorry, try again.\\n' + m[1]); process.stdin.destroy(); process.exitCode = 1; return;\n }\n if (chunk.length > i + 1) process.stdin.unshift(chunk.subarray(i + 1));\n launch();\n});\nprocess.stderr.write(m[1]);\n".replace('ALIAS', JSON.stringify(alias)).replace('HELPER', JSON.stringify(helper)))
  await chmod(shim, 0o700)
  process.env.PATH = `${bin}:${originalPath ?? ''}`
})

afterEach(async () => {
  process.env.PATH = originalPath
  await rm(fixture, { recursive: true, force: true })
})

describe('SudoBrowserTransport', () => {
  it('authenticates, binds the approved root, and handles Unicode paths and confinement', async () => {
    const root = join(fixture, 'root')
    await mkdir(root)
    await writeFile(join(root, "📝 author's $(touch nope).txt"), 'fixture text')
    const transport = await SudoBrowserTransport.open(alias, root, 'fixture-password', new AbortController().signal, () => {})
    try {
      expect(transport.root).toBe(root)
      const listing = await transport.list(root, false, new AbortController().signal)
      expect(listing.entries.map((entry: { name: string }) => entry.name)).toContain("📝 author's $(touch nope).txt")
      expect(await transport.preview(join(root, "📝 author's $(touch nope).txt"), new AbortController().signal)).toMatchObject({ content: 'fixture text' })
      const outside = join(fixture, 'root-adjacent.txt')
      await writeFile(outside, 'OUTSIDE')
      await expect(transport.preview(outside, new AbortController().signal)).rejects.toThrow(/outside/)
      expect((await transport.list(root, false, new AbortController().signal)).path).toBe(root)
      await expect(readFile(join(fixture, 'nope'))).rejects.toThrow()
    } finally { await transport.close() }
  })

  it('rejects invalid authentication without echoing the password or remote stderr', async () => {
    const root = join(fixture, 'root')
    await mkdir(root)
    let error: unknown
    try { await SudoBrowserTransport.open(alias, root, 'sensitive-test-password', new AbortController().signal, () => {}) }
    catch (caught) { error = caught }
    expect(error).toBeTruthy()
    expect(String(error)).not.toContain('sensitive-test-password')
    expect(String(error)).not.toContain('Sorry, try again')
  })

  it('rejects symlinks below the canonical root', async () => {
    const root = join(fixture, 'root'), outside = join(fixture, 'outside.txt')
    await mkdir(root); await writeFile(outside, 'outside')
    const { symlink } = await import('node:fs/promises')
    await symlink(outside, join(root, 'link.txt'))
    const transport = await SudoBrowserTransport.open(alias, root, 'fixture-password', new AbortController().signal, () => {})
    try { await expect(transport.preview(join(root, 'link.txt'), new AbortController().signal)).rejects.toThrow() }
    finally { await transport.close() }
  })

  it('streams multi-megabyte PDFs and files, and keeps a downloaded copy private', async () => {
    const root = join(fixture, 'root')
    const file = join(root, 'large.pdf')
    const saved = join(fixture, 'local-download.pdf')
    const bytes = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(4 * 1024 * 1024, 0xca)])
    const signal = new AbortController().signal
    await mkdir(root)
    await writeFile(file, bytes)
    const transport = await SudoBrowserTransport.open(alias, root, 'fixture-password', signal, () => {})
    try {
      const pdf = await transport.pdf(file, signal)
      expect(pdf.bytes.equals(bytes)).toBe(true)
      expect(Date.parse(pdf.modifiedAt)).toBeGreaterThan(0)
      let total = 0
      await transport.download(file, saved, signal, n => { total = n })
      expect((await readFile(saved)).equals(bytes)).toBe(true)
      expect(total).toBe(bytes.length)
      expect((await stat(saved)).mode & 0o777).toBe(0o600)
      await expect(transport.download(join(root, 'missing.txt'), saved, signal, () => {})).rejects.toThrow()
      expect((await readFile(saved)).equals(bytes)).toBe(true)
      expect((await readdir(fixture)).filter(name => name.startsWith('.panepilot-sudo'))).toEqual([])
    } finally { transport.close() }
  })

  it('closes on abort and invokes close notification once', async () => {
    const root = join(fixture, 'root')
    await mkdir(root)
    const controller = new AbortController(); let closes = 0
    const transport = await SudoBrowserTransport.open(alias, root, 'fixture-password', controller.signal, () => { closes++ })
    controller.abort()
    await expect(transport.list(root, false, new AbortController().signal)).rejects.toThrow()
    await transport.close()
    expect(closes).toBe(1)
  })

  it('removes an incomplete elevated download without replacing the chosen local file', async () => {
    const root = join(fixture, 'root')
    const source = join(root, 'slow.bin')
    const destination = join(fixture, 'saved.bin')
    await mkdir(root)
    await writeFile(source, Buffer.alloc(4 * 1024 * 1024, 0xb1))
    await writeFile(destination, 'existing local file')
    const transfer = new AbortController()
    const transport = await SudoBrowserTransport.open(alias, root, 'fixture-password', new AbortController().signal, () => {})
    try {
      await expect(transport.download(source, destination, transfer.signal, () => transfer.abort())).rejects.toThrow()
      expect(await readFile(destination, 'utf8')).toBe('existing local file')
      expect((await readdir(fixture)).filter(name => name.startsWith('.panepilot-sudo'))).toEqual([])
    } finally { transport.close() }
  })
})
