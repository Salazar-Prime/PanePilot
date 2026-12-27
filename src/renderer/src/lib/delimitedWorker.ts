import type { DelimitedInput, Rectangle, TablePage, TableQuery, TableSummary } from './delimitedData'

export type DelimitedRequest =
  | ({ type: 'source' | 'load' } & DelimitedInput)
  | { type: 'query'; revision: number; query: TableQuery }
  | { type: 'page' | 'copy'; revision: number; bounds: Rectangle }

export type DelimitedResponse =
  | { type: 'source'; starts: Int32Array }
  | { type: 'summary'; revision: number; summary: TableSummary }
  | { type: 'page'; revision: number; page: TablePage }
  | { type: 'copy'; revision: number; text: string }
  | { type: 'error'; message: string; copying: boolean }

export function createDelimitedWorker(): Worker {
  return new Worker(new URL('./delimited.worker.ts', import.meta.url), { type: 'module' })
}
