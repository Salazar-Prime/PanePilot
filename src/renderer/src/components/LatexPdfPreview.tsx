import { PdfPreview } from './PdfPreview'

export function LatexPdfPreview({ projectId, mainFile, local }: {
  projectId: string
  mainFile: string
  local: boolean
}) {
  const path = mainFile.replace(/\.tex$/i, '.pdf')
  return <PdfPreview key={`${projectId}:${path}`} projectId={projectId} path={path} kind="latex" local={local} />
}
