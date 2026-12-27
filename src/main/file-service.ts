import {
  constants,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  promises as fs,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, extname, relative, resolve, sep } from 'node:path'
import type { FileEntry, FileOpenResult, FilePreview } from '../shared/types'
import { isPdfPath } from '../shared/pdf'
import { isDelimitedPath, DELIMITED_PREVIEW_LIMIT } from '../shared/delimited'

const TEXT_PREVIEW_LIMIT = 1024 * 1024
const IMAGE_PREVIEW_LIMIT = 5 * 1024 * 1024
const SEARCH_RESULT_LIMIT = 200
const SEARCH_SCAN_LIMIT = 20_000
const LIST_ENTRY_CONCURRENCY = 32
const IMAGE_MIME_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
}

function insideRoot(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(`${realRoot}${sep}`)
}

function boundedPath(root: string, requested = '.'): string {
  const realRoot = realpathSync(root)
  const candidate = realpathSync(resolve(realRoot, requested))
  if (!insideRoot(realRoot, candidate)) {
    throw new Error('The requested path is outside the project folder.')
  }
  return candidate
}

async function boundedPathAsync(
  root: string,
  requested = '.'
): Promise<{ realRoot: string; path: string }> {
  const realRoot = await fs.realpath(root)
  const path = await fs.realpath(resolve(realRoot, requested))
  if (!insideRoot(realRoot, path)) {
    throw new Error('The requested path is outside the project folder.')
  }
  return { realRoot, path }
}

function validatedEntryName(rawName: string): string {
  const name = rawName.trim()
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    name.length > 255 ||
    /[/\\\u0000-\u001f\u007f]/.test(name)
  ) {
    throw new Error('Enter a valid file or folder name without path separators.')
  }
  return name
}

function relativeProjectPath(root: string, target: string): string {
  return relative(realpathSync(root), target) || '.'
}

export function resolveLocalFilePath(root: string, requested: string): string {
  const filePath = boundedPath(root, requested)
  if (!statSync(filePath).isFile()) {
    throw new Error('The requested path is not a file.')
  }
  return filePath
}

/**
 * Lists one project folder without blocking the main process: a folder with
 * thousands of entries would otherwise stall terminal output and every other
 * IPC reply while each entry is resolved. The project root is resolved once
 * and entry checks run with bounded concurrency.
 */
export async function listLocalFilesAsync(root: string, requested = '.'): Promise<FileEntry[]> {
  const { realRoot, path: directory } = await boundedPathAsync(root, requested)
  if (!(await fs.stat(directory)).isDirectory()) throw new Error('The requested path is not a directory.')

  const names = (await fs.readdir(directory))
    .filter((name) => name !== '.git' && name !== 'node_modules')
  const entries: FileEntry[] = []
  let next = 0
  const readEntries = async (): Promise<void> => {
    while (next < names.length) {
      const name = names[next++]
      try {
        const target = await fs.realpath(resolve(directory, name))
        if (!insideRoot(realRoot, target)) continue
        const stat = await fs.lstat(target)
        entries.push({
          name,
          path: relative(realRoot, target) || '.',
          kind: stat.isDirectory() ? 'directory' : 'file',
          size: stat.isFile() ? stat.size : null
        })
      } catch {
        // Broken links and entries removed during the scan are not listed.
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(LIST_ENTRY_CONCURRENCY, names.length) }, readEntries)
  )
  return entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

export async function searchLocalFiles(
  root: string,
  rawQuery: string
): Promise<FileEntry[]> {
  const query = rawQuery.trim().toLocaleLowerCase()
  if (!query) return []
  const realRoot = await fs.realpath(root)
  const results: FileEntry[] = []
  const directories = [realRoot]
  const visited = new Set<string>()
  let scanned = 0

  while (
    directories.length > 0 &&
    results.length < SEARCH_RESULT_LIMIT &&
    scanned < SEARCH_SCAN_LIMIT
  ) {
    const directory = directories.shift()!
    if (visited.has(directory)) continue
    visited.add(directory)
    let entries
    try {
      entries = await fs.readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (
        scanned >= SEARCH_SCAN_LIMIT ||
        results.length >= SEARCH_RESULT_LIMIT
      ) {
        break
      }
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      scanned += 1
      const unresolved = resolve(directory, entry.name)
      let target: string
      try {
        target = await fs.realpath(unresolved)
      } catch {
        continue
      }
      if (target !== realRoot && !target.startsWith(`${realRoot}${sep}`)) continue
      const projectPath = relative(realRoot, target)
      let stat
      try {
        stat = await fs.stat(target)
      } catch {
        continue
      }
      const kind = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : null
      if (!kind) continue
      if (projectPath.toLocaleLowerCase().includes(query)) {
        results.push({
          name: entry.name,
          path: projectPath,
          kind,
          size: kind === 'file' ? stat.size : null
        })
      }
      if (kind === 'directory' && !visited.has(target)) directories.push(target)
    }
  }

  return results.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
    return a.path.localeCompare(b.path)
  })
}

