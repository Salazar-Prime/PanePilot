import { describe, expect, it } from 'vitest'
import { delimiterForPath, isDelimitedPath } from '../src/shared/delimited'
import { columnName, DelimitedData, rectangle, sourceRecords } from '../src/renderer/src/lib/delimitedData'

const all = { search: '', sort: null, header: true }
const csv = (content: string, truncated = false) => ({ content, delimiter: ',' as const, truncated })
const first = { top: 0, bottom: 10, left: 0, right: 4 }

describe('delimited file data', () => {
  it('detects only CSV/TSV paths and supports wider column addresses', () => {
    expect(['foo.CSV', 'a/test.TsV', 'foo.csv.txt', 'filecsv'].map(isDelimitedPath)).toEqual([true, true, false, false])
    expect(delimiterForPath('a.TSV')).toBe('\t')
    expect([0, 25, 26, 51, 52, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA'])
  })

  it('parses quoted commas, CRLF, doubled quotes, empty fields, BOM and duplicate headings losslessly', () => {
    const input = csv('\uFEFFid,note,note\r\n001,"a,b","said ""hi"""\r\n2,"a\r\nb",\r\n')
    const data = new DelimitedData(input)
    expect(data.query(all)).toMatchObject({ count: 2, headings: ['id', 'note', 'note'], issues: 0 })
    expect(data.page(first).rows.map(r => r.cells)).toEqual([['001', 'a,b', 'said "hi"'], ['2', 'a\r\nb', '']])
    expect(Array.from(sourceRecords(input))).toEqual([0, input.content.indexOf('001'), input.content.indexOf('2,')])
    expect(data.copy({ top: 1, bottom: 1, left: 1, right: 1 })).toBe('a\r\nb')
    expect(data.copy({ top: 0, bottom: 1, left: 0, right: 2 })).toBe('001\ta,b\t"said ""hi"""\n2\t"a\r\nb"\t')
  })

  it('filters TSV rows and copies in view order without changing the underlying data', () => {
    const data = new DelimitedData({ ...csv('label\tcost\nTea\t10\nTea 2\t2.5\nWater\t2.4\nMore\t-3\n'), delimiter: '\t' })
    expect(data.query({ ...all, search: 'TEA', sort: { column: 1, direction: 1 } })).toMatchObject({ count: 2, total: 4 })
    const range = rectangle({ row: 1, column: 1 }, { row: 0, column: 0 })
    expect(data.copy(range)).toBe('Tea 2\t2.5\nTea\t10')
    data.query({ ...all, sort: { column: 1, direction: 1 } })
    expect(data.page(first).rows.map(r => r.number)).toEqual([4, 3, 2, 1])
    data.query({ ...all, header: false })
    expect(data.copy(range)).toBe('label\tcost\nTea\t10')
  })

  it('reports malformed, short and wide rows while preserving their positions and cells', () => {
    const input = csv('a,b\n1\n2,3,4\n5,"unfinished')
    const data = new DelimitedData(input)
    expect(data.query(all)).toMatchObject({ issues: 3, headings: ['a', 'b', ''], count: 3 })
    expect(data.page(first).rows.every(row => row.issue)).toBe(true)
    expect(data.copy({ top: 0, bottom: 1, left: 1, right: 2 })).toBe('\t\n3\t4')
    expect(Array.from(sourceRecords(input))).toEqual([0, ~4, ~6, ~12])
  })

  it('never treats a partial last record as a valid row or as a syntax error', () => {
    for (const suffix of ['3,part', '3,"multi\nline', '3,"multi\n', '']) {
      const data = new DelimitedData(csv('a,b\n1,2\n' + suffix, true))
      expect(data.query(all)).toMatchObject({ count: 1, issues: 0 })
    }
    expect(new DelimitedData(csv('')).query(all)).toMatchObject({ count: 0, headings: [] })
    expect(new DelimitedData(csv('only\n\nlast')).query(all).count).toBe(2)
    expect(new DelimitedData(csv(','.repeat(4100))).query(all).limited).toBe(true)
  })
})
