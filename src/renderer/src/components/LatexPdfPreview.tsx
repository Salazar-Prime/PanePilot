import { PdfPreview } from './PdfPreview'
import type { LatexSourceRequest } from '@shared/latexIntelligence'

export function LatexPdfPreview({ projectId, mainFile, local, proof, sourceRequest, onSourceRequestHandled, visible }: {
  projectId: string
  mainFile: string
  local: boolean
  proof?: boolean
  sourceRequest?: LatexSourceRequest | null
  onSourceRequestHandled?(id: number): void
  visible?: boolean
}) {
  const path = mainFile.replace(/\.tex$/i, '.pdf')
  return <PdfPreview key={`${projectId}:${path}`} projectId={projectId} path={path} kind="latex" local={local} proof={proof}
    sourceRequest={sourceRequest} onSourceRequestHandled={onSourceRequestHandled} visible={visible} />
}
