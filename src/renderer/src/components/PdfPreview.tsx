import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  FileType2,
  LoaderCircle,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  Zap
} from 'lucide-react'
import {
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentProxy,
  type PDFDocumentLoadingTask,
  type RenderTask
} from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PdfDocument, PdfSnapshot, ProjectConsoleApi } from '@shared/types'
import {
  loadLatexAutoCompile,
  saveLatexAutoCompile
} from '../lib/latexAutoCompile'
import {
  loadLatexPdfView,
  saveLatexPdfView,
  type LatexPdfViewMemory
} from '../lib/latexViewMemory'
import { loadPdfPageSize, savePdfPageSize } from '../lib/pdfPageLayout'
import type { LatexPdfLocation, LatexSourceRequest } from '@shared/latexIntelligence'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

const MIN_ZOOM = 0.5
const MAX_ZOOM = 2.5
const ZOOM_STEP = 0.25
const DEFAULT_PAGE_WIDTH = 612
const DEFAULT_PAGE_HEIGHT = 792
const AUTO_COMPILE_POLL_MS = 2_500

interface PdfPreviewProps {
  fileApi?: Pick<ProjectConsoleApi['files'], 'getPdfSnapshot' | 'acceptPdfSnapshot' | 'releasePdfSnapshot' | 'printPdfSnapshot'>
  projectId: string
  path: string
  kind: 'file' | 'latex'
  local: boolean
  proof?: boolean
  sourceRequest?: LatexSourceRequest | null
  onSourceRequestHandled?(id: number): void
  visible?: boolean
  allowPrint?: boolean
}

interface LatexPdfPageProps {
  snapshotId: string
  beforeLayoutChange(): void
  afterLayoutChange(): void
  pdf: PDFDocumentProxy
  pageNumber: number
  scrollRoot: HTMLDivElement | null
  zoom: number
  sourceMarker?: (LatexPdfLocation & { id: number }) | null
  onSourceMarkerReady?(id: number, page: number, y: number): void
}

