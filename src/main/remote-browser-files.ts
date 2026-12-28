import { basename, posix } from 'node:path'
import type { FilePreview } from '../shared/types'
import type { RemoteBrowserListing } from '../shared/remoteBrowser'
import { runRemotePythonAsync } from './remote-file-service'
import { closeDroppedFiles, openDroppedFiles, streamRemoteDrop } from './terminal-drop-service'

/** This browser explicitly explores the host, independently of project Files. */
export function remoteBrowserPath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value) ||
      !(value.startsWith('/') || value === '~' || value.startsWith('~/'))) {
    throw new Error('Enter an absolute remote path or a path starting with ~/.')
  }
  return value.startsWith('/') ? posix.normalize(value) : value
}

export const REMOTE_BROWSER_LIST_SCRIPT = String.raw`
import datetime, json, os, stat, sys
p = json.load(sys.stdin)
current = os.path.realpath(os.path.expanduser(p["path"]))
entries = []
truncated = False
with os.scandir(current) as directory:
    for index, item in enumerate(directory):
        if index >= 20000:
            truncated = True
            break
        if not p.get("showHidden") and item.name.startswith("."):
            continue
        if any(ord(c) < 32 or ord(c) == 127 for c in item.name):
            continue
        try:
            info = item.stat(follow_symlinks=True)
            is_dir = stat.S_ISDIR(info.st_mode)
            if not is_dir and not stat.S_ISREG(info.st_mode):
                continue
            if len(entries) >= 5000:
                truncated = True
                break
            entries.append({"name": item.name, "path": os.path.join(current, item.name),
                "kind": "directory" if is_dir else "file", "size": None if is_dir else info.st_size,
                "symlink": item.is_symlink(),
                "modifiedAt": datetime.datetime.fromtimestamp(info.st_mtime, datetime.timezone.utc).isoformat()})
        except OSError:
            continue
entries.sort(key=lambda e: (e["kind"] != "directory", e["name"].casefold()))
parent = os.path.dirname(current)
print(json.dumps({"path": current, "parentPath": None if parent == current else parent,
    "homePath": os.path.realpath(os.path.expanduser("~")), "entries": entries, "truncated": truncated}))
`

export const REMOTE_BROWSER_PREVIEW_SCRIPT = String.raw`
import base64, json, os, stat, sys
p = json.load(sys.stdin)
path = os.path.realpath(os.path.expanduser(p["path"]))
mimes = {".avif":"image/avif", ".bmp":"image/bmp", ".gif":"image/gif", ".jpeg":"image/jpeg",
    ".jpg":"image/jpeg", ".png":"image/png", ".svg":"image/svg+xml", ".webp":"image/webp"}
extension = os.path.splitext(path)[1].lower()
mime = mimes.get(extension)
limit = 5 * 1024 * 1024 if mime else 1024 * 1024
fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
with os.fdopen(fd, "rb") as source:
    before = os.fstat(source.fileno())
    if not stat.S_ISREG(before.st_mode):
        raise RuntimeError("Choose a regular file to preview.")
    data = b"" if extension == ".pdf" else source.read(limit)
    after = os.fstat(source.fileno())
    if before.st_size != after.st_size or before.st_mtime_ns != after.st_mtime_ns:
        raise RuntimeError("The file changed while opening. Select it again to reload.")
binary = mime is not None or extension == ".pdf" or b"\0" in data
image = "data:" + mime + ";base64," + base64.b64encode(data).decode("ascii") if mime and before.st_size <= limit else None
print(json.dumps({"path": p["path"], "content": "" if binary else data.decode("utf-8", errors="replace"),
    "binary": binary, "truncated": extension != ".pdf" and before.st_size > limit,
    "imageMimeType": mime, "imageDataUrl": image}))
`

export function listRemoteBrowserFiles(alias: string, path: unknown, showHidden: unknown, signal?: AbortSignal): Promise<RemoteBrowserListing> {
  if (typeof showHidden !== 'boolean') throw new Error('Invalid hidden-files option.')
  return runRemotePythonAsync(alias, REMOTE_BROWSER_LIST_SCRIPT,
    { path: remoteBrowserPath(path), showHidden }, 4 * 1024 * 1024, 20_000, signal)
}

export function previewRemoteBrowserFile(alias: string, path: unknown, signal?: AbortSignal): Promise<FilePreview> {
  return runRemotePythonAsync(alias, REMOTE_BROWSER_PREVIEW_SCRIPT,
    { path: remoteBrowserPath(path) }, 8 * 1024 * 1024, 20_000, signal)
}

export async function uploadRemoteBrowserFiles(
  alias: string, directory: string, paths: string[], signal: AbortSignal,
  onProgress: (item: { name: string; completedFiles: number; totalFiles: number; receivedBytes: number; totalBytes: number }) => void
): Promise<void> {
  if (!directory.startsWith('/') || remoteBrowserPath(directory) !== directory || directory.includes('\\')) {
    throw new Error('Choose a remote folder before uploading.')
  }
  const files = await openDroppedFiles(paths, signal)
  try {
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
    let completedBytes = 0
    let completedFiles = 0
    for (const file of files) {
      signal.throwIfAborted()
      const name = basename(file.path)
      const progress = (bytes: number) => onProgress({ name, completedFiles, totalFiles: files.length,
        receivedBytes: completedBytes + bytes, totalBytes })
      progress(0)
      // Walk the canonical listing from / with O_NOFOLLOW on every component,
      // including the destination itself, in case it changed after listing.
      await streamRemoteDrop(alias, '/', name, file.size, file.file, signal, progress, directory.slice(1) || '.')
      completedBytes += file.size
      completedFiles++
      progress(0)
    }
  } finally {
    await closeDroppedFiles(files)
  }
}
