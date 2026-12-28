import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react'
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUp, ArrowUpFromLine, ArrowDownUp, Check, ChevronRight, Copy, File, FileCode2, FileImage, FileText, Folder, FolderOpen, Home, Loader2, Pencil, RefreshCw, Search, Server, Shield, ShieldCheck, Trash2, X } from 'lucide-react'
import type { FilePreview } from '@shared/types'
import type { RemoteBrowserApi, RemoteBrowserContext, RemoteBrowserTransfer, RemoteBrowserEntry, RemoteBrowserListing, RemoteFileAction } from '@shared/remoteBrowser'
import { ContextMenu } from './ContextMenu'
import { fileLanguage } from '../lib/fileLanguage'
import { MarkdownPreview, type MarkdownPreviewAnchor } from './MarkdownPreview'
import { PdfPreview } from './PdfPreview'
import { RemoteSource } from './RemoteSource'
import '../remote-browser.css'

const ROW_HEIGHT = 34
const isFileDrag = (event: DragEvent): boolean => event.dataTransfer.types.includes('Files')
const inProgress = (item: RemoteBrowserTransfer): boolean => item.state === 'uploading' || item.state === 'downloading'
const message = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method 'remote-browser:[^']+': (?:Error: )?/, '')
const bytes = (size: number): string => size < 1024 ? `${size} B` : size < 1024 ** 2 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 ** 2).toFixed(1)} MB`
const isMarkdown = (path: string): boolean => /\.(md|markdown|mdown)$/i.test(path)
const isPdf = (path: string): boolean => /\.pdf$/i.test(path)
type FileNaming = { action: 'rename' | 'duplicate'; entry: RemoteBrowserEntry; initialName: string }

function copyName(name: string, entries: RemoteBrowserEntry[]): string {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const suffix = name.slice(stem.length)
  const taken = new Set(entries.map(item => item.name))
  let candidate = `${stem} copy${suffix}`
  for (let n = 2; taken.has(candidate); n++) candidate = `${stem} copy ${n}${suffix}`
  return candidate
}

function FileNameDialog({ edit, host, busy, error, onClose, onSubmit }: {
  edit: FileNaming; host: string; busy: boolean; error: string; onClose(): void; onSubmit(name: string): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(edit.initialName)
  const rename = edit.action === 'rename'
  const verb = rename ? 'Rename' : 'Duplicate'
  const Icon = rename ? Pencil : Copy
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    const dot = edit.initialName.lastIndexOf('.')
    input.current?.setSelectionRange(0, dot > 0 ? dot : edit.initialName.length)
    return () => node.close()
  }, [edit])
  useEffect(() => { if (error) input.current?.focus() }, [error])
  return <dialog ref={dialog} className="rb-sudo-modal rb-name-dialog" aria-labelledby="rb-name-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <h2 id="rb-name-title"><Icon size={16} />{verb} file</h2>
    <p className="rb-modal-host">{host}</p>
    <code className="rb-modal-path">{edit.entry.path}</code>
    <form onSubmit={event => { event.preventDefault(); if (!busy) onSubmit(name) }}>
      <label htmlFor="rb-file-name">{rename ? 'New name' : 'Name for the copy'}</label>
      <input id="rb-file-name" ref={input} value={name} onChange={event => setName(event.target.value)}
        autoFocus autoComplete="off" spellCheck={false} readOnly={busy} required />
      {error && <div className="rb-modal-error" role="alert">{error}</div>}
      <div className="rb-modal-actions">
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="rb-name-submit" disabled={busy || !name.trim() || name === edit.entry.name}>
          {busy && <Loader2 size={13} className="rb-spin" />}{verb}
        </button>
      </div>
    </form>
  </dialog>
}
function insideSudoScope(path: string, root: string): boolean {
  if (!path.startsWith('/')) return false
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  const canonical = '/' + parts.join('/')
  return canonical === root || canonical.startsWith(root + '/')
}
function FileGlyph({ entry }: { entry: Pick<RemoteBrowserEntry, 'name' | 'kind'> }) {
  const Icon = entry.kind === 'directory' ? Folder : /\.(png|jpe?g|svg|webp|gif|bmp|avif)$/i.test(entry.name) ? FileImage
    : isMarkdown(entry.name) || isPdf(entry.name) ? FileText : fileLanguage(entry.name) ? FileCode2 : File
  return <Icon size={16} className={entry.kind === 'directory' ? 'rb-folder-icon' : 'rb-file-icon'} />
}

/** The separate sandboxed window receives only this host-scoped bridge. */
export function RemoteFileBrowser({ api = window.remoteBrowser! }: { api?: RemoteBrowserApi }) {
  const [context, setContext] = useState<RemoteBrowserContext | null>(null)
  const contextRef = useRef<RemoteBrowserContext | null>(null)
  const [listing, setListing] = useState<RemoteBrowserListing | null>(null)
  const [pathDraft, setPathDraft] = useState('')
  const [hidden, setHidden] = useState(false)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selection, setSelection] = useState<RemoteBrowserEntry | null>(null)
  const [fileMenu, setFileMenu] = useState<{ entry: RemoteBrowserEntry; x: number; y: number } | null>(null)
  const [naming, setNaming] = useState<FileNaming | null>(null)
  const [fileBusy, setFileBusy] = useState(false)
  const [fileError, setFileError] = useState('')
  const [preview, setPreview] = useState<FilePreview | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [source, setSource] = useState(false)
  const [anchor, setAnchor] = useState<MarkdownPreviewAnchor | null>(null)
  const [transfers, setTransfers] = useState<RemoteBrowserTransfer[]>([])
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const refreshRequest = useRef(0)
  const [choosingDestination, setChoosingDestination] = useState(false)
  const [history, setHistory] = useState({ paths: [] as string[], index: -1 })
  const [split, setSplit] = useState(42)
  const [sudoScope, setSudoScope] = useState<string | null>(null)
  const [sudoPrompt, setSudoPrompt] = useState(false)
  const [sudoTarget, setSudoTarget] = useState('')
  const [sudoError, setSudoError] = useState('')
  const [sudoBusy, setSudoBusy] = useState(false)
  const passwordRef = useRef<HTMLInputElement>(null)
  const sudoDialogRef = useRef<HTMLDialogElement>(null)
  const sudoScopeRef = useRef<string | null>(null)
  const navigatingOutside = useRef(false)
  const failedDirectory = useRef('')
  const sudoRequest = useRef(0)
  const downloadRequest = useRef(0)
  const currentPath = useRef('')
  const [scrollTop, setScrollTop] = useState(0)
  const [listHeight, setListHeight] = useState(500)
  const listRef = useRef<HTMLDivElement>(null)
  const layoutRef = useRef<HTMLDivElement>(null)
  const pathRef = useRef<HTMLInputElement>(null)
  const navigation = useRef(0)
  const listedNavigation = useRef(0)
  const previewRequest = useRef(0)
  const mounted = useRef(true)
  const hiddenRef = useRef(hidden)
  hiddenRef.current = hidden

  const clearDrag = useCallback(() => { dragDepth.current = 0; setDragging(false) }, [])
  useEffect(() => {
    window.addEventListener('blur', clearDrag)
    window.addEventListener('dragend', clearDrag)
    return () => {
      window.removeEventListener('blur', clearDrag)
      window.removeEventListener('dragend', clearDrag)
    }
  }, [clearDrag])

  const navigate = useCallback(async (path: string, historyIndex?: number, showHidden = hiddenRef.current) => {
    setFileMenu(null)
    const scope = sudoScopeRef.current
    const outsideScope = scope && !insideSudoScope(path, scope)
    navigatingOutside.current = Boolean(outsideScope)
    if (outsideScope) { setListing(null); setSelection(null); setPreview(null); setPreviewError(''); setQuery(''); ++previewRequest.current }
    const version = ++navigation.current
    ++previewRequest.current
    setLoading(true); setError(''); setPreviewBusy(false)
    try {
      const result = await api.list(path, showHidden)
      if (!mounted.current || version !== navigation.current) return
      failedDirectory.current = ''
      listedNavigation.current = version
      currentPath.current = result.path
      setListing(result); setPathDraft(result.path); setSelection(null); setPreview(null); setPreviewError(''); setQuery('')
      setHistory(previous => {
        if (historyIndex !== undefined) return { ...previous, index: historyIndex }
        if (previous.paths[previous.index] === result.path) return previous
        const paths = [...previous.paths.slice(0, previous.index + 1), result.path].slice(-50)
        return { paths, index: paths.length - 1 }
      })
      if (listRef.current) listRef.current.scrollTop = 0
      setScrollTop(0)
    } catch (failure) { if (mounted.current && version === navigation.current) { setError(message(failure)); failedDirectory.current = path } }
    finally { if (mounted.current && version === navigation.current) { setLoading(false); navigatingOutside.current = false } }
  }, [api])

  useEffect(() => {
    mounted.current = true
    let cancelled = false
    let receivedEvent = false
    const stop = api.onTransfers(items => { receivedEvent = true; if (!cancelled) setTransfers(items) })
    const stopSudo = api.onSudoScope(scope => {
      sudoScopeRef.current = scope
      setSudoScope(scope)
      if (scope) return
      ++sudoRequest.current
      ++previewRequest.current
      ++downloadRequest.current
      setSudoBusy(false)
      setSudoPrompt(false)
      setListing(null)
      setSelection(null)
      setPreview(null)
      setPreviewError('')
      setPreviewBusy(false)
      setAnchor(null)
      setQuery('')
      setError('')
      if (!navigatingOutside.current) void navigate(currentPath.current || contextRef.current?.initialPath || '~')
    })
    void api.transfers().then(items => { if (!cancelled && !receivedEvent) setTransfers(items) }).catch(() => {})
    void api.context().then(value => {
      if (cancelled) return
      setContext(value); setPathDraft(value.initialPath)
      void navigate(value.initialPath)
    }).catch(failure => { if (!cancelled) setError(message(failure)) })
    return () => { cancelled = true; mounted.current = false; ++navigation.current; ++previewRequest.current; ++sudoRequest.current; if (passwordRef.current) passwordRef.current.value = ''; stop(); stopSudo() }
  }, [api, navigate])
  contextRef.current = context

  const selectFile = useCallback(async (entry: RemoteBrowserEntry, fragment: string | null = null) => {
    const version = ++previewRequest.current
    setSelection(entry); setPreview(null); setPreviewError(''); setSource(false)
    setAnchor(fragment ? { fragment, requestId: version } : null)
    if (entry.kind === 'directory' || isPdf(entry.name)) { setPreviewBusy(false); return }
    setPreviewBusy(true)
    try {
      const result = await api.preview(entry.path)
      if (mounted.current && version === previewRequest.current) setPreview(result)
    } catch (failure) { if (mounted.current && version === previewRequest.current) setPreviewError(message(failure)) }
    finally { if (mounted.current && version === previewRequest.current) setPreviewBusy(false) }
  }, [api])

  const download = useCallback(async (path: string) => {
    if (choosingDestination) return
    const version = ++downloadRequest.current
    setChoosingDestination(true); setError('')
    try { await api.download(path) } catch (failure) { if (mounted.current && version === downloadRequest.current) setError(message(failure)) }
    finally { if (mounted.current) setChoosingDestination(false) }
  }, [api, choosingDestination])

  const pdfApi = useMemo<NonNullable<Parameters<typeof PdfPreview>[0]['fileApi']>>(() => ({
    getPdfSnapshot: (_projectId, path, refresh) => api.getPdfSnapshot(path, refresh),
    acceptPdfSnapshot: id => api.acceptPdfSnapshot(id), releasePdfSnapshot: id => api.releasePdfSnapshot(id),
    printPdfSnapshot: id => api.printPdfSnapshot(id)
  }), [api])
  const loadImage = useCallback((path: string) => api.preview('/' + path), [api])
  const openExternal = useCallback((url: string) => api.openExternal(url), [api])
  const openSudoPrompt = useCallback((path: string) => {
    setSudoTarget(path === '/' ? '' : path.replace(/\/$/, '')); setSudoError(''); setSudoPrompt(true)
  }, [])
  const submitSudo = useCallback((event: FormEvent) => {
    event.preventDefault()
    const password = passwordRef.current?.value ?? ''
    if (sudoBusy || !password) return
    if (!sudoTarget.startsWith('/') || sudoTarget === '/' || sudoTarget.includes('//') || sudoTarget.split('/').some(part => part === '.' || part === '..') || sudoTarget.endsWith('/')) { setSudoError('Enter an absolute folder path without “.”, “..”, repeated separators, or a trailing slash. The filesystem root cannot be elevated.'); return }
    const request = ++sudoRequest.current
    const pending = api.unlockSudo(sudoTarget, password)
    if (passwordRef.current) passwordRef.current.value = ''
    setSudoBusy(true)
    setSudoError('')
    void pending.then(folder => { if (request !== sudoRequest.current) return; sudoScopeRef.current = folder; setSudoScope(folder); setSudoPrompt(false); void navigate(folder) })
      .catch(failure => {
        if (request !== sudoRequest.current) return
        setSudoError(message(failure))
        requestAnimationFrame(() => passwordRef.current?.focus())
      })
      .finally(() => { if (request === sudoRequest.current) setSudoBusy(false) })
  }, [api, navigate, sudoBusy, sudoTarget])
  const closeSudoPrompt = useCallback(() => {
    if (sudoBusy) { ++sudoRequest.current; void api.lockSudo().catch(() => {}); setSudoBusy(false) }
    if (passwordRef.current) passwordRef.current.value = ''
    setSudoPrompt(false); setSudoError('')
  }, [api, sudoBusy])
  useEffect(() => {
    const dialog = sudoDialogRef.current
    if (!dialog) return
    if (sudoPrompt && !dialog.open) { dialog.showModal(); requestAnimationFrame(() => passwordRef.current?.focus()) }
    else if (!sudoPrompt && dialog.open) dialog.close()
  }, [sudoPrompt])

  const entries = useMemo(() => {
    const items: RemoteBrowserEntry[] = listing ? [
      ...(listing.parentPath ? [{ name: '..', path: listing.parentPath, kind: 'directory' as const, size: null, modifiedAt: '', symlink: false }] : []),
      ...listing.entries
    ] : []
    const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    return terms.length ? items.filter(entry => terms.every(term => entry.name.toLocaleLowerCase().includes(term))) : items
  }, [listing, query])
  const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 8)
  const visibleRows = entries.slice(startRow, startRow + Math.ceil(listHeight / ROW_HEIGHT) + 16)
  useEffect(() => {
    const node = listRef.current
    if (!node) return
    const resize = new ResizeObserver(() => setListHeight(node.clientHeight))
    resize.observe(node)
    return () => resize.disconnect()
  }, [])
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = 0; setScrollTop(0) }, [query])

  useEffect(() => {
    const keydown = (event: KeyboardEvent): void => {
      if (sudoPrompt || naming || !(event.metaKey || event.ctrlKey)) return
      if (event.key.toLowerCase() === 'l') { event.preventDefault(); pathRef.current?.focus(); pathRef.current?.select() }
      if (event.key.toLowerCase() === 'r') { event.preventDefault(); void navigate(listing?.path ?? context?.initialPath ?? '~') }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [context, listing, navigate, sudoPrompt, naming])

  const selectedFile = selection?.kind === 'file' ? selection : null
  const activeTransfers = transfers.filter(inProgress).length
  const writeBlocked = sudoScope || sudoBusy || sudoPrompt ? 'Sudo access is read-only.'
    : !listing || loading || failedDirectory.current || pathDraft !== listing.path ? 'Open the destination folder first.'
    : fileBusy || naming ? 'Finish the current file operation first.' : ''
  const uploadBlocked = writeBlocked || (activeTransfers + Number(choosingDestination) >= 2 ? 'Wait for a transfer to finish.' : '')
  const viewing = (directory: string) => mounted.current && !sudoScopeRef.current &&
    listedNavigation.current === navigation.current && currentPath.current === directory
  const refreshFolder = async (directory: string) => {
    if (!viewing(directory)) return
    const refresh = ++refreshRequest.current
    const version = navigation.current
    const current = () => viewing(directory) && version === navigation.current && refresh === refreshRequest.current
    try {
      const fresh = await api.list(directory, hiddenRef.current)
      if (!current() || fresh.path !== directory) return
      setListing(fresh)
      return fresh
    } catch (failure) {
      if (current()) setError('Could not refresh this folder. ' + message(failure))
    }
  }
  const upload = async (files: File[]) => {
    if (!files.length) return
    if (!listing || uploadBlocked) { setError(uploadBlocked); return }
    const directory = listing.path
    setError('')
    try {
      const completed = await api.upload(directory, files)
      if (completed) await refreshFolder(directory)
    } catch (failure) {
      if (viewing(directory)) setError(message(failure))
    }
  }
  const changeFile = async (entry: RemoteBrowserEntry, action: RemoteFileAction, name?: string) => {
    if (!listing || !entry.revision || fileBusy) return
    const directory = listing.path
    const selected = selection?.path === entry.path
    let version = previewRequest.current
    setFileBusy(true); setFileError(''); setError('')
    try {
      if (!await api.changeFile({ path: entry.path, revision: entry.revision, action, name })) return
      if (!viewing(directory)) return
      setNaming(null)
      if (selected && action !== 'duplicate' && version === previewRequest.current) {
        version = ++previewRequest.current
        setSelection(null); setPreview(null); setPreviewError(''); setPreviewBusy(false)
      }
      const fresh = await refreshFolder(directory)
      const renamed = action === 'rename' && fresh?.entries.find(item => item.name === name)
      if (selected && renamed && version === previewRequest.current) void selectFile(renamed)
    } catch (failure) {
      if (viewing(directory)) {
        if (action === 'delete') setError(message(failure))
        else setFileError(message(failure))
      }
    } finally { if (mounted.current) setFileBusy(false) }
  }
  const openMenu = (entry: RemoteBrowserEntry, x: number, y: number) => {
    if (!writeBlocked && entry.kind === 'file' && !entry.symlink && entry.revision) setFileMenu({ entry, x, y })
    else setFileMenu(null)
  }
  const language = selectedFile && preview && !preview.binary ? fileLanguage(selectedFile.name, preview.content) : undefined
  const previewLabel = selectedFile && isPdf(selectedFile.name) ? 'PDF preview'
    : selectedFile && isMarkdown(selectedFile.name) && !source ? 'Markdown preview'
    : language ? `${language.label} source` : 'Preview'
  return <div className="remote-browser"
    onDragEnterCapture={event => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      if (++dragDepth.current === 1) setDragging(true)
    }}
    onDragOverCapture={event => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = uploadBlocked ? 'none' : 'copy'
    }}
    onDragLeaveCapture={() => { if (--dragDepth.current <= 0) clearDrag() }}
    onDropCapture={event => {
      clearDrag()
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      void upload(Array.from(event.dataTransfer.files))
    }}>
    <header className="rb-titlebar">
      <div><Server size={15} /><strong>{context?.connectionName ?? 'Remote files'}</strong><span className="rb-tag">SSH</span></div>
      <span>Remote file browser</span><span className="rb-readonly">{sudoScope ? 'Read-only on host' : 'Uploads: 20 files · 1 GB max'}</span>
    </header>
    <nav className="rb-navigation" aria-label="Remote folder navigation">
      <button title="Back" aria-label="Back" disabled={history.index <= 0} onClick={() => void navigate(history.paths[history.index - 1], history.index - 1)}><ArrowLeft size={16} /></button>
      <button title="Forward" aria-label="Forward" disabled={history.index >= history.paths.length - 1} onClick={() => void navigate(history.paths[history.index + 1], history.index + 1)}><ArrowRight size={16} /></button>
      <button title="Parent folder" aria-label="Parent folder" disabled={!listing?.parentPath} onClick={() => listing?.parentPath && void navigate(listing.parentPath)}><ArrowUp size={16} /></button>
      <form onSubmit={event => { event.preventDefault(); void navigate(pathDraft) }}>
        <FolderOpen size={15} /><input ref={pathRef} aria-label="Remote path" value={pathDraft} spellCheck={false} onChange={event => setPathDraft(event.target.value)} />
        <button type="submit" title="Go to path" aria-label="Go to path"><ChevronRight size={16} /></button>
        <button type="button" className={`rb-sudo-control ${sudoScope ? 'is-elevated' : ''}`} disabled={!context} title={sudoScope ? `Read-only sudo scope: ${sudoScope}. Click to lock.` : 'Open a folder with sudo (read-only, five-minute idle timeout)'} aria-label={sudoScope ? 'Lock sudo access' : 'Open folder with sudo'} onClick={() => sudoScope ? void api.lockSudo().catch(failure => setError(message(failure))) : openSudoPrompt(listing?.path ?? pathDraft)}>
          {sudoScope ? <><ShieldCheck size={15} /><span>Elevated</span></> : <Shield size={15} />}
        </button>
      </form>
      <button title="Refresh folder" aria-label="Refresh folder" onClick={() => void navigate(listing?.path ?? pathDraft)}><RefreshCw size={15} className={loading ? 'rb-spin' : ''} /></button>
      <input hidden ref={fileInput} type="file" multiple onChange={event => {
        void upload(Array.from(event.currentTarget.files ?? []))
        event.currentTarget.value = ''
      }} />
      <button className="rb-upload-button" disabled={!!uploadBlocked} title={uploadBlocked || 'Upload files to ' + listing?.path}
        onClick={() => fileInput.current?.click()}><ArrowUpFromLine size={14} />Upload</button>
    </nav>
    {error && <div className="rb-error" role="alert"><span>{error}</span>{/permission denied|operation not permitted|eacces/i.test(error) && /^\//.test(failedDirectory.current) && !sudoScope && <button className="rb-error-action" onClick={() => openSudoPrompt(failedDirectory.current)}><Shield size={13} />Open with sudo</button>}<button aria-label="Dismiss error" onClick={() => setError('')}><X size={14} /></button></div>}
    {sudoScope && <div className="rb-sudo-scope"><ShieldCheck size={13} /><span>Read-only elevated access</span><code title={sudoScope}>{sudoScope}</code><span>Locks after 5 minutes idle</span></div>}
    <div className="rb-workspace" ref={layoutRef} style={{ gridTemplateColumns: `${split}% 5px minmax(0,1fr)` }}>
      {dragging && !sudoPrompt && <div className={`rb-drop-target${uploadBlocked ? ' is-blocked' : ''}`} role="status">
        {uploadBlocked ? <><Shield size={26} /><strong>{uploadBlocked}</strong></> : <>
          <ArrowUpFromLine size={28} /><strong>Drop to upload to {context?.connectionName}</strong>
          <code>{listing?.path}</code><span>Up to 20 files · 1 GB total · Existing files won’t be replaced</span>
        </>}
      </div>}
      <section className="rb-explorer" aria-label="Remote files">
        <div className="rb-locations">
          <button onClick={() => void navigate(listing?.homePath ?? '~')} title="Remote home"><Home size={14} />Home</button>
          {context?.projectName && <button onClick={() => void navigate(context.initialPath)} title={context.initialPath}><Folder size={14} /><span>{context.projectName}</span></button>}
          <button onClick={() => void navigate('/')}>/</button>
        </div>
        <div className="rb-filter"><Search size={14} /><input aria-label="Filter files" placeholder="Filter files…" value={query} onChange={event => setQuery(event.target.value)} />
          <label title="Show hidden files"><input type="checkbox" checked={hidden} onChange={event => { setHidden(event.target.checked); void navigate(listing?.path ?? pathDraft, undefined, event.target.checked) }} />Hidden</label>
        </div>
        <div className="rb-columns"><span>Name</span><span>Size</span><span>Modified</span></div>
        <div className="rb-file-list" ref={listRef} tabIndex={0} role="listbox" aria-label="Remote folder entries" aria-busy={loading}
          aria-activedescendant={selection ? `rb-entry-${entries.findIndex(item => item.path === selection.path)}` : undefined}
          onScroll={event => { setScrollTop(event.currentTarget.scrollTop); setFileMenu(null) }} onKeyDown={event => {
            if (loading) return
            if (selection && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
              event.preventDefault()
              const row = event.currentTarget.querySelector('.is-selected')?.getBoundingClientRect()
              if (row) openMenu(selection, row.left + 32, row.bottom)
              return
            }
            if (event.key === 'Enter' && selection) { event.preventDefault(); selection.kind === 'directory' ? void navigate(selection.path) : void selectFile(selection); return }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !entries.length) return
            event.preventDefault()
            const current = entries.findIndex(item => item.path === selection?.path)
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 : Math.max(0, Math.min(entries.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)))
            const top = next * ROW_HEIGHT
            const list = event.currentTarget
            if (top < list.scrollTop) list.scrollTop = top
            else if (top + ROW_HEIGHT > list.scrollTop + list.clientHeight) list.scrollTop = top + ROW_HEIGHT - list.clientHeight
            void selectFile(entries[next])
          }}>
          <div style={{ height: entries.length * ROW_HEIGHT, position: 'relative' }}>
            {visibleRows.map((entry, index) => <div key={entry.path} id={`rb-entry-${startRow + index}`} role="option" aria-selected={selection?.path === entry.path}
              className={`rb-file-row ${selection?.path === entry.path ? 'is-selected' : ''}${fileMenu?.entry.path === entry.path ? ' has-menu' : ''}`} style={{ top: (startRow + index) * ROW_HEIGHT }}
              onContextMenu={event => {
                event.preventDefault()
                openMenu(entry, event.clientX, event.clientY)
              }}
              onClick={() => { if (!loading) { listRef.current?.focus(); void selectFile(entry) } }}
              onDoubleClick={() => { if (!loading && entry.kind === 'directory') void navigate(entry.path) }}>
              <span className="rb-entry-name" title={entry.path}><FileGlyph entry={entry} /><span>{entry.name}</span>{entry.symlink && <ArrowUp size={10} className="rb-link" />}</span>
              <span>{entry.size === null ? '—' : bytes(entry.size)}</span><time dateTime={entry.modifiedAt}>{entry.modifiedAt ? new Date(entry.modifiedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: '2-digit' }) : ''}</time>
            </div>)}
          </div>
          {!entries.length && <div className="rb-empty"><FolderOpen size={28} /><p>{loading ? 'Opening remote folder…' : query ? 'No matching files' : listing ? 'This folder is empty' : 'Enter a remote path to begin'}</p></div>}
        </div>
        <div className="rb-list-summary">{loading ? <><Loader2 size={12} className="rb-spin" /> Reading folder…</> : <>{entries.length} entries{listing?.truncated && ' · Listing limited; narrow to a subfolder'}</>}</div>
      </section>
      <div className="rb-divider" role="separator" aria-label="Resize file list and preview" aria-orientation="vertical" aria-valuemin={28} aria-valuemax={65} aria-valuenow={Math.round(split)} tabIndex={0}
        onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setSplit(value => Math.max(28, Math.min(65, value + (event.key === 'ArrowRight' ? 2 : -2)))) } }}
        onDoubleClick={() => setSplit(42)} onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault() }}
        onPointerMove={event => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) return; const bounds = layoutRef.current!.getBoundingClientRect(); setSplit(Math.max(28, Math.min(65, (event.clientX - bounds.left) / bounds.width * 100))) }}
        onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }} />
      <section className="rb-preview" aria-label="File preview">
        <div className="rb-preview-heading"><div><span>{previewLabel}</span><strong title={selection?.path}>{selection?.name ?? 'Select a file'}</strong></div>
          {selectedFile && <div className="rb-preview-actions">
            {preview && isMarkdown(selectedFile.name) && <button aria-pressed={source} onClick={() => setSource(value => !value)}>{source ? 'Preview' : 'Source'}</button>}
            <button className="rb-download-button" disabled={choosingDestination || activeTransfers >= 2} onClick={() => void download(selectedFile.path)}><ArrowDownToLine size={14} />Download</button>
          </div>}
        </div>
        <div className="rb-preview-content">
          {!selection || selection.kind === 'directory' ? <div className="rb-empty"><FileText size={34} /><h2>Look before you download.</h2><p>Preview Markdown, PDFs, images and text<br />right here on your remote host.</p>{selection?.kind === 'directory' && <button onClick={() => void navigate(selection.path)}>Open folder <ArrowRight size={14} /></button>}</div>
            : isPdf(selection.name) && context ? <PdfPreview key={selection.path} projectId={`remote-browser:${context.connectionId}`} path={selection.path} kind="file" local={false} fileApi={pdfApi} allowPrint={!sudoScope} />
            : previewBusy ? <div className="rb-empty"><Loader2 className="rb-spin" size={25} /><p>Reading preview…</p></div>
            : previewError ? <div className="rb-empty" role="alert"><p>{previewError}</p><button onClick={() => void selectFile(selection)}>Try again</button></div>
            : preview ? <>
              {preview.truncated && <div className="rb-notice">{preview.binary ? 'Image exceeds the 5 MB preview limit.' : 'Preview shows the first 1 MB.'} Download for the complete file.</div>}
              {preview.imageDataUrl ? <div className="rb-image"><img src={preview.imageDataUrl} alt={selection.name} /></div>
                : preview.binary ? <div className="rb-empty"><File size={30} /><p>No preview for this file type.</p><button onClick={() => void download(selection.path)} disabled={choosingDestination || activeTransfers >= 2}><ArrowDownToLine size={14} />Download file</button></div>
                : isMarkdown(selection.name) && !source ? <div className="rb-document"><MarkdownPreview projectId={null} path={selection.path.slice(1)} content={preview.content} anchor={anchor} loadImage={loadImage} openExternal={openExternal} allowExternalImages={!sudoScope} onError={setError}
                  onOpenProjectPath={(path, fragment) => void selectFile({ path: '/' + path, name: path.split('/').pop()!, kind: 'file', size: null, symlink: false, modifiedAt: '' }, fragment)} /></div>
                  : <RemoteSource key={selection.path} content={preview.content} grammar={language?.grammar} />}
            </> : null}
        </div>
      </section>
    </div>
    <section className="rb-transfers" aria-label="Transfers">
      <header><span><ArrowDownUp size={14} />Transfers{activeTransfers > 0 && <b>{activeTransfers} active</b>}</span><span>{activeTransfers > 0 && 'Closing this window cancels unfinished transfers'}</span></header>
      {transfers.length ? <div className="rb-transfer-list">{transfers.map(item => {
        const isUpload = item.direction === 'upload'
        const Direction = isUpload ? ArrowUpFromLine : ArrowDownToLine
        const status = item.state === 'complete' ? (isUpload ? 'Uploaded' : 'Downloaded')
          : item.state === 'cancelled' ? 'Cancelled' : item.state === 'error' ? 'Failed' : isUpload ? 'Uploading' : 'Downloading'
        return <div className={`rb-transfer rb-transfer-${item.state}`} key={item.id}>
          <Direction size={15} aria-label={isUpload ? 'Upload' : 'Download'} />
          <div><strong title={item.name}>{item.name}</strong><span title={item.error ?? item.destination}>{item.error ?? item.destination}</span></div>
          <span>{item.totalFiles && item.totalFiles > 1 ? `${item.completedFiles}/${item.totalFiles} files · ` : ''}
            {bytes(item.receivedBytes)}{item.state === 'uploading' && item.totalBytes !== undefined && ` / ${bytes(item.totalBytes)}`} · {status}</span>
          {inProgress(item) ? <button onClick={() => void api.cancelTransfer(item.id).catch(failure => setError(message(failure)))}>Cancel</button>
            : item.state === 'complete' && !isUpload ? <button onClick={() => void api.revealDownload(item.id).catch(failure => setError(message(failure)))}>Reveal</button>
            : item.state === 'complete' ? <Check size={15} /> : <span />}
          {item.state === 'uploading' && <progress aria-label="Upload progress" value={item.receivedBytes} max={item.totalBytes || 1} />}
        </div>
      })}</div> : <div className="rb-no-transfers">{sudoScope ? 'Uploads are disabled in read-only sudo mode.' : 'Drop files into this window to upload to the open folder. Existing files won’t be replaced.'}</div>}
    </section>
    {fileMenu && listing && !writeBlocked && <ContextMenu x={fileMenu.x} y={fileMenu.y} onClose={() => setFileMenu(null)}
      items={[
        { id: 'rename', label: 'Rename…', icon: <Pencil size={14} />, action: () => {
          setFileError('')
          setNaming({ action: 'rename', entry: fileMenu.entry, initialName: fileMenu.entry.name })
        } },
        { id: 'duplicate', label: 'Duplicate…', icon: <Copy size={14} />, action: () => {
          setFileError('')
          setNaming({ action: 'duplicate', entry: fileMenu.entry, initialName: copyName(fileMenu.entry.name, listing.entries) })
        } },
        { id: 'delete', label: 'Delete…', icon: <Trash2 size={14} />, separatorBefore: true, danger: true,
          action: () => changeFile(fileMenu.entry, 'delete') }
      ]} />}
    {naming && <FileNameDialog edit={naming} host={context?.connectionName ?? 'SSH host'} busy={fileBusy} error={fileError}
      onClose={() => setNaming(null)} onSubmit={name => void changeFile(naming.entry, naming.action, name)} />}
    <dialog ref={sudoDialogRef} className="rb-sudo-modal" aria-labelledby="rb-sudo-title" onCancel={event => { event.preventDefault(); closeSudoPrompt() }}>
      <div className="rb-modal-icon"><Shield size={19} /></div><h2 id="rb-sudo-title">Open protected folder</h2>
      <p className="rb-modal-host">{context?.connectionName ?? 'SSH host'}</p>
      <p className="rb-modal-copy">Read-only access to one folder. PanePilot doesn’t save the password and locks access after five minutes idle.</p>
      <form onSubmit={submitSudo}><label htmlFor="rb-sudo-path">Absolute folder</label><input id="rb-sudo-path" className="rb-modal-path" value={sudoTarget} onChange={event => setSudoTarget(event.target.value)} spellCheck={false} autoComplete="off" disabled={sudoBusy} required />
        <label htmlFor="rb-sudo-password">Sudo password</label><input ref={passwordRef} id="rb-sudo-password" type="password" autoComplete="off" disabled={sudoBusy} />
        {sudoError && <div className="rb-modal-error" role="alert">{sudoError}</div>}
        <div className="rb-modal-actions"><button type="button" onClick={closeSudoPrompt}>Cancel</button><button type="submit" className="rb-sudo-submit" disabled={sudoBusy}>{sudoBusy ? <Loader2 size={14} className="rb-spin" /> : <ShieldCheck size={14} />}Open folder</button></div>
      </form>
    </dialog>
  </div>
}
