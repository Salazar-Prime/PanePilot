import type { editor, IDisposable } from 'monaco-editor'
import { delimiterForPath } from '../../../shared/delimited'
import { createDelimitedWorker } from './delimitedWorker'

export interface DelimitedFieldSpan {
  start: number
  end: number
}

/** Return UTF-16 source spans for fields in a logical delimited record. */
export function delimitedFieldSpans(
  source: string,
  start: number,
  end: number,
  delimiter: string
): DelimitedFieldSpan[] {
  const spans: DelimitedFieldSpan[] = []
  let fieldStart = start
  let quoted = false
  for (let i = start; i < end; i++) {
    const ch = source.charCodeAt(i)
    if (ch === 34 && (quoted || i === fieldStart || (i === 1 && source.charCodeAt(0) === 0xfeff))) {
      if (quoted && source.charCodeAt(i + 1) === 34 && i + 1 < end) i++
      else quoted = !quoted
    } else if (!quoted && source.startsWith(delimiter, i) && i + delimiter.length <= end) {
      spans.push({ start: fieldStart, end: i })
      i += delimiter.length - 1
      fieldStart = i + 1
    }
  }
  spans.push({ start: fieldStart, end })
  return spans
}

export function decorateDelimitedSource(
  instance: editor.IStandaloneCodeEditor,
  path: string,
  truncated: boolean
): void {
  let disposed = false
  let worker: Worker | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let frame = 0
  let starts: Int32Array | undefined
  let decorations: editor.IEditorDecorationsCollection | undefined
  const listeners: IDisposable[] = []
  const model = instance.getModel()
  if (!model) return
  const delimiter = delimiterForPath(path)

  const clearWork = () => {
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      worker.terminate()
      worker = undefined
    }
    starts = undefined
    decorations?.clear()
  }

  const render = () => {
    frame = 0
    if (disposed || !starts || instance.getModel() !== model) return
    const ranges = instance.getVisibleRanges()
    if (!ranges.length) return
    const lineStart = model.getOffsetAt({ lineNumber: ranges[0].startLineNumber, column: 1 })
    const lineEndNo = ranges.at(-1)!.endLineNumber
    const visibleEnd = model.getOffsetAt({ lineNumber: lineEndNo, column: model.getLineMaxColumn(lineEndNo) })
    let lo = 0
    let hi = starts.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if ((starts[mid] < 0 ? ~starts[mid] : starts[mid]) < lineStart) lo = mid + 1
      else hi = mid
    }
    let idx = Math.max(0, lo - 1)
    const next: editor.IModelDeltaDecoration[] = []
    for (; idx < starts.length && next.length < 4000; idx++) {
      const encoded = starts[idx]
      const bad = encoded < 0
      const recordStart = bad ? -encoded - 1 : encoded
      const following = starts[idx + 1]
      const recordEnd = following === undefined ? model.getValueLength() : following < 0 ? ~following : following
      if (recordStart > visibleEnd) break
      if (recordEnd < lineStart) continue
      if (bad) {
        const pos = model.getPositionAt(recordStart)
        next.push({
          range: { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber,
            startColumn: 1, endColumn: model.getLineMaxColumn(pos.lineNumber) },
          options: { isWholeLine: true, className: 'csv-source-issue',
            hoverMessage: { value: 'Malformed quotes or unexpected field count' } }
        })
      }
      if (recordEnd - recordStart > 128 * 1024) continue
      const from = model.getPositionAt(recordStart)
      const to = model.getPositionAt(recordEnd)
      const record = model.getValueInRange({ startLineNumber: from.lineNumber, startColumn: from.column,
        endLineNumber: to.lineNumber, endColumn: to.column }).replace(/[\r\n]+$/, '')
      const spans = delimitedFieldSpans(record, 0, record.length, delimiter)
      spans.forEach((span, field) => {
        if (span.start === span.end || next.length >= 4000) return
        const a = model.getPositionAt(recordStart + span.start)
        const b = model.getPositionAt(recordStart + span.end)
        next.push({
          range: { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column },
          options: { inlineClassName: `csv-ink-${field % 6}` }
        })
      })
    }
    decorations ??= instance.createDecorationsCollection()
    decorations.set(next)
  }
  const scheduleRender = () => {
    if (!frame) frame = requestAnimationFrame(render)
  }
  const build = () => {
    if (disposed) return
    clearWork()
    let nextWorker: Worker
    try { nextWorker = createDelimitedWorker() } catch { return }
    worker = nextWorker
    nextWorker.onmessage = (event: MessageEvent<{ type: 'source'; starts: Int32Array }>) => {
      if (disposed || worker !== nextWorker) return
      nextWorker.terminate()
      worker = undefined
      if (event.data?.type !== 'source') return
      starts = event.data.starts
      scheduleRender()
    }
    nextWorker.onerror = () => {
      if (worker === nextWorker) { nextWorker.terminate(); worker = undefined }
    }
    nextWorker.postMessage({ type: 'source', content: model.getValue(), delimiter, truncated })
  }
  const changed = () => {
    clearWork()
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(build, 200)
  }
  listeners.push(instance.onDidScrollChange(scheduleRender), instance.onDidLayoutChange(scheduleRender), model.onDidChangeContent(changed), instance.onDidDispose(() => {
    disposed = true
    if (debounce) clearTimeout(debounce)
    if (frame) cancelAnimationFrame(frame)
    clearWork()
    listeners.forEach(listener => listener.dispose())
  }))
  build()
}