export function previewLocalFile(root: string, requested: string): FilePreview {
  const filePath = boundedPath(root, requested)
  const stat = statSync(filePath)
  if (!stat.isFile()) throw new Error('The requested path is not a file.')
  if (isPdfPath(filePath)) return { path: requested, content: '', binary: true, truncated: false, imageMimeType: null, imageDataUrl: null }
  const imageMimeType = IMAGE_MIME_TYPES[extname(filePath).toLocaleLowerCase()] ?? null
  const previewLimit = imageMimeType ? IMAGE_PREVIEW_LIMIT : TEXT_PREVIEW_LIMIT
  const buffer = Buffer.allocUnsafe(Math.min(stat.size, previewLimit))
  const descriptor = openSync(filePath, 'r')
  let bytesRead = 0
  try {
    bytesRead = readSync(descriptor, buffer, 0, buffer.length, 0)
  } finally {
    closeSync(descriptor)
  }
  const bytes = buffer.subarray(0, bytesRead)
  const imageDataUrl =
    imageMimeType && stat.size <= IMAGE_PREVIEW_LIMIT
      ? `data:${imageMimeType};base64,${bytes.toString('base64')}`
      : null
  const binary = Boolean(imageMimeType) || bytes.includes(0)
  return {
    path: requested,
    content: binary ? '' : bytes.toString('utf8'),
    truncated: stat.size > previewLimit,
    binary,
    imageMimeType,
    imageDataUrl
  }
}

/** Interactive HTML asset reads must not block the main loop while scripts request siblings. */
export async function previewLocalFileAsync(root: string, requested: string, allowDelimited = false): Promise<FilePreview> {
  const realRoot = await fs.realpath(root)
  const filePath = await fs.realpath(resolve(realRoot, requested))
  if (filePath !== realRoot && !filePath.startsWith(`${realRoot}${sep}`)) throw new Error('The requested path is outside the project folder.')
  if (!(await fs.stat(filePath)).isFile()) throw new Error('The requested path is not a file.')
  const descriptor = await fs.open(filePath, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const stat = await descriptor.stat()
    if (!stat.isFile()) throw new Error('The requested path is not a file.')
    if (isPdfPath(filePath)) return { path: requested, content: '', binary: true, truncated: false, imageMimeType: null, imageDataUrl: null }
    const imageMimeType = IMAGE_MIME_TYPES[extname(filePath).toLowerCase()] ?? null
    const delimited = allowDelimited && isDelimitedPath(requested) && isDelimitedPath(filePath)
    const limit = imageMimeType ? IMAGE_PREVIEW_LIMIT : delimited ? DELIMITED_PREVIEW_LIMIT : TEXT_PREVIEW_LIMIT
    const buffer = Buffer.allocUnsafe(Math.min(stat.size, limit))
    let bytesRead = 0
    while (bytesRead < buffer.length) {
      const chunk = await descriptor.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
      if (!chunk.bytesRead) break
      bytesRead += chunk.bytesRead
    }
    const bytes = buffer.subarray(0, bytesRead)
    const binary = Boolean(imageMimeType) || bytes.includes(0)
    return { path: requested, content: binary ? '' : bytes.toString('utf8'), binary,
      truncated: stat.size > bytesRead, imageMimeType,
      imageDataUrl: imageMimeType && stat.size <= limit ? `data:${imageMimeType};base64,${bytes.toString('base64')}` : null,
      ...(delimited && stat.size > TEXT_PREVIEW_LIMIT ? { readOnly: true } : {}) }
  } finally { await descriptor.close() }
}

