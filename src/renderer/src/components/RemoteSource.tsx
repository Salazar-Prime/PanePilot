import DOMPurify from 'dompurify'
import { useLayoutEffect, useRef } from 'react'
import SourceHighlightWorker from '../lib/sourceHighlight.worker?worker'

export function RemoteSource({ content, grammar }: { content: string; grammar?: string }) {
  const codeRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const code = codeRef.current!
    code.textContent = content || 'Empty file'
    if (!content || !grammar) return

    // Keep the source readable during tokenization. Closing or switching files
    // cancels the work, including slow regular expressions in a grammar.
    let worker: Worker
    try {
      worker = new SourceHighlightWorker()
    } catch {
      // The plain text remains usable if worker creation is unavailable.
      return
    }
    const timer = window.setTimeout(stop, 2_000)
    function stop() {
      window.clearTimeout(timer)
      worker.onmessage = null
      worker.terminate()
    }
    worker.onerror = stop
    worker.onmessage = ({ data }: MessageEvent<string | null>) => {
      stop()
      const selection = window.getSelection()
      if (!data || (selection && !selection.isCollapsed && selection.containsNode(code, true))) return
      // Only accept color spans. Keep literal HTML, whitespace and CRLF intact.
      const fragment = DOMPurify.sanitize(data.replaceAll('\r', '&#13;'), {
        ALLOWED_TAGS: ['span'], ALLOWED_ATTR: ['class'], RETURN_DOM_FRAGMENT: true
      })
      if (fragment.textContent === content) code.replaceChildren(fragment)
    }
    worker.postMessage({ content, grammar })
    return stop
  }, [content, grammar])

  return <pre className="rb-source" tabIndex={0}><code ref={codeRef} className="hljs" /></pre>
}
