import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listRemoteBrowserFiles, previewRemoteBrowserFile, remoteBrowserPath, uploadRemoteBrowserFiles } from '../src/main/remote-browser-files'
import { downloadRemoteFile } from '../src/main/remote-file-service'

let root: string
const originalPath = process.env.PATH
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'panepilot-remote-browser-')))
  await mkdir(join(root, 'bin'))
  const ssh = join(root, 'bin', 'ssh')
  // Execute the actual production Python on disposable fixture files only.
  await writeFile(ssh, `#!/bin/sh
case "$6" in
  browser-fixture) exec /bin/sh -c "$7" ;;
  browser-slow) exec python3 -c 'import sys,time; sys.stdout.buffer.write(b"x" * 65536); sys.stdout.flush(); time.sleep(10)' ;;
esac
if [ "$#" = 11 ]; then
  shift 9
  if [ "$1" = browser-upload ]; then exec /bin/sh -c "$2"; fi
fi
exit 99
`)
  await chmod(ssh, 0o700)
  process.env.PATH = `${join(root, 'bin')}:${originalPath ?? ''}`
})
afterEach(async () => {
  process.env.PATH = originalPath
  await rm(root, { recursive: true, force: true })
})

describe('host-scoped remote file reads', () => {
  it('requires an explicit absolute or home-relative path before SSH', () => {
    for (const value of ['', '../secret', 'file:///tmp', '/tmp/\nfile', '/tmp/\0file', '~someone', 2, null, '/'.repeat(4097)]) {
      expect(() => remoteBrowserPath(value)).toThrow()
    }
    expect(remoteBrowserPath('/tmp/folder/../file')).toBe('/tmp/file')
    expect(remoteBrowserPath('~/my files')).toBe('~/my files')
  })

  it('browses beyond the project, returns canonical parents, sorts folders first and filters hidden/special files', async () => {
    const project = join(root, 'project')
    await mkdir(project)
    await mkdir(join(project, 'z folder'))
    await writeFile(join(project, 'a.md'), '# Hello')
    await writeFile(join(project, '.hidden'), 'hidden')
    await writeFile(join(root, 'outside.md'), 'outside the project')
    await symlink(join(root, 'outside.md'), join(project, 'linked.md'))
    await symlink(join(root, 'missing'), join(project, 'broken'))
    execFileSync('/usr/bin/mkfifo', [join(project, 'pipe')])
    const listing = await listRemoteBrowserFiles('browser-fixture', project, false)
    expect(listing.path).toBe(project)
    expect(listing.parentPath).toBe(root)
    expect(listing.entries.map(item => item.name)).toEqual(['z folder', 'a.md', 'linked.md'])
    expect(listing.entries[2]).toMatchObject({ symlink: true, path: join(project, 'linked.md') })
    expect((await previewRemoteBrowserFile('browser-fixture', join(project, 'linked.md'))).content).toBe('outside the project')
    expect((await listRemoteBrowserFiles('browser-fixture', root, false)).entries.some(item => item.name === 'outside.md')).toBe(true)
    expect((await listRemoteBrowserFiles('browser-fixture', project, true)).entries.some(item => item.name === '.hidden')).toBe(true)
    await expect(previewRemoteBrowserFile('browser-fixture', join(project, 'pipe'))).rejects.toThrow('regular file')
    expect(() => listRemoteBrowserFiles('browser-fixture', project, 'yes')).toThrow()
  })

  it('preserves Unicode and quoted paths without treating them as shell commands', async () => {
    const file = join(root, "📝 author's $(touch SHOULD_NOT_EXIST).md")
    await writeFile(file, '# Résumé\n中文 and math $x$')
    expect((await previewRemoteBrowserFile('browser-fixture', file)).content).toBe('# Résumé\n中文 and math $x$')
    expect((await readdir(root)).includes('SHOULD_NOT_EXIST')).toBe(false)
  })

  it('bounds text and image previews, and leaves PDF bytes to the snapshot reader', async () => {
    await writeFile(join(root, 'large.txt'), Buffer.alloc(1024 * 1024 + 1, 65))
    const text = await previewRemoteBrowserFile('browser-fixture', join(root, 'large.txt'))
    expect(text.content.length).toBe(1024 * 1024)
    expect(text.truncated).toBe(true)
    await writeFile(join(root, 'small.png'), Buffer.from([137, 80, 78, 71, 0]))
    expect((await previewRemoteBrowserFile('browser-fixture', join(root, 'small.png'))).imageDataUrl).toMatch(/^data:image\/png;base64,/)
    await writeFile(join(root, 'big.png'), Buffer.alloc(5 * 1024 * 1024 + 1))
    expect(await previewRemoteBrowserFile('browser-fixture', join(root, 'big.png'))).toMatchObject({ imageDataUrl: null, truncated: true })
    await writeFile(join(root, 'paper.pdf'), '%PDF-1.4\n')
    expect(await previewRemoteBrowserFile('browser-fixture', join(root, 'paper.pdf'))).toMatchObject({ content: '', binary: true, truncated: false })
  })

  it('caps directory enumeration and reports a partial listing', async () => {
    const folder = join(root, 'many')
    await mkdir(folder)
    for (let offset = 0; offset < 5200; offset += 200) {
      await Promise.all(Array.from({ length: 200 }, (_, index) => writeFile(join(folder, String(offset + index)), '')))
    }
    const result = await listRemoteBrowserFiles('browser-fixture', folder, false)
    expect(result.entries).toHaveLength(5000)
    expect(result.truncated).toBe(true)
  })

  it('cancels a read when its window closes', async () => {
    const controller = new AbortController()
    const pending = listRemoteBrowserFiles('browser-slow', root, false, controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow('closed')
  })
})

describe('streamed downloads', () => {
  it('reports bytes and atomically replaces only the chosen local destination', async () => {
    const source = join(root, 'source.bin'), destination = join(root, 'download.bin')
    const data = Buffer.alloc(2 * 1024 * 1024, 81)
    await writeFile(source, data)
    await writeFile(destination, 'old')
    const progress: number[] = []
    await downloadRemoteFile('browser-fixture', '/', source, destination, { onProgress: bytes => progress.push(bytes) })
    expect(await readFile(destination)).toEqual(data)
    expect(await readFile(source)).toEqual(data)
    expect(progress.at(-1)).toBe(data.length)
    expect(progress.every((value, index) => index === 0 || value >= progress[index - 1])).toBe(true)
    expect((await stat(destination)).mode & 0o777).toBe(0o600)
    expect((await readdir(root)).some(file => file.endsWith('.panepilot-download'))).toBe(false)
  }, 15_000)

  it('cancels a live transfer without damaging an existing destination or leaking partials', async () => {
    const destination = join(root, 'existing.bin')
    await writeFile(destination, 'keep me')
    const controller = new AbortController()
    await expect(downloadRemoteFile('browser-slow', '/', '/unused', destination, {
      signal: controller.signal, onProgress: () => controller.abort()
    })).rejects.toThrow('cancelled')
    expect(await readFile(destination, 'utf8')).toBe('keep me')
    expect((await readdir(root)).some(file => file.endsWith('.panepilot-download'))).toBe(false)
  })

  it('bounds stalled transfers and cleans early failures, retaining project path guards', async () => {
    const destination = join(root, 'download.bin')
    await expect(downloadRemoteFile('browser-slow', '/', '/unused', destination, { timeoutMs: 100 })).rejects.toThrow('timed out')
    await expect(downloadRemoteFile('browser-fixture', root, '/etc/hosts', destination)).rejects.toThrow('outside the project')
    await expect(downloadRemoteFile('browser-fixture', '/', root, destination)).rejects.toThrow('regular file')
    await expect(downloadRemoteFile('browser-fixture', '/', join(root, 'missing'), destination)).rejects.toThrow()
    expect((await readdir(root)).some(file => file.endsWith('.panepilot-download'))).toBe(false)
    await expect(stat(destination)).rejects.toThrow()
  })
})

describe('remote browser uploads', () => {
  it('streams binary files, including an empty file, and reports per-file progress', async () => {
    const remote = join(root, 'remote')
    await mkdir(remote)
    const first = join(root, 'binary.dat'), empty = join(root, 'empty.bin')
    const bytes = Buffer.from([0, 255, 1, 128, 0, 42])
    await writeFile(first, bytes)
    await writeFile(empty, Buffer.alloc(0))
    const progress: Array<{ name: string; completedFiles: number; totalFiles: number; receivedBytes: number; totalBytes: number }> = []
    await uploadRemoteBrowserFiles('browser-upload', remote, [first, empty], new AbortController().signal, value => progress.push(value))
    expect(await readFile(join(remote, 'binary.dat'))).toEqual(bytes)
    expect(await readFile(join(remote, 'empty.bin'))).toEqual(Buffer.alloc(0))
    expect(progress.at(-1)).toMatchObject({ name: 'empty.bin', completedFiles: 2, totalFiles: 2, receivedBytes: bytes.length, totalBytes: bytes.length })
    expect(progress.some(value => value.name === 'binary.dat')).toBe(true)
  })

  it('refuses a collision without rolling back earlier completed files', async () => {
    const remote = join(root, 'remote')
    await mkdir(remote)
    await writeFile(join(remote, 'second.bin'), 'keep')
    const first = join(root, 'first.bin'), second = join(root, 'second.bin')
    await writeFile(first, 'uploaded')
    await writeFile(second, 'replacement')
    await expect(uploadRemoteBrowserFiles('browser-upload', remote, [first, second], new AbortController().signal, () => {})).rejects.toThrow()
    expect(await readFile(join(remote, 'first.bin'), 'utf8')).toBe('uploaded')
    expect(await readFile(join(remote, 'second.bin'), 'utf8')).toBe('keep')
  })

  it('rejects a symlink destination and an already-aborted transfer', async () => {
    const remote = join(root, 'remote')
    await mkdir(remote)
    const outside = join(root, 'outside')
    await writeFile(outside, 'untouched')
    await symlink(outside, join(remote, 'source.bin'))
    const source = join(root, 'source.bin')
    await writeFile(source, 'payload')
    await expect(uploadRemoteBrowserFiles('browser-upload', remote, [source], new AbortController().signal, () => {})).rejects.toThrow()
    expect(await readFile(outside, 'utf8')).toBe('untouched')
    const controller = new AbortController()
    controller.abort()
    await expect(uploadRemoteBrowserFiles('browser-upload', remote, [source], controller.signal, () => {})).rejects.toThrow()
  })

  it('rejects a directory substituted with a symlink after listing', async () => {
    const remote = join(root, 'remote')
    const outside = join(root, 'outside')
    await mkdir(outside)
    await symlink(outside, remote)
    const source = join(root, 'source.bin')
    await writeFile(source, 'payload')
    await expect(uploadRemoteBrowserFiles('browser-upload', remote, [source], new AbortController().signal, () => {})).rejects.toThrow()
    expect(await readdir(outside)).toEqual([])
  })

  it('rejects local directories before sending any part of the batch', async () => {
    const remote = join(root, 'remote')
    await mkdir(remote)
    const source = join(root, 'source.bin')
    await writeFile(source, 'payload')
    await expect(uploadRemoteBrowserFiles('browser-upload', remote, [source, root], new AbortController().signal, () => {})).rejects.toThrow(/folders/)
    expect(await readdir(remote)).toEqual([])
  })
})
