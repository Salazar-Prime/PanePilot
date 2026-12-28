import { basename, posix } from 'node:path'
import type { FilePreview } from '../shared/types'
import type { RemoteBrowserEntry, RemoteBrowserListing, RemoteFileAction } from '../shared/remoteBrowser'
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

const FILE_REVISION = String.raw`
def revision(info):
    return ':'.join(str(value) for value in (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns))
`

export const REMOTE_BROWSER_LIST_SCRIPT = String.raw`
import datetime, json, os, stat, sys
${FILE_REVISION}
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
                **({"revision": revision(info)} if not is_dir and not item.is_symlink() else {}),
                "modifiedAt": datetime.datetime.fromtimestamp(info.st_mtime, datetime.timezone.utc).isoformat()})
        except OSError:
            continue
entries.sort(key=lambda e: (e["kind"] != "directory", e["name"].casefold()))
parent = os.path.dirname(current)
print(json.dumps({"path": current, "parentPath": None if parent == current else parent,
    "homePath": os.path.realpath(os.path.expanduser("~")), "entries": entries, "truncated": truncated}))
`

// Bind every operation to the exact regular file seen in a non-elevated listing.
// Open the parent component by component rather than resolving new symlinks.
const CHANGE_FILE_SCRIPT = String.raw`
import json, os, signal, stat, sys, uuid
${FILE_REVISION}
p = json.load(sys.stdin)
action, source, target = p["action"], p["source"], p.get("name")
def fail(reason):
    raise SystemExit(reason)
def check(info):
    if not stat.S_ISREG(info.st_mode) or revision(info) != p["revision"]:
        fail("The file changed since you opened this folder. Refresh and try again.")
def interrupted(*args):
    fail("File operation interrupted.")
for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM, signal.SIGALRM):
    signal.signal(sig, interrupted)
signal.alarm(14 * 60)
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
parent = os.open("/", flags)
for part in p["directory"].split("/"):
    if not part: continue
    if part in (".", ".."): fail("Invalid folder.")
    child = os.open(part, flags, dir_fd=parent)
    os.close(parent)
    parent = child

def current():
    return os.stat(source, dir_fd=parent, follow_symlinks=False)

def rename_exclusive():
    # os.rename would silently replace a destination created after the listing.
    import ctypes
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        rename, exclusive = getattr(libc, "renameatx_np", None), 4  # RENAME_EXCL
    else:
        rename, exclusive = getattr(libc, "renameat2", None), 1     # RENAME_NOREPLACE
    if rename is None: fail("This host does not support safe, no-overwrite renames.")
    check(current())
    if rename(parent, os.fsencode(source), parent, os.fsencode(target), exclusive):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))

def duplicate():
    temporary = ".panepilot-copy-" + uuid.uuid4().hex + ".part"
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    with os.fdopen(fd, "rb") as src:
        info = os.fstat(fd)
        check(info)
        out = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                      0o600 | (info.st_mode & 0o100), dir_fd=parent)
        try:
            with os.fdopen(out, "wb") as dest:
                remaining = info.st_size
                while remaining:
                    chunk = src.read(min(1024 * 1024, remaining))
                    if not chunk: fail("The file changed while copying.")
                    dest.write(chunk)
                    remaining -= len(chunk)
                dest.flush()
                os.fsync(out)
            check(current())
            os.link(temporary, target, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        finally:
            os.unlink(temporary, dir_fd=parent)

try:
    check(current())
    if action == "delete":
        os.unlink(source, dir_fd=parent)
    elif action == "rename":
        rename_exclusive()
    elif action == "duplicate":
        duplicate()
    else:
        fail("Unknown file action.")
except FileExistsError:
    fail("That name already exists. Choose another name.")
except FileNotFoundError:
    fail("The file is no longer there. Refresh this folder.")
except PermissionError:
    fail("Your SSH account does not have permission to change this file.")
finally:
    os.close(parent)
print("{}")
`

export async function mutateRemoteBrowserFile(
  alias: string, entry: RemoteBrowserEntry, action: RemoteFileAction, name?: string, signal?: AbortSignal
): Promise<void> {
  if (entry.kind !== 'file' || entry.symlink || !entry.revision || !entry.path.startsWith('/') ||
      remoteBrowserPath(entry.path) !== entry.path || posix.basename(entry.path) !== entry.name ||
      !entry.name || entry.name === '.' || entry.name === '..') {
    throw new Error('Choose a regular file in the open folder.')
  }
  if (action !== 'rename' && action !== 'duplicate' && action !== 'delete') throw new Error('Unknown file action.')
  if (action !== 'delete' && (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' ||
      /[/\\\x00-\x1f\x7f]/.test(name) || Buffer.byteLength(name) > 255 || name === entry.name)) {
    throw new Error('Enter a different file name without path separators (up to 255 bytes).')
  }
  await runRemotePythonAsync(alias, CHANGE_FILE_SCRIPT, {
    action, source: entry.name, directory: posix.dirname(entry.path), revision: entry.revision, name
  }, 4096, action === 'duplicate' ? 15 * 60_000 : 20_000, signal)
}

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
