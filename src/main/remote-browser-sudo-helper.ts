// Static helper executed by sudo over one private SSH stream. The only
// supported operations after init are directory listing and regular-file reads.
// Walk by directory descriptor, never resolving a renderer-controlled symlink.
export const sudoBrowserScript = String.raw`
import base64, datetime, errno, json, os, signal, stat, sys

DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NONBLOCK
FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
MIB = 1024 * 1024
MIMES = {".avif":"image/avif", ".bmp":"image/bmp", ".gif":"image/gif",
    ".jpeg":"image/jpeg", ".jpg":"image/jpeg", ".png":"image/png",
    ".svg":"image/svg+xml", ".webp":"image/webp"}

def send(**value):
    print(json.dumps(value, separators=(",", ":")), flush=True)

def valid_name(name):
    return not any(ord(c) < 32 or ord(c) == 127 or 0xd800 <= ord(c) <= 0xdfff for c in name)

def parts(path):
    if not isinstance(path, str) or len(path) > 4096 or not path.startswith("/") or not valid_name(path):
        raise ValueError("Choose an absolute folder or file path.")
    names = path.split("/")[1:]
    if any(n in ("", ".", "..") for n in names):
        raise ValueError("Choose a canonical absolute path below the filesystem root.")
    return names

def directory(start, names):
    fd = os.dup(start)
    try:
        for name in names:
            next_fd = os.open(name, DIR, dir_fd=fd)
            os.close(fd)
            fd = next_fd
        return fd
    except BaseException:
        os.close(fd)
        raise

def modified(info):
    return datetime.datetime.fromtimestamp(info.st_mtime, datetime.timezone.utc).isoformat()

def list_dir(fd, path, show_hidden):
    entries, truncated, budget = [], False, 0
    with os.scandir(fd) as items:
        for index, item in enumerate(items):
            if index >= 20000:
                truncated = True
                break
            if not valid_name(item.name) or (not show_hidden and item.name.startswith(".")):
                continue
            try:
                info = item.stat(follow_symlinks=False)
            except OSError:
                continue
            is_dir = stat.S_ISDIR(info.st_mode)
            if not is_dir and not stat.S_ISREG(info.st_mode):
                continue
            entry = dict(name=item.name, path=path + "/" + item.name, kind="directory" if is_dir else "file",
                         size=None if is_dir else info.st_size, modifiedAt=modified(info), symlink=False)
            budget += len(json.dumps(entry)) + 1
            if len(entries) >= 5000 or budget >= 4 * MIB - 32768:
                truncated = True
                break
            entries.append(entry)
    entries.sort(key=lambda item: (item["kind"] != "directory", item["name"].casefold()))
    return dict(path=path, parentPath=os.path.dirname(path), homePath="~", entries=entries, truncated=truncated)

def read_file(fd, name, path, op):
    # Refuse special files before opening, then verify the descriptor again.
    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("Choose a regular file. Symlinks are not followed with sudo.")
    handle = os.open(name, FILE, dir_fd=fd)
    with os.fdopen(handle, "rb") as source:
        before = os.fstat(source.fileno())
        if not stat.S_ISREG(before.st_mode) or (before.st_dev, before.st_ino) != (info.st_dev, info.st_ino):
            raise ValueError("The file changed while opening. Try again.")
        ext = os.path.splitext(name)[1].lower()
        if op == "preview":
            mime = MIMES.get(ext)
            limit = 5 * MIB if mime else MIB
            data = b"" if ext == ".pdf" else source.read(limit)
            binary = bool(mime or ext == ".pdf" or b"\0" in data)
            image = "data:" + mime + ";base64," + base64.b64encode(data).decode("ascii") if mime and before.st_size <= limit else None
            value = dict(path=path, content="" if binary else data.decode("utf-8", errors="replace"),
                         binary=binary, truncated=ext != ".pdf" and before.st_size > limit,
                         imageMimeType=mime, imageDataUrl=image)
        else:
            if op == "pdf" and (ext != ".pdf" or before.st_size > 32 * MIB):
                raise ValueError("Choose a PDF up to 32 MB for preview. Larger PDFs can be downloaded.")
            remaining = before.st_size
            while remaining:
                chunk = source.read(min(remaining, 65536))
                if not chunk:
                    break
                remaining -= len(chunk)
                send(chunk=base64.b64encode(chunk).decode("ascii"))
            if remaining or source.read(1):
                raise ValueError("The file changed during the read. Try again.")
            value = dict(modifiedAt=modified(before))
        after = os.fstat(source.fileno())
        if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError("The file changed during the read. Try again.")
        return value

def serve():
    root, root_fd = None, None
    # A disconnected client normally produces EOF; fail closed independently
    # if a transport stalls. Do not consume any credentials in this helper.
    signal.alarm(30)
    send(ready=True)
    while True:
        line = sys.stdin.buffer.readline(32768)
        if not line or not line.endswith(b"\n"):
            return
        try:
            p = json.loads(line)
            op = p.get("op")
            signal.alarm(910 if op == "download" else 30)
            if root_fd is None:
                if op != "init":
                    return
                root = parts(p.get("root"))
                system_root = os.open("/", DIR)
                try:
                    root_fd = directory(system_root, root)
                finally:
                    os.close(system_root)
                send(ok=True)
            else:
                path = p.get("path")
                names = parts(path)
                if names[:len(root)] != root:
                    raise ValueError("This path is outside the unlocked folder.")
                rest = names[len(root):]
                if op == "list":
                    fd = directory(root_fd, rest)
                    try:
                        send(ok=True, value=list_dir(fd, path, p.get("showHidden") is True))
                    finally:
                        os.close(fd)
                elif op in ("preview", "pdf", "download") and rest:
                    fd = directory(root_fd, rest[:-1])
                    try:
                        send(ok=True, value=read_file(fd, rest[-1], path, op))
                    finally:
                        os.close(fd)
                else:
                    raise ValueError("Only directory listings and regular-file reads are supported.")
        except OSError as failure:
            errors = {errno.EACCES: "Permission denied.", errno.EPERM: "Permission denied.",
                      errno.ENOENT: "The remote path does not exist.",
                      errno.ENOTDIR: "Use a directory path without symlinks.",
                      errno.ELOOP: "Symlinks are not followed with sudo."}
            send(error=errors.get(failure.errno, "The remote path could not be read."))
        except ValueError as failure:
            # JSON errors could include input fragments. Only use a message
            # for explicitly constructed application errors.
            send(error=str(failure) if type(failure) is ValueError else "Invalid file browser request.")
        if root_fd is None:
            return
        signal.alarm(300)

serve()
`