export async function openLocalPathAsync(root: string, requested: string): Promise<FileOpenResult> {
  const { path: target } = await boundedPathAsync(root, requested)
  const stat = await fs.stat(target)
  if (stat.isDirectory()) {
    return {
      kind: 'directory',
      path: requested,
      directoryPath: requested,
      entries: await listLocalFilesAsync(root, requested),
      preview: null
    }
  }
  if (!stat.isFile()) {
    throw new Error(`The requested path is not a file or directory: ${requested}`)
  }
  const directoryPath = dirname(requested) || '.'
  const [entries, preview] = await Promise.all([
    listLocalFilesAsync(root, directoryPath),
    previewLocalFileAsync(root, requested, true)
  ])
  return { kind: 'file', path: requested, directoryPath, entries, preview }
}

export function writeLocalFile(root: string, requested: string, content: string): void {
  const filePath = boundedPath(root, requested)
  if (!statSync(filePath).isFile()) throw new Error('The requested path is not a file.')
  if (Buffer.byteLength(content, 'utf8') > TEXT_PREVIEW_LIMIT) {
    throw new Error('PanePilot only edits files up to 1 MB.')
  }
  writeFileSync(filePath, content, 'utf8')
}

export function deleteLocalFileIfUnchanged(
  root: string,
  requested: string,
  expectedContent: string
): void {
  const realRoot = realpathSync(root)
  const unresolved = resolve(realRoot, requested)
  if (lstatSync(unresolved).isSymbolicLink()) {
    throw new Error('PanePilot will not remove a symbolic link while restoring an inline edit.')
  }
  const filePath = boundedPath(realRoot, requested)
  if (!statSync(filePath).isFile()) {
    throw new Error('The unexpected LaTeX path is no longer a file.')
  }
  if (readFileSync(filePath, 'utf8') !== expectedContent) {
    throw new Error('The unexpected LaTeX file changed before PanePilot could restore the edit.')
  }
  unlinkSync(filePath)
}

export function createLocalFile(
  root: string,
  requestedParent: string,
  rawName: string
): string {
  const parent = boundedPath(root, requestedParent)
  if (!statSync(parent).isDirectory()) {
    throw new Error('Choose a project folder for the new file.')
  }
  const target = resolve(parent, validatedEntryName(rawName))
  if (existsSync(target)) throw new Error('A file or folder with that name already exists.')
  const descriptor = openSync(target, 'wx', 0o644)
  closeSync(descriptor)
  return relativeProjectPath(root, target)
}

export function createLocalDirectory(
  root: string,
  requestedParent: string,
  rawName: string
): string {
  const parent = boundedPath(root, requestedParent)
  if (!statSync(parent).isDirectory()) {
    throw new Error('Choose a project folder for the new directory.')
  }
  const target = resolve(parent, validatedEntryName(rawName))
  if (existsSync(target)) throw new Error('A file or folder with that name already exists.')
  mkdirSync(target)
  return relativeProjectPath(root, target)
}

export function renameLocalEntry(
  root: string,
  requested: string,
  rawName: string
): string {
  const realRoot = realpathSync(root)
  const unresolved = resolve(realRoot, requested)
  if (
    unresolved !== realRoot &&
    !unresolved.startsWith(`${realRoot}${sep}`)
  ) {
    throw new Error('The requested path is outside the project folder.')
  }
  if (lstatSync(unresolved).isSymbolicLink()) {
    throw new Error('Symbolic links cannot be renamed from PanePilot.')
  }
  const source = boundedPath(root, requested)
  if (source === realRoot) throw new Error('The project folder itself cannot be renamed here.')
  const target = resolve(dirname(source), validatedEntryName(rawName))
  if (target === source) return relativeProjectPath(root, source)
  if (existsSync(target)) throw new Error('A file or folder with that name already exists.')
  renameSync(source, target)
  return relativeProjectPath(root, target)
}

/** Copies off the main thread, so a multi-gigabyte download cannot freeze the window. */
export async function downloadLocalFileAsync(
  root: string,
  requested: string,
  destination: string
): Promise<void> {
  const { path: filePath } = await boundedPathAsync(root, requested)
  if (!(await fs.stat(filePath)).isFile()) {
    throw new Error('The requested path is not a file.')
  }
  await fs.copyFile(filePath, destination)
}
