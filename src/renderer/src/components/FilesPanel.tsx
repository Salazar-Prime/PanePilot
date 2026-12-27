import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ChevronRight,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  File,
  FileCode2,
  FileType2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Link2Off,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Share2,
  Table2,
  X
} from 'lucide-react'
import type {
  FileEntry,
  FilePreview,
  GoogleDriveUploadResult,
  Project
} from '@shared/types'
import { addFileManagementActions } from '../lib/monacoFinderAction'
import { fileLanguage } from '../lib/fileLanguage'
import { isMarkdownPath } from '../lib/markdown'
import { isHtmlPath } from '../lib/htmlPreview'
import { isPdfPath } from '@shared/pdf'
import { isDelimitedPath } from '@shared/delimited'
import { decorateDelimitedSource } from '../lib/delimitedSource'
import '../delimited-preview.css'
import { keepFileTab, openPreviewTab, protectFileTab, type OpenFileTab } from '../lib/fileTabs'
import { FilesWorkspaceCache, releaseTablePreview, restoreEvictedPreview, type CachedFileTab } from '../lib/filesWorkspaceCache'
import { useActiveTabVisibility } from '../lib/useActiveTabVisibility'
import { HtmlPreview } from './HtmlPreview'
import { cachedUpdateRestartGuard, useUpdateRestartGuard } from '../lib/updateRestartGuards'
import type { ProjectFileOpenRequest } from '../lib/terminalFileLinks'
import { Editor, monaco, discardEditorDraft, forgetEditorModel } from '../lib/monaco'
import {
  MarkdownPreview,
  type MarkdownPreviewAnchor
} from './MarkdownPreview'
import { ContextMenu } from './ContextMenu'
import {
  FileEntryDialog,
  type FileEntryDialogMode
} from './FileEntryDialog'

interface FilesPanelProps {
  project: Project
  initialPath?: string
  openFileRequest?: ProjectFileOpenRequest | null
  onChanged?(): Promise<void>
}

interface FilesPanelSnapshot {
  path: string
  entries: FileEntry[]
  openFiles: CachedFileTab[]
  activeFilePath: string | null
  loaded: boolean
  searchQuery: string
  searchResults: FileEntry[]
}

interface PendingMarkdownAnchor extends MarkdownPreviewAnchor {
  path: string
}

interface FileEntryDialogRequest {
  mode: FileEntryDialogMode
  parentPath: string
  entry: FileEntry | null
}

const filesPanelCache = new FilesWorkspaceCache<FilesPanelSnapshot>()
const PdfPreview = lazy(() => import('./PdfPreview').then((module) => ({ default: module.PdfPreview })))
const DelimitedPreview = lazy(() => import('./DelimitedPreview'))
const fileImportListeners = new Map<string, Set<() => void>>()

function notifyFilesImported(projectId: string): void {
  const cached = filesPanelCache.get(projectId)
  if (cached) filesPanelCache.set(projectId, { ...cached, loaded: false })
  fileImportListeners.get(projectId)?.forEach((refresh) => refresh())
}

function uniqueEntries(entries: FileEntry[]): FileEntry[] {
  const unique = new Map<string, FileEntry>()
  for (const entry of entries) unique.set(entry.path, entry)
  return [...unique.values()]
}

export function FilesPanel(props: FilesPanelProps) {
  return <FilesPanelInstance key={props.project.id} {...props} />
}

