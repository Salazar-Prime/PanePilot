/** PDF bytes travel through snapshot IPC, never through the text-preview cache. */
export const PDF_PREVIEW_LIMIT = 32 * 1024 * 1024

export function isPdfPath(path: string): boolean {
  return /\.pdf$/i.test(path)
}
