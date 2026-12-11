import { constants, promises as fs } from 'node:fs'
import { isAbsolute, resolve, sep } from 'node:path'
import type { Connection, PdfDocument } from '../shared/types'
import { isPdfPath, PDF_PREVIEW_LIMIT } from '../shared/pdf'
import { readRemoteBinaryFile } from './remote-file-service'

export function validatePdfPath(path: string): void {
  if (typeof path !== 'string' || !isPdfPath(path) || path.length > 4096 ||
    isAbsolute(path) || /[\u0000-\u001f]/.test(path) || path.split(/[\\/]/).includes('..')) {
    throw new Error('Choose a PDF file inside the project folder.')
  }
}

function validatePdf(document: PdfDocument): PdfDocument {
  if (document.size > PDF_PREVIEW_LIMIT || document.dataBase64.length > Math.ceil(PDF_PREVIEW_LIMIT / 3) * 4) {
    throw new Error('PanePilot previews PDFs up to 32 MB. Download this file to open it externally.')
  }
  if (!Buffer.from(document.dataBase64.slice(0, 8), 'base64').subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error(`“${document.path}” is not a valid PDF file.`)
  }
  return document
}

export async function readProjectPdf(root: string, connection: Connection, path: string, signal?: AbortSignal): Promise<PdfDocument> {
  validatePdfPath(path)
  if (connection.kind === 'ssh') {
    const document = await readRemoteBinaryFile(connection.sshAlias ?? connection.name, root, path, PDF_PREVIEW_LIMIT, signal)
    return validatePdf({ path, ...document })
  }
  const realRoot = await fs.realpath(root)
  const target = await fs.realpath(resolve(realRoot, path))
  if (!target.startsWith(`${realRoot}${sep}`)) throw new Error('The requested PDF is outside the project folder.')
  // Resolve first, then refuse a substituted symlink/FIFO at open time.
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('The requested PDF is not a regular file.')
    if (stat.size > PDF_PREVIEW_LIMIT) throw new Error('PanePilot previews PDFs up to 32 MB. Download this file to open it externally.')
    const buffer = Buffer.allocUnsafe(stat.size + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    const after = await handle.stat()
    if (length !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw new Error('The PDF changed while it was being read. Reload to try again.')
    }
    return validatePdf({ path, size: length, modifiedAt: stat.mtime.toISOString(), dataBase64: buffer.subarray(0, length).toString('base64') })
  } finally { await handle.close() }
}
