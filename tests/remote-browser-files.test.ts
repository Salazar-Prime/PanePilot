import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listRemoteBrowserFiles, mutateRemoteBrowserFile, previewRemoteBrowserFile, remoteBrowserPath, uploadRemoteBrowserFiles } from '../src/main/remote-browser-files'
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

describe('remote browser file operations', () => {
  const listing = (folder: string) => listRemoteBrowserFiles('browser-fixture', folder, true)
  const fresh = async (folder: string, name: string) => {
    const result = await listing(folder)
    const entry = result.entries.find(item => item.name === name)
    if (!entry) throw new Error(`Missing fixture entry: ${name}`)
    return entry
  }

  it('duplicates binary bytes independently, renames Unicode names with spaces, and deletes', async () => {
    const folder = join(root, 'operations')
    await mkdir(folder)
    const original = Buffer.from([0, 255, 3, 128, 10, 0, 42])
    await writeFile(join(folder, 'source.bin'), original)
    await mutateRemoteBrowserFile('browser-fixture', await fresh(folder, 'source.bin'), 'duplicate', 'copy 🧪.bin')
    expect(await readFile(join(folder, 'copy 🧪.bin'))).toEqual(original)
    await writeFile(join(folder, 'source.bin'), Buffer.from([7]))
    expect(await readFile(join(folder, 'copy 🧪.bin'))).toEqual(original)
    await mutateRemoteBrowserFile('browser-fixture', await fresh(folder, 'copy 🧪.bin'), 'rename', 'résumé final.bin')
    expect(await readFile(join(folder, 'résumé final.bin'))).toEqual(original)
    await mutateRemoteBrowserFile('browser-fixture', await fresh(folder, 'résumé final.bin'), 'delete')
    await expect(readFile(join(folder, 'résumé final.bin'))).rejects.toThrow()
  })

  it('preserves both files when rename or duplicate collides', async () => {
    const folder = join(root, 'collisions')
    await mkdir(folder)
    await writeFile(join(folder, 'source file'), 'source')
    await writeFile(join(folder, 'taken name'), 'existing')
    await expect(mutateRemoteBrowserFile('browser-fixture', await fresh(folder, 'source file'), 'rename', 'taken name')).rejects.toThrow()
    await expect(mutateRemoteBrowserFile('browser-fixture', await fresh(folder, 'source file'), 'duplicate', 'taken name')).rejects.toThrow()
    expect(await readFile(join(folder, 'source file'), 'utf8')).toBe('source')
    expect(await readFile(join(folder, 'taken name'), 'utf8')).toBe('existing')
  })

  it('rejects unsafe names, stale replacements, symlinks, and directories', async () => {
    const folder = join(root, 'invalid')
    await mkdir(folder)
    await writeFile(join(folder, 'source'), 'original')
    await mkdir(join(folder, 'subdir'))
    for (const name of ['.', '..', 'a/b', 'a\\b']) {
      await expect(mutateRemoteBrowserFile('browser-fixture', await fresh(folder, 'source'), 'rename', name)).rejects.toThrow()
      await expect(mutateRemoteBrowserFile('browser-fixture', await fresh(folder, 'source'), 'duplicate', name)).rejects.toThrow()
    }
    const stale = await fresh(folder, 'source')
    await rm(join(folder, 'source'))
    await writeFile(join(folder, 'source'), 'replacement')
    await expect(mutateRemoteBrowserFile('browser-fixture', stale, 'delete')).rejects.toThrow()
    expect(await readFile(join(folder, 'source'), 'utf8')).toBe('replacement')
    const outside = join(root, 'outside')
    await writeFile(outside, 'outside')
    await symlink(outside, join(folder, 'linked'))
    await expect(mutateRemoteBrowserFile('browser-fixture', await fresh(folder, 'linked'), 'delete')).rejects.toThrow()
    await expect(mutateRemoteBrowserFile('browser-fixture', await fresh(folder, 'subdir'), 'rename', 'renamed')).rejects.toThrow()
    expect(await readFile(outside, 'utf8')).toBe('outside')
  })

  it('rejects a file or parent directory replaced by a symlink after listing', async () => {
    const folder = join(root, 'substitution')
    await mkdir(folder)
    await writeFile(join(folder, 'source'), 'inside')
    const fileEntry = await fresh(folder, 'source')
    const outsideFile = join(root, 'outside-file')
    await writeFile(outsideFile, 'outside')
    await rm(join(folder, 'source'))
    await symlink(outsideFile, join(folder, 'source'))
    await expect(mutateRemoteBrowserFile('browser-fixture', fileEntry, 'delete')).rejects.toThrow()
    expect(await readFile(outsideFile, 'utf8')).toBe('outside')

    await writeFile(join(folder, 'regular'), 'outside parent')
    const parentEntry = await fresh(folder, 'regular')
    const outsideFolder = join(root, 'outside-folder')
    await rename(folder, outsideFolder)
    await symlink(outsideFolder, folder)
    await expect(mutateRemoteBrowserFile('browser-fixture', parentEntry, 'delete')).rejects.toThrow()
    expect(await readFile(join(outsideFolder, 'regular'), 'utf8')).toBe('outside parent')
  })
})