function decodeBase64(value: string): Uint8Array {
  const decoded = window.atob(value)
  const bytes = new Uint8Array(decoded.length)
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index)
  }
  return bytes
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function LatexPdfPage({
  snapshotId,
  beforeLayoutChange,
  afterLayoutChange,
  pdf,
  pageNumber,
  scrollRoot,
  zoom,
  sourceMarker,
  onSourceMarkerReady
}: LatexPdfPageProps) {
  const shellRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [nearViewport, setNearViewport] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [size, setSize] = useState(() => loadPdfPageSize(snapshotId, pageNumber) ?? {
    width: DEFAULT_PAGE_WIDTH,
    height: DEFAULT_PAGE_HEIGHT
  })
  const sizeRef = useRef(size)
  const [marker, setMarker] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  useEffect(() => {
    if (!sourceMarker || sourceMarker.page !== pageNumber) { setMarker(null); return }
    let canceled = false
    void pdf.getPage(pageNumber).then((page) => {
      if (canceled) return
      const viewport = page.getViewport({ scale: 1 })
      const [left, top, right, bottom] = viewport.convertToViewportRectangle([
        sourceMarker.x, page.view[3] - sourceMarker.y - sourceMarker.height,
        sourceMarker.x + sourceMarker.width, page.view[3] - sourceMarker.y
      ])
      const x = Math.max(0, Math.min(viewport.width - 8, Math.min(left, right)))
      const y = Math.max(0, Math.min(viewport.height - 8, Math.min(top, bottom)))
      setMarker({ x, y, width: Math.max(8, Math.min(viewport.width - x, Math.abs(right - left))),
        height: Math.max(8, Math.min(viewport.height - y, Math.abs(bottom - top))) })
      onSourceMarkerReady?.(sourceMarker.id, pageNumber, y)
    }).catch(() => { /* Rendering reports page failures independently. */ })
    return () => { canceled = true }
  }, [pdf, pageNumber, sourceMarker, onSourceMarkerReady])
  useLayoutEffect(afterLayoutChange, [afterLayoutChange, size.width, size.height])

  useEffect(() => {
    const shell = shellRef.current
    if (!shell || !scrollRoot) return
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => setNearViewport(entry.isIntersecting),
      { root: scrollRoot, rootMargin: '1200px 0px' }
    )
    observer.observe(shell)
    return () => observer.disconnect()
  }, [scrollRoot])

  useEffect(() => {
    let cancelled = false
    let renderTask: RenderTask | null = null
    const canvas = canvasRef.current
    if (!canvas) return

    if (!nearViewport) {
      canvas.width = 1
      canvas.height = 1
      setRendering(false)
      return
    }

    void pdf
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return
        const viewport = page.getViewport({ scale: zoom })
        const naturalSize = page.getViewport({ scale: 1 })
        if (sizeRef.current.width !== naturalSize.width || sizeRef.current.height !== naturalSize.height) {
          beforeLayoutChange()
          const nextSize = { width: naturalSize.width, height: naturalSize.height }
          sizeRef.current = nextSize
          savePdfPageSize(snapshotId, pageNumber, nextSize)
          setSize(nextSize)
        } else {
          savePdfPageSize(snapshotId, pageNumber, sizeRef.current)
        }
        if (!nearViewport || !canvasRef.current) return
        const target = canvasRef.current
        const context = target.getContext('2d', { alpha: false })
        if (!context) throw new Error('PanePilot could not prepare a PDF page.')
        const outputScale = Math.max(1, window.devicePixelRatio || 1)
        target.width = Math.max(1, Math.floor(viewport.width * outputScale))
        target.height = Math.max(1, Math.floor(viewport.height * outputScale))
        target.style.width = `${Math.floor(viewport.width)}px`
        target.style.height = `${Math.floor(viewport.height)}px`
        setRendering(true)
        renderTask = page.render({
          canvasContext: context,
          viewport,
          transform:
            outputScale === 1
              ? undefined
              : [outputScale, 0, 0, outputScale, 0, 0],
          background: '#ffffff'
        })
        return renderTask.promise
      })
      .catch((caught) => {
        if (cancelled || caught?.name === 'RenderingCancelledException') return
        // A failed page should not take down navigation for the rest of the PDF.
        console.error(`Could not render PDF page ${pageNumber}`, caught)
      })
      .finally(() => {
        if (!cancelled) setRendering(false)
      })

    return () => {
      cancelled = true
      renderTask?.cancel()
    }
  }, [beforeLayoutChange, nearViewport, pageNumber, pdf, snapshotId, zoom])

  return (
    <div
      ref={shellRef}
      className="latex-pdf-page"
      data-pdf-page={pageNumber}
      style={{ width: size.width * zoom, height: size.height * zoom }}
      aria-label={`Page ${pageNumber}`}
      aria-busy={rendering}
    >
      <span className="latex-pdf-folio" aria-hidden="true">
        {pageNumber}
      </span>
      {rendering && (
        <div className="latex-pdf-rendering">
          <LoaderCircle className="spin" size={17} /> Rendering page {pageNumber}
        </div>
      )}
      <canvas ref={canvasRef} />
      {marker && <div className="latex-pdf-source-marker" aria-label="Source location in PDF"
        style={{ left: marker.x * zoom, top: marker.y * zoom, width: marker.width * zoom, height: marker.height * zoom }} />}
    </div>
  )
}

