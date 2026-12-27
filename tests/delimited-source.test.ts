import { describe, expect, it } from 'vitest'
import { delimitedFieldSpans } from '../src/renderer/src/lib/delimitedSource'

describe('delimitedFieldSpans', () => {
  it('splits fields but respects quoted delimiters and doubled quotes', () => {
    const text = 'a,"b,c","say ""hi""",d'
    expect(delimitedFieldSpans(text, 0, text.length, ',')).toEqual([
      { start: 0, end: 1 }, { start: 2, end: 7 }, { start: 8, end: 20 }, { start: 21, end: 22 }
    ])
  })

  it('keeps empty fields and handles a BOM-inclusive first offset', () => {
    const text = '\uFEFF,a,,z'
    expect(delimitedFieldSpans(text, 0, text.length, ',')).toEqual([
      { start: 0, end: 1 }, { start: 2, end: 3 }, { start: 4, end: 4 }, { start: 5, end: 6 }
    ])
  })

  it('supports quoted newlines and CRLF record spans', () => {
    const text = '"one\r\ntwo",x\r\ny,z'
    expect(delimitedFieldSpans(text, 0, 12, ',')).toEqual([
      { start: 0, end: 10 }, { start: 11, end: 12 }
    ])
    expect(delimitedFieldSpans(text, 14, text.length, ',')).toEqual([
      { start: 14, end: 15 }, { start: 16, end: 17 }
    ])
  })
})
