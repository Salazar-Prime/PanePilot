import { useEffect, useState } from 'react'
import type { LatexCompletionIndex } from '@shared/latexIntelligence'
import { startSettledPolling } from './settledPolling'

const cache = new Map<string, LatexCompletionIndex>()
export function useLatexReferenceIndex(projectId: string, enabled: boolean) {
  const [index, setIndex] = useState(cache.get(projectId))
  const [error, setError] = useState('')
  useEffect(() => {
    setIndex(cache.get(projectId)); setError('')
    if (!enabled) return
    let canceled = false
    const stop = startSettledPolling({ intervalMs: 30_000, visibility: document, focus: window,
      run: async () => {
        try {
          if (typeof window.projectConsole.latex.referenceIndex !== 'function') throw Error('Restart PanePilot to load the updated LaTeX tools.')
          const next = await window.projectConsole.latex.referenceIndex(projectId)
          if (canceled) return
          setError('')
          if (JSON.stringify(cache.get(projectId)) !== JSON.stringify(next)) {
            cache.delete(projectId); cache.set(projectId, next)
            while (cache.size > 24) cache.delete(cache.keys().next().value!)
            setIndex(next)
          }
        } catch (caught) { if (!canceled) setError(caught instanceof Error ? caught.message : String(caught)) }
      }
    })
    return () => { canceled = true; stop() }
  }, [projectId, enabled])
  return { index, error }
}
