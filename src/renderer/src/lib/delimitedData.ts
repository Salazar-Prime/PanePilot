import Papa from 'papaparse'

export interface DelimitedInput { content: string; delimiter: ',' | '\t'; truncated: boolean }
export interface TableQuery {
  header: boolean
  search: string
  sort: { column: number; direction: 1 | -1 } | null
}
export interface Cell { row: number; column: number }
export interface Rectangle { top: number; bottom: number; left: number; right: number }
export interface TableSummary {
  headings: string[]
  widths: number[]
  total: number
  count: number
  issues: number
  limited: boolean
}
export interface PageRow { number: number; issue: boolean; cells: string[] }
export interface TablePage extends Rectangle { rows: PageRow[] }

export function columnName(index: number): string {
  let name = ''
  for (let i = index + 1; i > 0; i = Math.floor((i - 1) / 26)) {
    name = String.fromCharCode(65 + (i - 1) % 26) + name
  }
  return name
}

export function rectangle(a: Cell, b: Cell): Rectangle {
  return { top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row),
    left: Math.min(a.column, b.column), right: Math.max(a.column, b.column) }
}

// Also bound expansion from unusually dense inputs, not just bytes on disk.
// One million 28px rows fit Chromium's scroll range.
const MAX_ROWS = 1_000_000
const MAX_CELLS = 4_000_000
const MAX_COLUMNS = 4096

/** Both views use the parser's logical record boundaries, including multiline fields. */
function scan(input: DelimitedInput, visit: (fields: string[], start: number, issue: boolean) => void): boolean {
  const { content, delimiter, truncated } = input
  let start = 0
  let rows = 0
  let cells = 0
  let columns = 0
  let limited = false
  const bom = content.charCodeAt(0) === 0xfeff ? 1 : 0
  Papa.parse<string[]>(content, {
    delimiter,
    // Avoid materializing an array of every physical line before step can abort.
    fastMode: false,
    step({ data, errors, meta }, parser) {
      const end = meta.cursor + bom
      // Papa emits an extra empty record after a final newline. Retain interior blank lines.
      if (start >= content.length) return
      if (truncated && end === content.length && (errors.length || !content.endsWith(meta.linebreak))) return
      rows++
      cells += data.length
      if (rows > MAX_ROWS || cells > MAX_CELLS || data.length > MAX_COLUMNS) {
        limited = true
        parser.abort()
        return
      }
      columns ||= data.length
      visit(data, start, errors.length > 0 || data.length !== columns)
      start = end
    }
  })
  return limited
}

// Offset 0 can itself be malformed; encode bad records as the bitwise complement.
export function sourceRecords(input: DelimitedInput): Int32Array {
  const starts: number[] = []
  scan(input, (_, offset, issue) => starts.push(issue ? ~offset : offset))
  return Int32Array.from(starts)
}

const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Retain values in the worker, never duplicate a large parsed file into the DOM thread. */
export class DelimitedData {
  private readonly records: string[][] = []
  private readonly issues: boolean[] = []
  private readonly limited: boolean
  private columns = 0
  private readonly widths: number[] = []
  private order: number[] = []
  private first = 0

  constructor(input: DelimitedInput) {
    this.limited = scan(input, (row, _, issue) => {
      this.records.push(row)
      this.issues.push(issue)
      this.columns = Math.max(this.columns, row.length)
      if (this.records.length <= 100) {
        row.forEach((value, i) => {
          const padding = this.records.length === 1 ? 66 : 28
          this.widths[i] = Math.min(320, Math.max(this.widths[i] ?? 96, value.length * 7.5 + padding))
        })
      }
    })
  }

  query({ header, search, sort }: TableQuery): TableSummary {
    this.first = header && this.records.length ? 1 : 0
    const term = search.trim().toLowerCase()
    const rows = this.records
    this.order = []
    let issues = 0
    for (let i = this.first; i < rows.length; i++) {
      if (term && !rows[i].some(value => value.toLowerCase().includes(term))) continue
      this.order.push(i)
      if (this.issues[i]) issues++
    }
    if (sort) {
      const { column, direction } = sort
      const isNumeric = this.order.every(i => !rows[i][column] || numeric.test(rows[i][column]))
      this.order.sort((a, b) => {
        const x = rows[a][column] ?? ''
        const y = rows[b][column] ?? ''
        if (!x || !y) return Number(!x) - Number(!y)
        return direction * (isNumeric ? Number(x) - Number(y) : natural.compare(x, y))
      })
    }
    const headings = Array.from({ length: this.columns }, (_, c) => header ? (rows[0][c] ?? '').slice(0, 256) : '')
    return { headings, widths: this.widths, count: this.order.length, total: rows.length - this.first,
      issues: issues + Number(header && !!this.issues[0]), limited: this.limited }
  }

  page(bounds: Rectangle): TablePage {
    const { top, bottom, left, right } = bounds
    const rows = this.order.slice(top, bottom + 1).map(i => ({
      number: i - this.first + 1,
      issue: this.issues[i],
      cells: this.records[i].slice(left, right + 1).map(s => s.length > 2048 ? s.slice(0, 2048) + '…' : s)
    }))
    return { ...bounds, rows }
  }

  copy({ top, bottom, left, right }: Rectangle): string {
    if (top === bottom && left === right) return this.records[this.order[top]][left] ?? ''
    if ((bottom - top + 1) * (right - left + 1) > 1_000_000) throw new Error('Select fewer cells to copy.')
    const lines: string[] = []
    for (let r = top; r <= bottom; r++) {
      const row = this.records[this.order[r]]
      const cells: string[] = []
      for (let c = left; c <= right; c++) {
        const value = row[c] ?? ''
        cells.push(/["\t\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value)
      }
      lines.push(cells.join('\t'))
    }
    return lines.join('\n')
  }
}
