import { PdfPreview } from './PdfPreview'
import type { LatexSourceRequest } from '@shared/latexIntelligence'

export function LatexPdfPreview({ projectId, mainFile, local, sourceRequest, onSourceRequestHandled, visible }: {
  projectId: string
  mainFile: string
  local: boolean
  sourceRequest?: LatexSourceRequest | null
  onSourceRequestHandled?(id: number): void
  visible?: boolean
}) {
  const path = mainFile.replace(/\.tex$/i, '.pdf')
  return <PdfPreview key={`${projectId}:${path}`} projectId={projectId} path={path} kind="latex" local={local}
    sourceRequest={sourceRequest} onSourceRequestHandled={onSourceRequestHandled} visible={visible} />
}
