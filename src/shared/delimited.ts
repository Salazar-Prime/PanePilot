export const DELIMITED_PREVIEW_LIMIT = 25 * 1024 * 1024

export function isDelimitedPath(path: string): boolean {
  return /\.(csv|tsv)$/i.test(path)
}

export function delimiterForPath(path: string): ',' | '\t' {
  return /\.tsv$/i.test(path) ? '\t' : ','
}