function FilesPanelInstance({
  project,
  initialPath = '.',
  openFileRequest = null,
  onChanged
}: FilesPanelProps) {
  const cached = filesPanelCache.get(project.id)
  const [listing, setListing] = useState(() => ({
    path: cached?.path ?? initialPath,
    entries: uniqueEntries(cached?.entries ?? []),
    loaded: cached?.loaded ?? false
  }))
  const [openFiles, setOpenFiles] = useState<CachedFileTab[]>(
    cached?.openFiles ?? []
  )
  const [activeFilePath, setActiveFilePath] = useState<string | null>(
    cached?.activeFilePath ?? cached?.openFiles.at(-1)?.preview.path ?? null
  )
  const fileTabsRef = useActiveTabVisibility(activeFilePath, JSON.stringify(openFiles.map((file) => file.preview.path)))
  const [searchQuery, setSearchQuery] = useState(cached?.searchQuery ?? '')
  const [searchResults, setSearchResults] = useState<FileEntry[]>(
    uniqueEntries(cached?.searchResults ?? [])
  )
  const [searching, setSearching] = useState(false)
  const [searchRevision, setSearchRevision] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [reloadError, setReloadError] = useState<{ path: string; message: string } | null>(null)
  const [reloadRevision, setReloadRevision] = useState(0)
  const [saving, setSaving] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [dropHover, setDropHover] = useState(false)
  const [dropError, setDropError] = useState('')
  const [uploadingToDrive, setUploadingToDrive] = useState(false)
  const [changingDriveSharing, setChangingDriveSharing] = useState(false)
  const [driveMessage, setDriveMessage] = useState('')
  const [driveUpload, setDriveUpload] = useState<GoogleDriveUploadResult | null>(
    null
  )
  const [publicDriveLink, setPublicDriveLink] = useState<string | null>(null)
  const [markdownAnchor, setMarkdownAnchor] =
    useState<PendingMarkdownAnchor | null>(null)
  const [fileEntryDialog, setFileEntryDialog] =
    useState<FileEntryDialogRequest | null>(null)
  const [entryMenu, setEntryMenu] = useState<{
    entry: FileEntry
    x: number
    y: number
  } | null>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const finderActionRef = useRef<{ dispose(): void } | null>(null)
  const activeFinderPathRef = useRef<string | null>(null)
  const pendingRevealRef = useRef<ProjectFileOpenRequest | null>(null)
  const initialPathRef = useRef(initialPath)
  const listingRequestRef = useRef(0)
  const pendingFileOpenRef = useRef<{ path: string; keepOpen: boolean; request: number } | null>(null)
  const markdownLinkRequestRef = useRef(0)
  const mountedRef = useRef(false)
  const dropPendingRef = useRef(false)
  const dragDepthRef = useRef(0)
  const listingRef = useRef(listing)
  listingRef.current = listing
  const path = listing.path
  const entries = listing.entries
  const loaded = listing.loaded
  const activeFile =
    openFiles.find((file) => file.preview.path === activeFilePath) ?? null
  const preview = activeFile?.preview ?? null
  const draft = activeFile?.draft ?? ''
  const editing = activeFile?.editing ?? false
  const markdown = Boolean(preview && isMarkdownPath(preview.path))
  const html = Boolean(preview && isHtmlPath(preview.path))
  const pdf = Boolean(preview && isPdfPath(preview.path))
  const delimited = Boolean(preview && !preview.binary && isDelimitedPath(preview.path))
  const renderedPreview = markdown || html || delimited
  useUpdateRestartGuard(openFiles.some((file) => file.draft !== file.preview.content)
    ? `Save unsaved files in ${project.name} before updating PanePilot.`
    : saving || uploadingToDrive || changingDriveSharing ? 'Wait for file operations to finish before updating.' : null)
  const viewMode = activeFile?.viewMode ?? (renderedPreview ? 'preview' : 'source')
  activeFinderPathRef.current = preview?.path ?? null

  useEffect(() => {
    setDriveMessage('')
    setDriveUpload(null)
    setPublicDriveLink(null)
  }, [preview?.path])

  function updateOpenFile(
    filePath: string,
    update: (file: OpenFileTab) => OpenFileTab
  ): void {
    setOpenFiles((current) =>
      current.map((file) =>
        file.preview.path === filePath ? protectFileTab(update(file)) : file
      )
    )
  }

  async function load(nextPath = path) {
    const request = ++listingRequestRef.current
    pendingFileOpenRef.current = null
    setLoading(true)
    setError('')
    try {
      const nextEntries = await window.projectConsole.files.list(
        project.id,
        nextPath
      )
      if (request !== listingRequestRef.current) return
      setListing({
        path: nextPath,
        entries: uniqueEntries(nextEntries),
        loaded: true
      })
    } catch (caught) {
      if (request !== listingRequestRef.current) return
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (request === listingRequestRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (!loaded) void load(path)
  }, [])

  useEffect(() => {
    const releaseCache = filesPanelCache.acquire(project.id)
    mountedRef.current = true
    let active = true
    const resetDrag = () => { dragDepthRef.current = 0; setDropHover(false) }
    const refresh = () => {
      // Only refresh the listing. Never reopen a file, replace a draft, or
      // navigate back to the drop folder if the user has moved elsewhere.
      const currentPath = listingRef.current.path
      const request = listingRequestRef.current
      setListing((current) => ({ ...current, loaded: false }))
      setSearchRevision((current) => current + 1)
      void window.projectConsole.files.list(project.id, currentPath).then((nextEntries) => {
        if (active && request === listingRequestRef.current && currentPath === listingRef.current.path) {
          setListing({ path: currentPath, entries: uniqueEntries(nextEntries), loaded: true })
        }
      }).catch((caught) => {
        if (active) setDropError(`Files transferred, but refreshing the folder failed: ${String(caught)}`)
      })
    }
    const listeners = fileImportListeners.get(project.id) ?? new Set<() => void>()
    listeners.add(refresh)
    fileImportListeners.set(project.id, listeners)
    window.addEventListener('blur', resetDrag)
    window.addEventListener('dragend', resetDrag)
    return () => {
      active = false
      mountedRef.current = false
      listingRequestRef.current++
      pendingFileOpenRef.current = null
      listeners.delete(refresh)
      if (!listeners.size) fileImportListeners.delete(project.id)
      window.removeEventListener('blur', resetDrag)
      window.removeEventListener('dragend', resetDrag)
      releaseCache()
    }
  }, [project.id])

  useEffect(() => {
    if (!activeFile?.previewEvicted) return
    const filePath = activeFile.preview.path
    let active = true
    setReloadError(null)
    void window.projectConsole.files.preview(project.id, filePath).then((nextPreview) => {
      if (!active) return
      if (nextPreview.path !== filePath) throw new Error('The file preview returned a different path.')
      setOpenFiles((current) => current.map((file) => restoreEvictedPreview(file, nextPreview)))
    }).catch((caught) => {
      if (active) setReloadError({ path: filePath, message: caught instanceof Error ? caught.message : String(caught) })
    })
    return () => { active = false }
  }, [project.id, activeFilePath, activeFile?.previewEvicted, reloadRevision])

  async function importDroppedFiles(files: File[]): Promise<void> {
    if (dropPendingRef.current) {
      setDropError('A file drop is already in progress here. Wait for it to finish before dropping more files.')
      return
    }
    const destination = listingRef.current.path
    if (!window.projectConsole.files.importFiles) {
      setDropError('Restart PanePilot to enable file drops in Files.')
      return
    }
    dropPendingRef.current = true
    setDropError('')
    try {
      const result = await window.projectConsole.files.importFiles(project.id, destination, files)
      if (result.paths.length) notifyFilesImported(project.id)
      if (mountedRef.current && result.error) setDropError(result.error)
    } catch (caught) {
      if (mountedRef.current) setDropError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      dropPendingRef.current = false
    }
  }

  useEffect(
    () => () => {
      finderActionRef.current?.dispose()
    },
    []
  )

  useEffect(() => {
    if (initialPathRef.current === initialPath) return
    initialPathRef.current = initialPath
    void load(initialPath)
  }, [initialPath])

  useEffect(() => {
    const snapshotFiles = openFiles.map(releaseTablePreview)
    if (snapshotFiles.some((file, i) => file !== openFiles[i] && file.preview.path !== activeFilePath)) {
      setOpenFiles(current => current.map(file => file.preview.path === activeFilePath ? file : releaseTablePreview(file)))
    }
    filesPanelCache.set(project.id, {
      path,
      entries,
      openFiles: snapshotFiles,
      activeFilePath,
      loaded,
      searchQuery,
      searchResults
    })
    cachedUpdateRestartGuard(`files:${project.id}`, openFiles.some((file) => file.draft !== file.preview.content)
      ? `Save unsaved files in ${project.name} before updating PanePilot.` : null)
  }, [
    activeFilePath,
    listing,
    openFiles,
    project.id,
    searchQuery,
    searchResults
  ])

  useEffect(() => {
    const query = searchQuery.trim()
    if (!query) {
      setSearching(false)
      setSearchResults([])
      setError('')
      return
    }
    let active = true
    const timer = window.setTimeout(() => {
      setSearching(true)
      setError('')
      void window.projectConsole.files
        .search(project.id, query)
        .then((results) => {
          if (active) setSearchResults(uniqueEntries(results))
        })
        .catch((caught) => {
          if (active) {
            setError(caught instanceof Error ? caught.message : String(caught))
          }
        })
        .finally(() => {
          if (active) setSearching(false)
        })
    }, 220)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [project.id, searchQuery, searchRevision])

  const pathParts = path === '.' ? [] : path.split('/')
  const searchingPaths = Boolean(searchQuery.trim())
  const displayedEntries = uniqueEntries(searchingPaths ? searchResults : entries)

  function addOpenFile(
    nextPreview: FilePreview,
    requestedViewMode?: 'preview' | 'source',
    keepOpen = false
  ): void {
    setOpenFiles((current) => openPreviewTab(current.map((file) => restoreEvictedPreview(file, nextPreview)), {
      preview: nextPreview,
      draft: nextPreview.content,
      editing: false,
      temporary: !keepOpen,
      viewMode: requestedViewMode ??
        (isMarkdownPath(nextPreview.path) || isHtmlPath(nextPreview.path) || isDelimitedPath(nextPreview.path) ? 'preview' : 'source')
    }, requestedViewMode))
    setActiveFilePath(nextPreview.path)
    if (nextPreview.binary) editorRef.current = null
  }

  async function openFile(filePath: string, keepOpen = false) {
    const pending = pendingFileOpenRef.current
    if (pending?.path === filePath && pending.request === listingRequestRef.current) {
      pending.keepOpen ||= keepOpen
      return
    }
    setMarkdownAnchor(null)
    setError('')
    const existingFile = openFiles.find(
      (file) => file.preview.path === filePath
    )
    if (existingFile) {
      cancelPendingFileOpen()
      if (keepOpen) setOpenFiles((current) => keepFileTab(current, filePath))
      setActiveFilePath(filePath)
      pendingRevealRef.current = null
      return
    }
    const listingRequest = ++listingRequestRef.current
    const opening = { path: filePath, keepOpen, request: listingRequest }
    pendingFileOpenRef.current = opening
    setLoading(true)
    try {
      const parent = filePath.split('/').slice(0, -1).join('/') || '.'
      const [nextEntries, nextPreview] = await Promise.all([
        parent === path
          ? Promise.resolve(entries)
          : window.projectConsole.files.list(project.id, parent),
        window.projectConsole.files.preview(project.id, filePath)
      ])
      if (listingRequest !== listingRequestRef.current) return
      setListing({
        path: parent,
        entries: uniqueEntries(nextEntries),
        loaded: true
      })
      pendingRevealRef.current = null
      addOpenFile(nextPreview, undefined, opening.keepOpen)
    } catch (caught) {
      if (listingRequest !== listingRequestRef.current) return
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (pendingFileOpenRef.current === opening) pendingFileOpenRef.current = null
      if (listingRequest === listingRequestRef.current) setLoading(false)
    }
  }

  async function openLinkedPath(
    openRequest: ProjectFileOpenRequest,
    requestedAnchor: PendingMarkdownAnchor | null = null
  ) {
    const listingRequest = ++listingRequestRef.current
    const opening = { path: openRequest.path, keepOpen: false, request: listingRequest }
    pendingFileOpenRef.current = opening
    setLoading(true)
    setError('')
    try {
      const result = await window.projectConsole.files.open(
        project.id,
        openRequest.path
      )
      if (listingRequest !== listingRequestRef.current) return
      setSearchQuery('')
      setListing({
        path: result.directoryPath,
        entries: uniqueEntries(result.entries),
        loaded: true
      })
      if (result.kind === 'directory') {
        pendingRevealRef.current = null
        setMarkdownAnchor(null)
        return
      }
      if (!result.preview) throw new Error('The file could not be previewed.')
      pendingRevealRef.current = openRequest
      setMarkdownAnchor(requestedAnchor)
      addOpenFile(
        result.preview,
        openRequest.line == null ? undefined : 'source',
        opening.keepOpen
      )
    } catch (caught) {
      if (listingRequest !== listingRequestRef.current) return
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (pendingFileOpenRef.current === opening) pendingFileOpenRef.current = null
      if (listingRequest === listingRequestRef.current) setLoading(false)
    }
  }

  function cancelPendingFileOpen(): void {
    const pending = pendingFileOpenRef.current
    pendingFileOpenRef.current = null
    if (pending?.request !== listingRequestRef.current) return
    listingRequestRef.current++
    setLoading(false)
  }

  function closeFile(filePath: string): void {
    const index = openFiles.findIndex(
      (file) => file.preview.path === filePath
    )
    if (index < 0) return
    const file = openFiles[index]
    if (
      file.editing &&
      file.draft !== file.preview.content &&
      !window.confirm('Discard your unsaved file changes?')
    ) {
      return
    }
    cancelPendingFileOpen()
    forgetEditorModel(`panepilot-files/${project.id}/${filePath}`, editorRef.current)
    const remaining = openFiles.filter(
      (candidate) => candidate.preview.path !== filePath
    )
    setOpenFiles(remaining)
    if (activeFilePath === filePath) {
      setActiveFilePath(
        remaining[Math.min(index, remaining.length - 1)]?.preview.path ?? null
      )
      pendingRevealRef.current = null
      editorRef.current = null
    }
  }

  async function openEntry(entry: FileEntry) {
    if (entry.kind === 'directory') {
      await navigate(entry.path)
      return
    }
    await openFile(entry.path)
  }

  async function navigate(nextPath: string) {
    setSearchQuery('')
    await load(nextPath)
  }

  function revealRequestedPosition(
    editor = editorRef.current
  ): void {
    const request = pendingRevealRef.current
    if (
      !editor ||
      !request ||
      !preview ||
      request.path !== preview.path ||
      request.line == null
    ) {
      return
    }
    const position = {
      lineNumber: Math.max(1, request.line),
      column: Math.max(1, request.column ?? 1)
    }
    editor.setPosition(position)
    editor.revealPositionInCenter(position)
    editor.focus()
  }

  useEffect(() => {
    if (
      !openFileRequest ||
      openFileRequest.projectId !== project.id
    ) {
      return
    }
    void openLinkedPath(openFileRequest)
  }, [openFileRequest?.requestId])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      revealRequestedPosition()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [preview?.path, openFileRequest?.requestId, viewMode])

  useEffect(() => {
    if (!renderedPreview || viewMode !== 'preview') return
    editorRef.current = null
    finderActionRef.current?.dispose()
    finderActionRef.current = null
  }, [renderedPreview, viewMode, preview?.path])

  useEffect(() => {
    setDriveMessage('')
  }, [preview?.path])

  async function save() {
    if (!preview || preview.readOnly || preview.truncated || preview.binary) return
    const filePath = preview.path
    const savedDraft = draft
    setSaving(true)
    setError('')
    try {
      await window.projectConsole.files.save(project.id, filePath, savedDraft)
      updateOpenFile(filePath, (file) => ({
        ...file,
        preview: { ...file.preview, content: savedDraft },
        editing: file.draft !== savedDraft
      }))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setSaving(false)
    }
  }

  async function download() {
    if (!preview) return
    await downloadPath(preview.path)
  }

  async function downloadPath(filePath: string) {
    setDownloading(true)
    setError('')
    try {
      await window.projectConsole.files.download(project.id, filePath)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setDownloading(false)
    }
  }

  async function copyFilePath(filePath: string) {
    setError('')
    try {
      await window.projectConsole.system.copyText(
        copyableProjectPath(project, filePath)
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  function requestCreate(mode: 'create-file' | 'create-directory', parentPath = path) {
    setEntryMenu(null)
    setFileEntryDialog({ mode, parentPath, entry: null })
  }

  function requestRename(entry: FileEntry) {
    setEntryMenu(null)
    setFileEntryDialog({
      mode: 'rename',
      parentPath: parentPathFor(entry.path),
      entry
    })
  }

  async function applyFileEntryOperation(name: string) {
    if (!fileEntryDialog) return
    setError('')
    if (fileEntryDialog.mode === 'create-file') {
      const createdPath = await window.projectConsole.files.createFile(
        project.id,
        fileEntryDialog.parentPath,
        name
      )
      setSearchQuery('')
      await openLinkedPath({
        projectId: project.id,
        requestId: ++markdownLinkRequestRef.current,
        path: createdPath,
        line: null,
        column: null
      })
      return
    }
    if (fileEntryDialog.mode === 'create-directory') {
      await window.projectConsole.files.createDirectory(
        project.id,
        fileEntryDialog.parentPath,
        name
      )
      setSearchQuery('')
      await load(fileEntryDialog.parentPath)
      return
    }

    const entry = fileEntryDialog.entry
    if (!entry) return
    const nextPath = await window.projectConsole.files.rename(
      project.id,
      entry.path,
      name
    )
    const previousPath = entry.path
    for (const file of openFiles) {
      if (file.preview.path === previousPath || file.preview.path.startsWith(`${previousPath}/`)) {
        forgetEditorModel(`panepilot-files/${project.id}/${file.preview.path}`, editorRef.current)
      }
    }
    setOpenFiles((current) =>
      current.map((file) => {
        const remapped = remapDescendantPath(
          file.preview.path,
          previousPath,
          nextPath
        )
        return remapped === file.preview.path
          ? file
          : { ...file, preview: { ...file.preview, path: remapped } }
      })
    )
    setActiveFilePath((current) =>
      current == null
        ? null
        : remapDescendantPath(current, previousPath, nextPath)
    )
    setSearchQuery('')
    const nextListingPath = remapDescendantPath(
      path,
      previousPath,
      nextPath
    )
    await load(nextListingPath)
  }

  async function uploadToDrive() {
    if (!preview) return
    setUploadingToDrive(true)
    setDriveMessage('')
    setDriveUpload(null)
    setError('')
    try {
      const status = await window.projectConsole.googleDrive.status(project.id)
      if (!status.connected) {
        throw new Error(
          'Connect an rclone Drive account and folder from the project toolbar first.'
        )
      }
      const result = await window.projectConsole.googleDrive.uploadFile(
        project.id,
        preview.path
      )
      setDriveUpload(result)
      setDriveMessage(
        `${result.updated ? 'Updated' : 'Uploaded'} ${preview.path} → ${result.destination}`
      )
      void onChanged?.().catch(() => undefined)
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught)
      if (!/canceled/i.test(message)) setError(message)
    } finally {
      setUploadingToDrive(false)
    }
  }

  async function copyDriveLink() {
    if (!driveUpload) return
    try {
      await navigator.clipboard.writeText(driveUpload.webViewLink)
      setDriveMessage(`Copied Drive link for ${driveUpload.name}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  async function createPublicDriveLink() {
    if (!driveUpload || !preview) return
    setChangingDriveSharing(true)
    setError('')
    try {
      const result = await window.projectConsole.googleDrive.createPublicLink(
        project.id,
        preview.path
      )
      setPublicDriveLink(result.url)
      await window.projectConsole.system.copyText(result.url)
      setDriveMessage(`Created and copied a public link for ${driveUpload.name}`)
      void onChanged?.().catch(() => undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setChangingDriveSharing(false)
    }
  }

  async function copyPublicDriveLink() {
    if (!publicDriveLink || !driveUpload) return
    try {
      await window.projectConsole.system.copyText(publicDriveLink)
      setDriveMessage(`Copied the public link for ${driveUpload.name}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  async function removePublicDriveLink() {
    if (!publicDriveLink || !preview || !driveUpload) return
    setChangingDriveSharing(true)
    setError('')
    try {
      await window.projectConsole.googleDrive.removePublicLink(
        project.id,
        preview.path
      )
      setPublicDriveLink(null)
      setDriveMessage(`Stopped public sharing for ${driveUpload.name}`)
      void onChanged?.().catch(() => undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setChangingDriveSharing(false)
    }
  }

  async function showPathInFinder(filePath: string) {
    setError('')
    try {
      await window.projectConsole.files.showInFolder(project.id, filePath)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  async function showInFinder() {
    if (preview) await showPathInFinder(preview.path)
  }

  function openMarkdownProjectPath(
    filePath: string,
    fragment: string | null
  ): void {
    const requestId = ++markdownLinkRequestRef.current
    void openLinkedPath(
      {
        projectId: project.id,
        requestId,
        path: filePath,
        line: null,
        column: null
      },
      fragment ? { path: filePath, fragment, requestId } : null
    )
  }

  return (
    <div className={`files-layout${dropHover ? ' files-drop-target' : ''}`}
      onDragEnterCapture={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        dragDepthRef.current++
        setDropHover(true)
      }}
      onDragOverCapture={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'copy'
        setDropHover(true)
      }}
      onDragLeaveCapture={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.stopPropagation()
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (!dragDepthRef.current) setDropHover(false)
      }}
      onDropCapture={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        dragDepthRef.current = 0
        setDropHover(false)
        void importDroppedFiles(Array.from(event.dataTransfer.files))
      }}
    >
      {dropHover && <div className="files-drop-hint" role="status">
        <Copy size={18} />
        <span>Copy into <strong>{project.name}{path === '.' ? '' : ` / ${path}`}</strong></span>
        <small>Originals stay where they are · Existing files won’t be replaced</small>
      </div>}
      <aside className="file-browser">
        <div className="file-browser-header">
          <div className="breadcrumbs">
            <button onClick={() => void navigate('.')}>
              <FolderOpen size={14} />
              {project.name}
            </button>
            {pathParts.map((part, index) => (
              <span key={`${part}-${index}`}>
                <ChevronRight size={13} />
                <button
                  onClick={() =>
                    void navigate(pathParts.slice(0, index + 1).join('/'))
                  }
                >
                  {part}
                </button>
              </span>
            ))}
          </div>
          <div className="file-browser-actions">
            <button
              className="icon-button"
              onClick={() => requestCreate('create-file')}
              aria-label={`Create file in ${path}`}
              title="New file"
            >
              <FilePlus2 size={15} />
            </button>
            <button
              className="icon-button"
              onClick={() => requestCreate('create-directory')}
              aria-label={`Create folder in ${path}`}
              title="New folder"
            >
              <FolderPlus size={15} />
            </button>
            <button
              className="icon-button"
              onClick={() => {
                if (searchingPaths) {
                  setSearchRevision((current) => current + 1)
                } else {
                  void load()
                }
              }}
              aria-label={searchingPaths ? 'Refresh file search' : 'Refresh files'}
            >
              <RefreshCw size={15} className={loading || searching ? 'spin' : ''} />
            </button>
          </div>
        </div>
        <div className="file-search">
          <Search size={14} />
          <input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search project paths"
            aria-label="Search project files"
          />
          {searching ? (
            <RefreshCw className="spin" size={13} />
          ) : searchQuery ? (
            <button
              onClick={() => setSearchQuery('')}
              aria-label="Clear file search"
            >
              <X size={13} />
            </button>
          ) : null}
        </div>
        {dropError && <div className="file-error" role="alert">
          <p>{dropError}</p>
          <button onClick={() => setDropError('')}>Dismiss</button>
        </div>}
        {error ? (
          <div className="file-error">
            <p>{error}</p>
          </div>
        ) : (
          <div
            className="file-list"
            key={`${project.id}:${searchingPaths ? 'search' : path}:${searchQuery.trim()}`}
          >
            {path !== '.' && !searchingPaths && (
              <button
                className="file-row"
                onClick={() => {
                  const parent = path.split('/').slice(0, -1).join('/') || '.'
                  void navigate(parent)
                }}
              >
                <Folder size={16} />
                <span>..</span>
              </button>
            )}
            {displayedEntries.map((entry) => (
              <button
                key={entry.path}
                className={`file-row ${preview?.path === entry.path ? 'selected' : ''}`}
                onClick={(event) => { if (event.detail < 2) void openEntry(entry) }}
                onDoubleClick={() => {
                  if (entry.kind === 'file') void openFile(entry.path, true)
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  setEntryMenu({
                    entry,
                    x: event.clientX,
                    y: event.clientY
                  })
                }}
              >
                {entry.kind === 'directory' ? <Folder size={16} /> : <File size={16} />}
                <span>{searchingPaths ? entry.path : entry.name}</span>
                {entry.size != null && <small>{formatBytes(entry.size)}</small>}
              </button>
            ))}
            {searchingPaths && !searching && displayedEntries.length === 0 && (
              <div className="file-search-empty">
                No project paths match “{searchQuery.trim()}”.
              </div>
            )}
          </div>
        )}
      </aside>
      <main className="file-preview">
        {openFiles.length > 0 && (
          <div className="file-preview-tabs" role="tablist" aria-label="Open files" ref={fileTabsRef}>
            {openFiles.map((file) => {
              const selected = file.preview.path === activeFilePath
              const dirty = file.draft !== file.preview.content
              return (
                <div
                  className={`file-preview-tab ${selected ? 'selected' : ''}${file.temporary ? ' temporary' : ''}`}
                  key={file.preview.path}
                  data-active-tab={selected}
                  data-file-path={file.preview.path}
                >
                  <button
                    className="file-preview-tab-select"
                    role="tab"
                    aria-selected={selected}
                    title={`${file.preview.path}${file.temporary ? ' · Temporary preview — click to keep open' : ''}`}
                    onClick={() => {
                      cancelPendingFileOpen()
                      setOpenFiles((current) => keepFileTab(current, file.preview.path))
                      setActiveFilePath(file.preview.path)
                      pendingRevealRef.current = null
                      setMarkdownAnchor(null)
                    }}
                  >
                    {file.preview.imageMimeType ? (
                      <ImageIcon size={13} />
                    ) : isPdfPath(file.preview.path) ? (
                      <FileType2 size={13} />
                    ) : isDelimitedPath(file.preview.path) ? (
                      <Table2 size={13} />
                    ) : (
                      <FileCode2 size={13} />
                    )}
                    <span>{fileName(file.preview.path)}</span>
                    {dirty && <i aria-label="Unsaved changes" />}
                  </button>
                  <div className="tab-hover-actions">
                    <button
                      className="file-preview-tab-close"
                      aria-label={`Close ${fileName(file.preview.path)}`}
                      title="Close file"
                      onClick={() => closeFile(file.preview.path)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {preview ? (
          <>
            <div className={delimited ? 'preview-header csv-header' : 'preview-header'}>
              {preview.imageMimeType ? (
                <ImageIcon size={16} />
              ) : pdf ? (
                <FileType2 size={16} />
              ) : delimited ? (
                <Table2 size={16} />
              ) : (
                <FileCode2 size={16} />
              )}
              <span>{preview.path}</span>
              {(preview.truncated || preview.readOnly) && !pdf && (
                <small>
                  {preview.imageMimeType
                    ? 'Image exceeds 5 MB · preview disabled'
                    : delimited && preview.readOnly
                    ? preview.truncated ? 'First 25 MB · read-only' : 'Over 1 MB · read-only'
                    : 'First 1 MB · editing disabled'}
                </small>
              )}
              {driveMessage && (
                <small className="drive-upload-result">{driveMessage}</small>
              )}
              {renderedPreview && (
                <div
                  className="preview-mode-switch"
                  role="group"
                  aria-label={delimited ? 'Table view' : html ? 'HTML view' : 'Markdown view'}
                >
                  <button
                    className={viewMode === 'preview' ? 'active' : ''}
                    aria-pressed={viewMode === 'preview'}
                    onClick={() =>
                      updateOpenFile(preview.path, (file) => ({
                        ...file,
                        viewMode: 'preview'
                      }))
                    }
                  >
                    {delimited ? 'Table' : 'Preview'}
                  </button>
                  <button
                    className={viewMode === 'source' ? 'active' : ''}
                    aria-pressed={viewMode === 'source'}
                    onClick={() =>
                      updateOpenFile(preview.path, (file) => ({
                        ...file,
                        viewMode: 'source'
                      }))
                    }
                  >
                    Source
                  </button>
                </div>
              )}
              <div className="preview-actions">
                {driveUpload && (
                  <>
                    <button
                      className="secondary-button"
                      onClick={() => void copyDriveLink()}
                      title="Copy the private Google Drive link"
                    >
                      <Copy size={13} /> Copy Drive link
                    </button>
                    <button
                      className="secondary-button"
                      onClick={() =>
                        void window.projectConsole.system.openExternal(
                          driveUpload.webViewLink
                        )
                      }
                      title="Open this uploaded file in Google Drive"
                    >
                      <ExternalLink size={13} /> Open in Drive
                    </button>
                    {publicDriveLink ? (
                      <>
                        <button
                          className="secondary-button"
                          onClick={() => void copyPublicDriveLink()}
                          title="Copy the public link; anyone with it can open the file"
                        >
                          <Share2 size={13} /> Copy public link
                        </button>
                        <button
                          className="secondary-button"
                          onClick={() => void removePublicDriveLink()}
                          disabled={changingDriveSharing}
                          title="Remove public access created by PanePilot"
                        >
                          <Link2Off size={13} />
                          {changingDriveSharing ? 'Stopping…' : 'Stop sharing'}
                        </button>
                      </>
                    ) : (
                      <button
                        className="secondary-button"
                        onClick={() => void createPublicDriveLink()}
                        disabled={changingDriveSharing}
                        title="Create a public link that anyone with the link can open"
                      >
                        <Share2 size={13} />
                        {changingDriveSharing ? 'Creating…' : 'Create public link'}
                      </button>
                    )}
                  </>
                )}
                <button
                  className="secondary-button"
                  onClick={() => void copyFilePath(preview.path)}
                  title="Copy the full project file path"
                >
                  <Copy size={13} /> Copy path
                </button>
                <button
                  className="secondary-button"
                  onClick={() =>
                    requestRename({
                      name: fileName(preview.path),
                      path: preview.path,
                      kind: 'file',
                      size: null
                    })
                  }
                  title="Rename the saved project file"
                >
                  <Pencil size={13} /> Rename
                </button>
                {project.connectionId === 'local' && (
                  <button
                    className="secondary-button"
                    onClick={() => void showInFinder()}
                    title="Reveal the saved project file in Finder"
                  >
                    <FolderOpen size={13} /> Show in Finder
                  </button>
                )}
                <button
                  className="secondary-button drive-upload-button"
                  onClick={() => void uploadToDrive()}
                  disabled={
                    uploadingToDrive ||
                    (editing && draft !== preview.content)
                  }
                  title={
                    editing && draft !== preview.content
                      ? 'Save or cancel your edits before uploading the saved file'
                      : 'Upload the authoritative saved file to this project’s Google Drive folder'
                  }
                >
                  <CloudUpload size={13} />{' '}
                  {uploadingToDrive ? 'Uploading…' : 'Upload to Drive'}
                </button>
                <button
                  className="secondary-button"
                  onClick={() => void download()}
                  disabled={downloading}
                  title="Download the saved project file"
                >
                  <Download size={13} />{' '}
                  {downloading ? 'Downloading…' : 'Download'}
                </button>
                {!pdf && !preview.binary &&
                  !preview.truncated && !preview.readOnly &&
                  (editing ? (
                    <>
                      <button
                        className="secondary-button"
                        onClick={() => {
                          discardEditorDraft(`panepilot-files/${project.id}/${preview.path}`, preview.content)
                          updateOpenFile(preview.path, (file) => ({
                            ...file,
                            draft: file.preview.content,
                            editing: false
                          }))
                        }}
                        disabled={saving}
                      >
                        <X size={13} /> Cancel
                      </button>
                      <button
                        className="primary-button"
                        onClick={() => void save()}
                        disabled={saving || draft === preview.content}
                      >
                        <Save size={13} /> {saving ? 'Saving…' : 'Save'}
                      </button>
                    </>
                  ) : (
                    <button
                      className="secondary-button"
                      onClick={() =>
                        updateOpenFile(preview.path, (file) => ({
                          ...file,
                          editing: true,
                          viewMode: 'source'
                        }))
                      }
                    >
                      <Pencil size={13} /> Edit
                    </button>
                  ))}
              </div>
            </div>
            {pdf ? (
              <Suspense fallback={<div className="latex-pdf-state" role="status">Opening PDF…</div>}>
                <PdfPreview key={JSON.stringify([project.id, preview.path])} projectId={project.id}
                  path={preview.path} kind="file" local={project.connectionId === 'local'} />
              </Suspense>
            ) : activeFile?.previewEvicted ? (
              <div className="preview-empty" role="status">
                {reloadError?.path === preview.path ? (
                  <div>
                    <p>Could not reload this {delimited ? 'table' : 'image'}: {reloadError.message}</p>
                    <button className="secondary-button" onClick={() => setReloadRevision((revision) => revision + 1)}>Retry preview</button>
                  </div>
                ) : delimited ? 'Loading table…' : 'Loading image preview…'}
              </div>
            ) : preview.imageDataUrl ? (
              <div className="file-image-preview">
                <img
                  src={preview.imageDataUrl}
                  alt={fileName(preview.path)}
                />
              </div>
            ) : preview.imageMimeType ? (
              <div className="preview-empty">
                This image is larger than the 5 MB preview limit. Download it to
                view the full file.
              </div>
            ) : preview.binary ? (
              <div className="preview-empty">Binary files can’t be previewed.</div>
            ) : delimited && viewMode === 'preview' ? (
              <Suspense fallback={<div className="preview-empty" role="status">Opening table…</div>}>
                <DelimitedPreview key={preview.path} path={preview.path} content={editing ? draft : preview.content}
                  truncated={preview.truncated} />
              </Suspense>
            ) : markdown && viewMode === 'preview' ? (
              <MarkdownPreview
                projectId={project.id}
                path={preview.path}
                content={editing ? draft : preview.content}
                anchor={
                  markdownAnchor?.path === preview.path
                    ? markdownAnchor
                    : null
                }
                onOpenProjectPath={openMarkdownProjectPath}
                onError={setError}
              />
            ) : html && viewMode === 'preview' ? (
              <HtmlPreview
                key={`${project.id}:${preview.path}`}
                projectId={project.id}
                path={preview.path}
                content={editing ? draft : preview.content}
                anchor={markdownAnchor?.path === preview.path ? markdownAnchor : null}
                onOpenProjectPath={openMarkdownProjectPath}
                onError={setError}
              />
            ) : (
              <div className="file-editor-shell">
                <Editor
                  path={`panepilot-files/${project.id}/${preview.path}`}
                  savedValue={preview.content}
                  language={delimited ? 'plaintext' : fileLanguage(preview.path, preview.content)?.monaco ?? 'plaintext'}
                  theme="vs-dark"
                  value={editing ? draft : preview.content}
                  onChange={preview.readOnly ? undefined : (value) =>
                    updateOpenFile(preview.path, (file) => ({
                      ...file,
                      draft: value ?? ''
                    }))
                  }
                  onMount={(editor) => {
                    editorRef.current = editor
                    if (delimited) decorateDelimitedSource(editor, preview.path, preview.truncated)
                    finderActionRef.current?.dispose()
                    finderActionRef.current = addFileManagementActions(editor, {
                      copyPath: async () => {
                        const filePath = activeFinderPathRef.current
                        if (filePath) await copyFilePath(filePath)
                      },
                      rename: () => {
                        const filePath = activeFinderPathRef.current
                        if (!filePath) return
                        requestRename({
                          name: fileName(filePath),
                          path: filePath,
                          kind: 'file',
                          size: null
                        })
                      },
                      download: async () => {
                        const filePath = activeFinderPathRef.current
                        if (filePath) await downloadPath(filePath)
                      },
                      showInFinder:
                        project.connectionId === 'local'
                          ? async () => {
                              const filePath = activeFinderPathRef.current
                              if (filePath) await showPathInFinder(filePath)
                            }
                          : undefined
                    })
                    revealRequestedPosition(editor)
                  }}
                  options={{
                    automaticLayout: true,
                    readOnly: !editing,
                    domReadOnly: !editing,
                    minimap: { enabled: false },
                    fontFamily: '"SFMono-Regular", "Cascadia Code", monospace',
                    fontSize: 12,
                    lineHeight: 20,
                    padding: { top: 14 },
                    renderLineHighlight: editing ? 'line' : 'none',
                    scrollBeyondLastLine: false,
                    smoothScrolling: true,
                    wordWrap: delimited ? 'off' : 'on'
                  }}
                />
              </div>
            )}
          </>
        ) : (
          <div className="preview-empty">
            <FileCode2 size={32} />
            <p>Select a file to preview it.</p>
            <span>Choose Edit before making changes.</span>
          </div>
        )}
      </main>
      {entryMenu && (
        <ContextMenu
          x={entryMenu.x}
          y={entryMenu.y}
          items={[
            {
              id: 'open',
              label: entryMenu.entry.kind === 'directory' ? 'Open folder' : 'Open file',
              icon:
                entryMenu.entry.kind === 'directory' ? (
                  <FolderOpen size={14} />
                ) : (
                  <FileCode2 size={14} />
                ),
              action: () => openEntry(entryMenu.entry)
            },
            {
              id: 'copy-path',
              label: 'Copy path',
              icon: <Copy size={14} />,
              action: () => copyFilePath(entryMenu.entry.path)
            },
            {
              id: 'rename',
              label: 'Rename…',
              icon: <Pencil size={14} />,
              action: () => requestRename(entryMenu.entry)
            },
            ...(entryMenu.entry.kind === 'file'
              ? [
                  {
                    id: 'download',
                    label: 'Download…',
                    icon: <Download size={14} />,
                    action: () => downloadPath(entryMenu.entry.path)
                  }
                ]
              : [
                  {
                    id: 'new-file',
                    label: 'New file here…',
                    icon: <FilePlus2 size={14} />,
                    separatorBefore: true,
                    action: () =>
                      requestCreate('create-file', entryMenu.entry.path)
                  },
                  {
                    id: 'new-folder',
                    label: 'New folder here…',
                    icon: <FolderPlus size={14} />,
                    action: () =>
                      requestCreate('create-directory', entryMenu.entry.path)
                  }
                ])
          ]}
          onClose={() => setEntryMenu(null)}
        />
      )}
      {fileEntryDialog && (
        <FileEntryDialog
          mode={fileEntryDialog.mode}
          location={
            fileEntryDialog.mode === 'rename'
              ? fileEntryDialog.entry?.path ?? fileEntryDialog.parentPath
              : fileEntryDialog.parentPath
          }
          initialValue={
            fileEntryDialog.mode === 'rename'
              ? fileEntryDialog.entry?.name
              : ''
          }
          onSubmit={applyFileEntryOperation}
          onClose={() => setFileEntryDialog(null)}
        />
      )}
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function fileName(path: string): string {
  return path.split('/').at(-1) || path
}

function parentPathFor(path: string): string {
  return path.split('/').slice(0, -1).join('/') || '.'
}

function remapDescendantPath(
  candidate: string,
  previousPath: string,
  nextPath: string
): string {
  if (candidate === previousPath) return nextPath
  return candidate.startsWith(`${previousPath}/`)
    ? `${nextPath}${candidate.slice(previousPath.length)}`
    : candidate
}

function copyableProjectPath(project: Project, relativePath: string): string {
  const folder = project.folder.replace(/\/+$/, '')
  const fullPath = relativePath === '.' ? folder : `${folder}/${relativePath}`
  return project.connectionId === 'local'
    ? fullPath
    : `${project.connectionId.replace(/^ssh:/, '')}:${fullPath}`
}
