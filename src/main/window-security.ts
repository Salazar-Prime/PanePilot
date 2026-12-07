import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * The one document allowed to own the main window and call application IPC:
 * the bundled renderer file, or the Vite dev server origin in development.
 */
export type AppDocument =
  | { kind: 'file'; path: string }
  | { kind: 'dev-server'; origin: string }

export function appDocument(rendererFile: string, devServerUrl?: string | null): AppDocument {
  if (devServerUrl) return { kind: 'dev-server', origin: new URL(devServerUrl).origin }
  return { kind: 'file', path: rendererFile }
}

function localFilePath(url: URL): string | null {
  if (url.protocol !== 'file:' || (url.host && url.host !== 'localhost')) return null
  try {
    return fileURLToPath(url)
  } catch {
    // Chromium tolerates a literal `%` in an install path that Node rejects.
    try {
      return decodeURIComponent(url.pathname)
    } catch {
      return url.pathname
    }
  }
}

/** Query and fragment are ignored; any other file, scheme, or origin is foreign. */
export function isAppDocumentUrl(document: AppDocument, candidate: string | null | undefined): boolean {
  if (!candidate) return false
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    return false
  }
  if (document.kind === 'dev-server') return url.origin === document.origin
  const path = localFilePath(url)
  return path !== null &&
    (path === document.path || path === localFilePath(pathToFileURL(document.path)))
}

interface SenderFrame {
  url: string
}

interface SenderEvent {
  sender: { mainFrame: SenderFrame | null } | null
  senderFrame: SenderFrame | null
}

/**
 * Application IPC is honoured only from the main frame of the main window
 * while that frame still shows the application document. A foreign page that
 * reaches the window, or any subframe, gets no access to terminals or files.
 */
export function isTrustedIpcSender(
  document: AppDocument,
  mainContents: unknown,
  event: SenderEvent
): boolean {
  if (!mainContents || !event.sender || event.sender !== mainContents) return false
  const frame = event.senderFrame
  return frame !== null && frame === event.sender.mainFrame && isAppDocumentUrl(document, frame.url)
}
