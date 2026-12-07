import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createLocalDirectory,
  createLocalFile,
  downloadLocalFileAsync,
  listLocalFilesAsync,
  openLocalPathAsync,
  previewLocalFile,
  previewLocalFileAsync,
  renameLocalEntry,
  resolveLocalFilePath,
  searchLocalFiles,
  writeLocalFile
} from '../src/main/file-service'

const temporaryRoots: string[] = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('local file editing', () => {
  it('writes an existing UTF-8 file inside the project folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'panepilot-files-'))
    temporaryRoots.push(root)
    const file = join(root, 'notes.md')
    writeFileSync(file, 'before')

    writeLocalFile(root, 'notes.md', 'after\n')

    expect(readFileSync(file, 'utf8')).toBe('after\n')
    expect(previewLocalFile(root, 'notes.md').content).toBe('after\n')
  })

  it('does not read or write through project-folder traversal', () => {
    const root = mkdtempSync(join(tmpdir(), 'panepilot-bounds-'))
    temporaryRoots.push(root)
    const project = join(root, 'project')
    mkdirSync(project)
    writeFileSync(join(root, 'outside.txt'), 'private')

    expect(() => previewLocalFile(project, '../outside.txt')).toThrow(
      'outside the project folder'
    )
    expect(() => writeLocalFile(project, '../outside.txt', 'changed')).toThrow(
      'outside the project folder'
    )
  })

  it('returns a bounded data URL for supported image files', () => {
    const root = mkdtempSync(join(tmpdir(), 'panepilot-images-'))
    temporaryRoots.push(root)
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64'
    )
    writeFileSync(join(root, 'pixel.png'), png)

    const preview = previewLocalFile(root, 'pixel.png')

    expect(preview.binary).toBe(true)
    expect(preview.imageMimeType).toBe('image/png')
    expect(preview.imageDataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`)
  })

  it('allows image previews up to 5 MB while keeping text previews at 1 MB', () => {
    const root = mkdtempSync(join(tmpdir(), 'panepilot-image-limit-'))
    temporaryRoots.push(root)
    const twoMegabytes = Buffer.alloc(2 * 1024 * 1024, 0x61)
    writeFileSync(join(root, 'figure.png'), twoMegabytes)
    writeFileSync(join(root, 'large.txt'), twoMegabytes)
    writeFileSync(
      join(root, 'too-large.png'),
      Buffer.alloc(5 * 1024 * 1024 + 1, 0x62)
    )

    const image = previewLocalFile(root, 'figure.png')
    const text = previewLocalFile(root, 'large.txt')
    const tooLarge = previewLocalFile(root, 'too-large.png')

    expect(image.truncated).toBe(false)
    expect(image.imageDataUrl).toContain('data:image/png;base64,')
    expect(text.truncated).toBe(true)
    expect(Buffer.byteLength(text.content)).toBe(1024 * 1024)
    expect(tooLarge.truncated).toBe(true)
    expect(tooLarge.imageDataUrl).toBeNull()
  })

  it('opens project directories with their file listing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'panepilot-directory-links-'))
    temporaryRoots.push(root)
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'index.ts'), 'export {}')

    const result = await openLocalPathAsync(root, 'src')

    expect(result.kind).toBe('directory')
    expect(result.directoryPath).toBe('src')
    expect(result.preview).toBeNull()
    expect(result.entries.map((entry) => entry.path)).toEqual([
      join('src', 'index.ts')
    ])
  })

  it('opens a file with its folder listing and the same preview as a direct read', async () => {
    const root = mkdtempSync(join(tmpdir(), 'panepilot-file-open-'))
    temporaryRoots.push(root)
    mkdirSync(join(root, 'docs'))
    writeFileSync(join(root, 'docs', 'guide.md'), '# Guide\n')
    writeFileSync(join(root, 'docs', 'notes.txt'), 'notes')

    const result = await openLocalPathAsync(root, join('docs', 'guide.md'))

    expect(result).toMatchObject({ kind: 'file', path: join('docs', 'guide.md'), directoryPath: 'docs' })
    expect(result.entries.map((entry) => entry.name)).toEqual(['guide.md', 'notes.txt'])
    expect(result.preview).toEqual(previewLocalFile(root, join('docs', 'guide.md')))
    expect(result.preview).toEqual(await previewLocalFileAsync(root, join('docs', 'guide.md')))
    await expect(openLocalPathAsync(root, '../outside')).rejects.toThrow()
    await expect(openLocalPathAsync(root, 'missing.txt')).rejects.toThrow()
  })

  it('lists large folders in a stable order while keeping the project boundary', async () => {
    const container = mkdtempSync(join(tmpdir(), 'panepilot-listing-'))
    temporaryRoots.push(container)
    const root = join(container, 'project')
    mkdirSync(root)
    writeFileSync(join(container, 'outside.txt'), 'private')
    mkdirSync(join(container, 'outside-folder'))
    mkdirSync(join(root, 'data'))
    mkdirSync(join(root, 'data', 'zeta'))
    mkdirSync(join(root, 'data', 'alpha'))
    mkdirSync(join(root, 'data', '.git'))
    mkdirSync(join(root, 'data', 'node_modules'))
    mkdirSync(join(root, 'shared'))
    writeFileSync(join(root, 'shared', 'target.txt'), 'linked')
    const names = Array.from({ length: 300 }, (_, index) => `file-${String(index).padStart(3, '0')}.txt`)
    for (const name of names) writeFileSync(join(root, 'data', name), name)
    symlinkSync(join(root, 'shared', 'target.txt'), join(root, 'data', 'inside-link.txt'))
    symlinkSync(join(container, 'outside.txt'), join(root, 'data', 'outside-link.txt'))
    symlinkSync(join(container, 'outside-folder'), join(root, 'data', 'outside-folder-link'))
    symlinkSync(join(root, 'data', 'missing.txt'), join(root, 'data', 'broken-link.txt'))

    const entries = await listLocalFilesAsync(root, 'data')

    expect(entries.map((entry) => entry.name)).toEqual(
      ['alpha', 'zeta', ...[...names, 'inside-link.txt'].sort((a, b) => a.localeCompare(b))]
    )
    expect(entries.slice(0, 2)).toEqual([
      { name: 'alpha', path: join('data', 'alpha'), kind: 'directory', size: null },
      { name: 'zeta', path: join('data', 'zeta'), kind: 'directory', size: null }
    ])
    expect(entries.find((entry) => entry.name === 'file-007.txt')).toEqual({
      name: 'file-007.txt', path: join('data', 'file-007.txt'), kind: 'file', size: 'file-007.txt'.length
    })
    // A link that stays inside the project lists under its real project path.
    expect(entries.find((entry) => entry.name === 'inside-link.txt')).toEqual({
      name: 'inside-link.txt', path: join('shared', 'target.txt'), kind: 'file', size: 'linked'.length
    })
    expect(await listLocalFilesAsync(root)).toEqual([
      { name: 'data', path: 'data', kind: 'directory', size: null },
      { name: 'shared', path: 'shared', kind: 'directory', size: null }
    ])
    await expect(listLocalFilesAsync(root, '..')).rejects.toThrow('outside the project folder')
    await expect(listLocalFilesAsync(root, join('data', 'outside-folder-link'))).rejects.toThrow('outside the project folder')
    await expect(listLocalFilesAsync(root, join('data', 'file-000.txt'))).rejects.toThrow('not a directory')
  })

  it('downloads an independent copy of a project file and nothing outside the project', async () => {
    const container = mkdtempSync(join(tmpdir(), 'panepilot-download-'))
    temporaryRoots.push(container)
    const root = join(container, 'project')
    mkdirSync(root)
    writeFileSync(join(root, 'report.bin'), Buffer.from([0, 1, 2, 3, 255]))
    writeFileSync(join(container, 'outside.txt'), 'private')
    mkdirSync(join(root, 'folder'))
    const destination = join(container, 'saved.bin')

    await downloadLocalFileAsync(root, 'report.bin', destination)

    expect(readFileSync(destination).equals(Buffer.from([0, 1, 2, 3, 255]))).toBe(true)
    writeFileSync(destination, 'edited copy, longer than the original file')
    expect(readFileSync(join(root, 'report.bin')).equals(Buffer.from([0, 1, 2, 3, 255]))).toBe(true)
    // The Save dialog has already confirmed replacing an existing destination.
    await downloadLocalFileAsync(root, 'report.bin', destination)
    expect(readFileSync(destination).equals(Buffer.from([0, 1, 2, 3, 255]))).toBe(true)
    await expect(downloadLocalFileAsync(root, '../outside.txt', join(container, 'leak.txt'))).rejects.toThrow('outside the project folder')
    await expect(downloadLocalFileAsync(root, 'folder', join(container, 'folder-copy'))).rejects.toThrow('not a file')
  })

  it('resolves only existing files for desktop reveal actions', () => {
    const container = mkdtempSync(join(tmpdir(), 'panepilot-reveal-'))
    temporaryRoots.push(container)
    const root = join(container, 'project')
    mkdirSync(root)
    mkdirSync(join(root, 'src'))
    const file = join(root, 'src', 'index.ts')
    writeFileSync(file, 'export {}')
    writeFileSync(join(container, 'outside.txt'), 'private')

    expect(resolveLocalFilePath(root, 'src/index.ts')).toBe(realpathSync(file))
    expect(() => resolveLocalFilePath(root, 'src')).toThrow(
      'requested path is not a file'
    )
    expect(() => resolveLocalFilePath(root, '../outside.txt')).toThrow(
      'outside the project folder'
    )
  })

  it('creates and renames project files and folders without overwriting', () => {
    const root = mkdtempSync(join(tmpdir(), 'panepilot-file-mutations-'))
    temporaryRoots.push(root)

    expect(createLocalDirectory(root, '.', 'docs')).toBe('docs')
    expect(createLocalFile(root, 'docs', 'draft.md')).toBe(
      join('docs', 'draft.md')
    )
    writeLocalFile(root, 'docs/draft.md', '# Draft\n')
    expect(renameLocalEntry(root, 'docs/draft.md', 'README.md')).toBe(
      join('docs', 'README.md')
    )
    expect(readFileSync(join(root, 'docs', 'README.md'), 'utf8')).toBe(
      '# Draft\n'
    )
    expect(renameLocalEntry(root, 'docs', 'guide')).toBe('guide')
    expect(readFileSync(join(root, 'guide', 'README.md'), 'utf8')).toBe(
      '# Draft\n'
    )
    expect(() => createLocalFile(root, 'guide', 'README.md')).toThrow(
      'already exists'
    )
  })

  it('rejects unsafe mutation names, traversal, and symbolic-link renames', () => {
    const container = mkdtempSync(join(tmpdir(), 'panepilot-file-mutation-bounds-'))
    temporaryRoots.push(container)
    const root = join(container, 'project')
    mkdirSync(root)
    const outside = join(container, 'outside.txt')
    writeFileSync(outside, 'outside')
    symlinkSync(outside, join(root, 'outside-link'))

    expect(() => createLocalFile(root, '.', '../outside.txt')).toThrow(
      'without path separators'
    )
    expect(() => renameLocalEntry(root, '../outside.txt', 'inside.txt')).toThrow(
      'outside the project folder'
    )
    expect(() => renameLocalEntry(root, 'outside-link', 'renamed.txt')).toThrow(
      'Symbolic links'
    )
    expect(readFileSync(outside, 'utf8')).toBe('outside')
  })
})

describe('local file search', () => {
  it('finds matching project paths while ignoring dependency and Git folders', async () => {
    const root = mkdtempSync(join(tmpdir(), 'panepilot-search-'))
    temporaryRoots.push(root)
    mkdirSync(join(root, 'src', 'components'), { recursive: true })
    mkdirSync(join(root, 'node_modules', 'matching-package'), { recursive: true })
    mkdirSync(join(root, '.git'), { recursive: true })
    writeFileSync(join(root, 'src', 'components', 'FilesPanel.tsx'), 'export {}')
    writeFileSync(join(root, 'node_modules', 'matching-package', 'index.js'), '')
    writeFileSync(join(root, '.git', 'matching-config'), '')

    const results = await searchLocalFiles(root, 'filespanel')

    expect(results.map((entry) => entry.path)).toEqual([
      join('src', 'components', 'FilesPanel.tsx')
    ])
  })
})