export function PdfPreview({
  projectId,
  path: expectedPath,
  kind,
  local,
  sourceRequest,
  onSourceRequestHandled,
  visible = true,
  proof = false,
  fileApi,
  allowPrint = true
}: PdfPreviewProps) {
  const isFile = kind === 'file'
  const viewKey = isFile ? JSON.stringify(['files', projectId, expectedPath]) : projectId
  const fileSnapshots = fileApi ?? window.projectConsole?.files
  const snapshotApi = isFile ? fileSnapshots : window.projectConsole.latex
  const savedViewRef = useRef(loadLatexPdfView(viewKey))
  const documentRef = useRef<PDFDocumentProxy | null>(null)
  const snapshotIdRef = useRef<string | null>(null)
  const loadVersionRef = useRef(0)
  const printVersionRef = useRef(0)
  const compileInFlightRef = useRef(false)
  const autoCheckInFlightRef = useRef(false)
  const autoRevisionRef = useRef<string | null>(null)
  const restoredScrollRef = useRef(false)
  const pageNumberRef = useRef(savedViewRef.current?.pageNumber ?? 1)
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [metadata, setMetadata] = useState<
    Pick<PdfDocument, 'path' | 'size' | 'modifiedAt'> | null
  >(null)
  const [pageNumber, setPageNumber] = useState(
    savedViewRef.current?.pageNumber ?? 1
  )
  const [zoom, setZoom] = useState(savedViewRef.current?.zoom ?? 1)
  const [proofScale, setProofScale] = useState(1)
  const proofScaleRef = useRef(proofScale)
  proofScaleRef.current = proofScale
  const [loading, setLoading] = useState(true)
  const [compiling, setCompiling] = useState(false)
  const [autoCompile, setAutoCompile] = useState(() =>
    !isFile && loadLatexAutoCompile(projectId)
  )
  const autoCompileRef = useRef(autoCompile)
  const [printing, setPrinting] = useState(false)
  const [error, setError] = useState('')
  const [autoCompileError, setAutoCompileError] = useState('')
  const [syncError, setSyncError] = useState('')
  const [syncing, setSyncing] = useState(false)
  const [sourceMarker, setSourceMarker] = useState<(LatexPdfLocation & { id: number }) | null>(null)
  const sourceMarkerRef = useRef(sourceMarker)
  sourceMarkerRef.current = sourceMarker
  const scrollRootRef = useRef(scrollRoot)
  const pageElementsRef = useRef<HTMLElement[]>([])
  const zoomRef = useRef(zoom)
  scrollRootRef.current = scrollRoot
  zoomRef.current = zoom
  const latestViewRef = useRef<LatexPdfViewMemory>(savedViewRef.current ?? {
    pageNumber: 1, scrollTop: 0, pageOffset: -34, zoom
  })
  const pendingAnchorRef = useRef<LatexPdfViewMemory | null>(null)

  const currentView = useCallback((): LatexPdfViewMemory => {
    const root = scrollRootRef.current
    if (!root?.isConnected || !root.clientHeight) return latestViewRef.current
    const cachedPage = pageElementsRef.current[pageNumberRef.current - 1]
    const page = cachedPage?.isConnected ? cachedPage : root.querySelector<HTMLElement>(`[data-pdf-page="${pageNumberRef.current}"]`)
    return {
      pageNumber: pageNumberRef.current, scrollTop: root.scrollTop, zoom: zoomRef.current,
      pageOffset: page ? (root.getBoundingClientRect().top - page.getBoundingClientRect().top) / proofScaleRef.current : undefined
    }
  }, [])

  const beforeLayoutChange = useCallback(() => {
    pendingAnchorRef.current ??= currentView()
  }, [currentView])

  const afterLayoutChange = useCallback(() => {
    const root = scrollRootRef.current
    const anchor = pendingAnchorRef.current
    const document = documentRef.current
    if (!root?.clientHeight || !anchor || !document) return
    const page = Math.max(1, Math.min(document.numPages, anchor.pageNumber))
    const cachedPage = pageElementsRef.current[page - 1]
    const element = cachedPage?.isConnected ? cachedPage : root.querySelector<HTMLElement>(`[data-pdf-page="${page}"]`)
    if (!element) return
    if (anchor.pageOffset == null) root.scrollTop = anchor.scrollTop
    else root.scrollTop += element.getBoundingClientRect().top - root.getBoundingClientRect().top + anchor.pageOffset * zoomRef.current * proofScaleRef.current / anchor.zoom
    pageNumberRef.current = page
    setPageNumber(page)
    latestViewRef.current = currentView()
    pendingAnchorRef.current = null
  }, [currentView])

  // Proof Split fits the typeset page inside the half-width reader. Keep
  // page offsets in full-reader units so a layout switch never changes zoom.
  useLayoutEffect(() => {
    if (!visible || !scrollRoot || !pdf || isFile) return
    function applyScale(scale: number) {
      if (Math.abs(scale - proofScaleRef.current) < 0.001) return
      beforeLayoutChange()
      setProofScale(scale)
    }
    if (!proof) { applyScale(1); return }
    const root = scrollRoot
    let canceled = false
    let observer: ResizeObserver | undefined
    let timer: number | undefined
    void pdf.getPage(1).then(page => {
      if (canceled) return
      const width = page.getViewport({ scale: 1 }).width
      const fit = () => {
        if (root.clientWidth) applyScale(Math.max(0.2, Math.min(1, (root.clientWidth - 42) / width)))
      }
      fit()
      observer = new ResizeObserver(() => {
        clearTimeout(timer)
        timer = window.setTimeout(fit, 100)
      })
      observer.observe(root)
    }).catch(() => { /* The page renderer owns PDF errors. */ })
    return () => { canceled = true; observer?.disconnect(); clearTimeout(timer) }
  }, [beforeLayoutChange, isFile, pdf, proof, scrollRoot, visible])

  const releaseSnapshot = useCallback((id: string) => {
    void snapshotApi.releasePdfSnapshot(id).catch(() => {
      // Window destruction also releases every owner-scoped snapshot.
    })
  }, [snapshotApi])

  const installPdf = useCallback(
    async (document: PdfSnapshot, version: number) => {
      const { dataBase64, snapshotId, ...nextMetadata } = document
      let installed = false
      let nextDocument: PDFDocumentProxy | null = null
      let loadingTask: PDFDocumentLoadingTask | null = null
      try {
        if (version !== loadVersionRef.current) return
        loadingTask = getDocument({ data: decodeBase64(dataBase64), isEvalSupported: false })
        nextDocument = await loadingTask.promise
        if (version !== loadVersionRef.current) {
          return
        }
        await snapshotApi.acceptPdfSnapshot(snapshotId)
        if (version !== loadVersionRef.current) {
          return
        }
        beforeLayoutChange()
        const previousDocument = documentRef.current
        const previousSnapshot = snapshotIdRef.current
        documentRef.current = nextDocument
        snapshotIdRef.current = snapshotId
        installed = true
        setPdf(nextDocument)
        setMetadata(nextMetadata)
        const numPages = nextDocument.numPages
        setPageNumber((current) => {
          const nextPage = Math.max(1, Math.min(numPages, current))
          pageNumberRef.current = nextPage
          return nextPage
        })
        if (previousSnapshot) releaseSnapshot(previousSnapshot)
        if (previousDocument) await previousDocument.destroy()
      } finally {
        if (!installed) {
          releaseSnapshot(snapshotId)
          if (nextDocument) await nextDocument.destroy()
          else if (loadingTask) await loadingTask.destroy()
        }
      }
    },
    [beforeLayoutChange, releaseSnapshot, snapshotApi]
  )

  const loadPdf = useCallback(async (refresh = false) => {
    const version = ++loadVersionRef.current
    setLoading(true)
    setError('')
    try {
      await installPdf(
        isFile
          ? await fileSnapshots.getPdfSnapshot(projectId, expectedPath, refresh)
          : await window.projectConsole.latex.getPdfSnapshot(projectId, expectedPath),
        version
      )
    } catch (caught) {
      if (version !== loadVersionRef.current) return
      if (!documentRef.current) {
        setPdf(null)
        setMetadata(null)
      }
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (version === loadVersionRef.current) setLoading(false)
    }
  }, [expectedPath, installPdf, isFile, projectId, fileSnapshots])

  const recompilePdf = useCallback(async () => {
    if (isFile) return
    if (compileInFlightRef.current) return
    compileInFlightRef.current = true
    const version = ++loadVersionRef.current
    setCompiling(true)
    setError('')
    try {
      await installPdf(
        await window.projectConsole.latex.compilePdfSnapshot(projectId),
        version
      )
      void window.projectConsole.latex
        .sourceRevision(projectId)
        .then((revision) => {
          if (version === loadVersionRef.current) {
            autoRevisionRef.current = revision
          }
        })
        .catch(() => {
          // The next enabled watcher tick can establish a fresh baseline.
        })
    } catch (caught) {
      if (version === loadVersionRef.current) {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    } finally {
      compileInFlightRef.current = false
      if (version === loadVersionRef.current) setCompiling(false)
    }
  }, [installPdf, isFile, projectId])

  useEffect(() => {
    void loadPdf()
    return () => {
      loadVersionRef.current += 1
      printVersionRef.current += 1
      const currentDocument = documentRef.current
      documentRef.current = null
      const currentSnapshot = snapshotIdRef.current
      snapshotIdRef.current = null
      if (currentSnapshot) releaseSnapshot(currentSnapshot)
      if (currentDocument) void currentDocument.destroy()
    }
  }, [loadPdf, releaseSnapshot])

  useEffect(() => {
    autoCompileRef.current = autoCompile
    if (isFile || !autoCompile) {
      autoRevisionRef.current = null
      return
    }

    async function checkForSourceChanges() {
      if (!autoCompileRef.current || autoCheckInFlightRef.current) return
      autoCheckInFlightRef.current = true
      try {
        const revision = await window.projectConsole.latex.sourceRevision(projectId)
        if (!autoCompileRef.current) return
        setAutoCompileError('')
        const previous = autoRevisionRef.current
        autoRevisionRef.current = revision
        if (previous != null && previous !== revision) {
          await recompilePdf()
        }
      } catch (caught) {
        if (autoCompileRef.current) {
          setAutoCompileError(
            caught instanceof Error ? caught.message : String(caught)
          )
        }
      } finally {
        autoCheckInFlightRef.current = false
      }
    }

    void checkForSourceChanges()
    const timer = window.setInterval(
      () => void checkForSourceChanges(),
      AUTO_COMPILE_POLL_MS
    )
    return () => {
      autoCompileRef.current = false
      window.clearInterval(timer)
    }
  }, [autoCompile, isFile, projectId, recompilePdf])

  useLayoutEffect(() => {
    if (!pdf || !scrollRoot) return
    pageElementsRef.current = Array.from(scrollRoot.querySelectorAll<HTMLElement>('[data-pdf-page]'))
    if (!restoredScrollRef.current) {
      restoredScrollRef.current = true
      pendingAnchorRef.current = savedViewRef.current ?? latestViewRef.current
    }
    afterLayoutChange()
  }, [afterLayoutChange, pdf, scrollRoot, zoom, proofScale, visible])

  useEffect(() => {
    if (!scrollRoot || !pdf) return
    let frame = 0
    // The stack is ordered and page heights may differ. Cache its nodes once,
    // then locate the reading anchor with O(log pages) geometry reads per frame.
    const pages = pageElementsRef.current
    const updateCurrentPage = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        if (!scrollRoot.clientHeight) return
        const rootBounds = scrollRoot.getBoundingClientRect()
        const anchor = rootBounds.top + Math.min(140, rootBounds.height / 3)
        let low = 0
        let high = pages.length
        while (low < high) {
          const middle = (low + high) >>> 1
          if (pages[middle].getBoundingClientRect().bottom <= anchor) low = middle + 1
          else high = middle
        }
        let closestPage = pageNumberRef.current
        let closestDistance = Number.POSITIVE_INFINITY
        for (const index of [low - 1, low]) {
          const page = pages[index]
          if (!page) continue
          const bounds = page.getBoundingClientRect()
          const distance = bounds.top <= anchor && bounds.bottom > anchor ? 0
            : Math.min(Math.abs(bounds.top - anchor), Math.abs(bounds.bottom - anchor))
          if (distance < closestDistance) {
            closestDistance = distance
            closestPage = Number(page.dataset.pdfPage)
          }
        }
        pageNumberRef.current = closestPage
        setPageNumber(closestPage)
        latestViewRef.current = currentView()
        saveLatexPdfView(viewKey, latestViewRef.current)
      })
    }
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateCurrentPage)
    const stack = scrollRoot.firstElementChild
    if (stack) resizeObserver?.observe(stack)
    scrollRoot.addEventListener('scroll', updateCurrentPage, { passive: true })
    updateCurrentPage()
    return () => {
      resizeObserver?.disconnect()
      scrollRoot.removeEventListener('scroll', updateCurrentPage)
      window.cancelAnimationFrame(frame)
    }
  }, [currentView, pdf, viewKey, scrollRoot, zoom])

  useLayoutEffect(() => {
    latestViewRef.current = currentView()
    saveLatexPdfView(viewKey, latestViewRef.current)
  }, [currentView, pageNumber, viewKey, scrollRoot, zoom])

  useLayoutEffect(() => () => {
    // Layout cleanup runs before DOM detachment resets scrollTop to zero.
    latestViewRef.current = currentView()
    saveLatexPdfView(viewKey, latestViewRef.current)
  }, [currentView, viewKey])

  function goToPage(nextPage: number) {
    if (!pdf || !scrollRoot || !Number.isFinite(nextPage)) return
    const targetPage = Math.max(1, Math.min(pdf.numPages, Math.trunc(nextPage)))
    pageNumberRef.current = targetPage
    setPageNumber(targetPage)
    const target = pageElementsRef.current[targetPage - 1]
    if (!target) return
    const rootBounds = scrollRoot.getBoundingClientRect()
    const targetBounds = target.getBoundingClientRect()
    scrollRoot.scrollTo({
      top: scrollRoot.scrollTop + targetBounds.top - rootBounds.top - 20,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : 'smooth'
    })
  }

  function changeZoom(delta: number) {
    beforeLayoutChange()
    setZoom((current) =>
      Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, current + delta))
    )
  }

  function toggleAutoCompile() {
    const enabled = !autoCompile
    autoCompileRef.current = enabled
    autoRevisionRef.current = null
    setAutoCompile(enabled)
    saveLatexAutoCompile(projectId, enabled)
    setError('')
    setAutoCompileError('')
  }

  useEffect(() => {
    if (isFile || !sourceRequest || !visible || loading) {
      setSyncing(false)
      if (sourceRequest && !visible) onSourceRequestHandled?.(sourceRequest.id)
      return
    }
    let canceled = false
    const id = sourceRequest.id
    const snapshotId = snapshotIdRef.current
    setSourceMarker(null); setSyncError('')
    if (!snapshotId || !pdf) {
      setSyncError('Recompile the PDF to enable source navigation.')
      onSourceRequestHandled?.(id)
      return
    }
    setSyncing(true)
    void (async () => {
      try {
        if (typeof window.projectConsole.latex.forwardSync !== 'function') throw Error('Restart PanePilot to load source-to-PDF navigation.')
        const target = await window.projectConsole.latex.forwardSync(projectId, snapshotId, sourceRequest)
        if (canceled || snapshotId !== snapshotIdRef.current) return
        if (target.page < 1 || target.page > pdf.numPages) throw Error('The SyncTeX page is not in this PDF. Recompile and try again.')
        setSourceMarker({ ...target, id })
      } catch (caught) {
        if (!canceled) setSyncError(caught instanceof Error ? caught.message : String(caught))
      } finally {
        if (!canceled) { setSyncing(false); onSourceRequestHandled?.(id) }
      }
    })()
    return () => { canceled = true }
  }, [sourceRequest, visible, loading, pdf, projectId, isFile, onSourceRequestHandled])

  useLayoutEffect(() => { setSourceMarker(null); setSyncError('') }, [pdf])

  useEffect(() => {
    if (!sourceMarker) return
    const timer = window.setTimeout(() => setSourceMarker(null), 5000)
    return () => window.clearTimeout(timer)
  }, [sourceMarker])

  const sourceMarkerReady = useCallback((id: number, pageNumber: number, y: number) => {
    if (sourceMarkerRef.current?.id !== id) return
    const root = scrollRootRef.current
    const page = root?.querySelector<HTMLElement>(`[data-pdf-page="${pageNumber}"]`)
    if (!root?.clientHeight || !page) return
    pendingAnchorRef.current = null
    root.scrollTop += page.getBoundingClientRect().top - root.getBoundingClientRect().top + y * zoomRef.current * proofScaleRef.current - root.clientHeight * 0.35
    pageNumberRef.current = pageNumber
    setPageNumber(pageNumber)
    latestViewRef.current = currentView()
  }, [currentView])

  async function showInFinder() {
    if (!metadata) return
    setError('')
    try {
      await window.projectConsole.files.showInFolder(projectId, metadata.path)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  async function printPdf() {
    if (!pdf || !metadata || printing) return
    const version = ++printVersionRef.current
    const snapshotId = snapshotIdRef.current
    setPrinting(true)
    setError('')

    try {
      if (!snapshotId) throw new Error('Reload the PDF preview before printing this document.')
      if (isFile) await fileSnapshots.printPdfSnapshot(snapshotId)
      else {
        const snapshot = await window.projectConsole.latex.readPdfSnapshot(snapshotId)
        await window.projectConsole.latex.printPdf({ path: snapshot.path, dataBase64: snapshot.dataBase64 })
      }
    } catch (caught) {
      if (version === printVersionRef.current) {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    } finally {
      if (version === printVersionRef.current) setPrinting(false)
    }
  }

  if (loading && !pdf) {
    return (
      <div className="latex-pdf-state" role="status">
        <LoaderCircle className="spin" size={28} />
        <strong>{isFile ? 'Opening PDF' : 'Opening the compiled paper'}</strong>
        <span>{expectedPath}</span>
      </div>
    )
  }

  if (!pdf || !metadata) {
    return (
      <div className="latex-pdf-state latex-pdf-missing">
        <div className="latex-pdf-file-mark">
          <FileType2 size={24} />
          <span>PDF</span>
        </div>
        <strong>{isFile ? 'Could not preview this PDF' : 'No compiled PDF to preview'}</strong>
        <p>
          {error ||
            autoCompileError ||
            `PanePilot could not open “${expectedPath}”.`}
        </p>
        {isFile ? <small>PDF previews are read-only and support files up to 32 MB. You can also download the original from the file toolbar.</small> : <small>
          Recompile uses <code>latexmk</code> on the project machine and places
          the PDF beside the configured main file.
        </small>}
        <div className="latex-pdf-missing-actions">
          {isFile ? <button className="primary-button" onClick={() => void loadPdf(true)} disabled={loading}>
            <RefreshCw size={13} /> Retry preview
          </button> : <><button
            className={`secondary-button latex-pdf-auto-compile ${
              autoCompile ? 'active' : ''
            }`}
            onClick={toggleAutoCompile}
            aria-pressed={autoCompile}
            title="Compile automatically after LaTeX source files change"
          >
            <Zap size={13} /> Auto compile
          </button>
          <button
            className="primary-button"
            onClick={() => void recompilePdf()}
            disabled={compiling}
          >
            {compiling ? (
              <LoaderCircle className="spin" size={13} />
            ) : (
              <RefreshCw size={13} />
            )}
            {compiling ? 'Compiling…' : 'Recompile'}
          </button></>}
        </div>
      </div>
    )
  }

  return (
    <section className={`latex-pdf-preview${isFile ? ' file-pdf-preview' : ''}`} aria-label={isFile ? 'PDF preview' : 'Compiled PDF preview'}>
      <header className="latex-pdf-toolbar">
        <div className="latex-pdf-document-meta">
          <FileType2 size={16} />
          <span>
            {!isFile && <strong>{metadata.path}</strong>}
            <small>
              {formatBytes(metadata.size)} · {isFile ? 'modified' : 'built'}{' '}
              {new Date(metadata.modifiedAt).toLocaleString()}
            </small>
          </span>
        </div>
        <div className="latex-pdf-page-controls" aria-label="PDF page navigation">
          <button
            className="icon-button"
            disabled={pageNumber <= 1}
            onClick={() => goToPage(pageNumber - 1)}
            aria-label="Previous page"
            title="Previous page"
          >
            <ChevronLeft size={15} />
          </button>
          <label>
            <span className="sr-only">Page</span>
            <input
              type="number"
              min={1}
              max={pdf.numPages}
              value={pageNumber}
              onChange={(event) => goToPage(Number(event.target.value))}
            />
            <small>of {pdf.numPages}</small>
          </label>
          <button
            className="icon-button"
            disabled={pageNumber >= pdf.numPages}
            onClick={() => goToPage(pageNumber + 1)}
            aria-label="Next page"
            title="Next page"
          >
            <ChevronRight size={15} />
          </button>
        </div>
        <div className="latex-pdf-zoom-controls" aria-label="PDF zoom and actions">
          <button
            className="icon-button"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => changeZoom(-ZOOM_STEP)}
            aria-label="Zoom out"
            title="Zoom out"
          >
            <Minus size={14} />
          </button>
          <span>{Math.round(zoom * 100)}%</span>
          <button
            className="icon-button"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => changeZoom(ZOOM_STEP)}
            aria-label="Zoom in"
            title="Zoom in"
          >
            <Plus size={14} />
          </button>
          {!isFile && <button
            className={`secondary-button latex-pdf-auto-compile ${
              autoCompile ? 'active' : ''
            }`}
            onClick={toggleAutoCompile}
            aria-pressed={autoCompile}
            title={
              autoCompile
                ? 'Auto compile is on for this project'
                : 'Compile automatically after LaTeX source files change'
            }
          >
            <Zap size={13} /> Auto compile
          </button>}
          {isFile ? <button className="icon-button file-pdf-reload" disabled={loading || printing}
            onClick={() => void loadPdf(true)} aria-label="Reload PDF" title="Reload PDF from the project machine">
            {loading ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}
          </button> : <button
            className="secondary-button latex-pdf-compile-button"
            disabled={compiling || printing}
            onClick={() => void recompilePdf()}
            title="Run latexmk and reload this PDF"
          >
            {compiling ? (
              <LoaderCircle className="spin" size={13} />
            ) : (
              <RefreshCw size={13} />
            )}
            {compiling ? 'Compiling…' : 'Recompile'}
          </button>}
          {local && !isFile && (
            <button
              className="icon-button"
              onClick={() => void showInFinder()}
              aria-label="Show compiled PDF in Finder"
              title="Show compiled PDF in Finder"
            >
              <FolderOpen size={14} />
            </button>
          )}
          {allowPrint && <button
            className="secondary-button latex-pdf-print-button"
            disabled={printing || compiling || loading}
            onClick={() => void printPdf()}
            title="Open the system print dialog"
          >
            {printing ? (
              <LoaderCircle className="spin" size={14} />
            ) : (
              <Printer size={14} />
            )}
            {printing ? 'Opening print dialog…' : 'Print'}
          </button>}
        </div>
      </header>
      {syncing && <div className="latex-pdf-sync-status" role="status">Locating source in PDF…</div>}
      {(error || autoCompileError || syncError) && (
        <div className="latex-pdf-inline-error">
          {error || autoCompileError || syncError}
        </div>
      )}
      <div className="latex-pdf-pasteboard" ref={setScrollRoot}>
        <div className="latex-pdf-pages">
          {Array.from({ length: pdf.numPages }, (_, index) => (
            <LatexPdfPage
              key={`${snapshotIdRef.current}:${index + 1}`}
              snapshotId={snapshotIdRef.current!}
              beforeLayoutChange={beforeLayoutChange}
              afterLayoutChange={afterLayoutChange}
              pdf={pdf}
              pageNumber={index + 1}
              scrollRoot={scrollRoot}
              zoom={zoom * proofScale}
              sourceMarker={sourceMarker?.page === index + 1 ? sourceMarker : null}
              onSourceMarkerReady={sourceMarkerReady}
            />
          ))}
        </div>
      </div>
    </section>
  )
}
