import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listRemoteBrowserFiles, previewRemoteBrowserFile, remoteBrowserPath } from '../src/main/remote-browser-files'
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
  *) exit 99 ;;
esac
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
