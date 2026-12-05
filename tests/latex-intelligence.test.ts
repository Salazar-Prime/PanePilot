import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseBibliography, sourceReferences } from '../src/shared/latexIntelligence'
import { latexMathAt } from '../src/renderer/src/lib/latexMath'
import { LatexReferenceIndex, readReferenceIndex } from '../src/main/latex-reference-index'
import type { Connection } from '../src/shared/types'

const directories: string[] = []
const originalPath = process.env.PATH
afterEach(async () => { process.env.PATH = originalPath; for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }) })

describe('project bibliography parsing', () => {
  it('indexes BibTeX/BibLaTeX, nested titles, strings, concatenation, quoted fields and dates', () => {
    const source = String.raw`@string{journal = "A Journal"}
@comment{Ignore @article{not-a-reference, title={No}}}
@preamble{"ignored"}
@article{smith:2026, title={A {Nested} Title}, author="Smith, A. and Doe, B.", year=2026, journal=journal}
@online(web/key, title="A quote and {braces}", date={2025-11-02})
@book{concat, title=journal # { continued}, author={Writer}}
@broken{no-close`
    const entries = parseBibliography(source, 'refs.bib')
    expect(entries.map((item) => item.key)).toEqual(['smith:2026', 'web/key', 'concat'])
    expect(entries[0]).toMatchObject({ title: 'A Nested Title', author: 'Smith, A. and Doe, B.', year: '2026', path: 'refs.bib' })
    expect(entries[1].year).toBe('2025-11-02')
    expect(entries[2].title).toBe('A Journal continued')
  })
  it('ignores commented/verbatim source keys without treating escaped percent as a comment', () => {
    const refs = sourceReferences(String.raw`% \label{hidden}
Text \% \label{visible}
\begin{verbatim}\label{literal}\end{verbatim}
\verb|\label{literal2}|
\bibitem[Author]{manual2026} Text`, 'chapter.tex')
    expect(refs.labels.map((item) => item.key)).toEqual(['visible'])
    expect(refs.citations.map((item) => item.key)).toEqual(['manual2026'])
  })
  it('bounds draft indexing and tolerates long escapes and unfinished verbatim without pathological rescans', () => {
    expect(sourceReferences('x'.repeat(1024 * 1024 + 1), 'large.tex').labels).toEqual([])
    expect(sourceReferences(String.raw`\begin{verbatim}`.repeat(10000) + String.raw`\label{hidden}`, 'unfinished.tex').labels).toEqual([])
    expect(parseBibliography('@article{long,title={' + '\\'.repeat(20000) + '}}', 'long.bib')[0].key).toBe('long')
  })
})

describe('read-only math extraction', () => {
  for (const [source, content, display] of [
    [String.raw`Text $x^2 + \alpha$ here`, String.raw`x^2 + \alpha`, false],
    [String.raw`$$\frac{a}{b}$$`, String.raw`\frac{a}{b}`, true],
    [String.raw`\(x+1\)`, 'x+1', false], [String.raw`\[x+1\]`, 'x+1', true],
    [String.raw`\begin{equation}E=mc^2\label{eq:e}\end{equation}`, 'E=mc^2', true]
  ] as const) it(`extracts ${source}`, () => {
    const at = source.indexOf(content)
    expect(latexMathAt(source, at)).toMatchObject({ source: content, display })
  })
  it('supports multiline align, ignores comments/verbatim/escaped dollars, and bounds previews', () => {
    const source = String.raw`\begin{align}
a &= b \\
c &= d
\end{align}`
    expect(latexMathAt(source, source.indexOf('c &'))?.source).toContain('\u005cbegin{aligned}')
    for (const text of [String.raw`% $x$`, String.raw`\verb|$x$|`, String.raw`\begin{verbatim}$x$\end{verbatim}`, String.raw`\$x\$`, '$unclosed']) {
      expect(latexMathAt(text, text.indexOf('x'))).toBeNull()
    }
    expect(latexMathAt('$' + 'x'.repeat(8001) + '$', 10)).toBeNull()
  })
})

for (const remote of [false, true]) describe(`project reference scan (${remote ? 'SSH fixture' : 'local'})`, () => {
  async function fixture() {
    const directory = await mkdtemp(join(tmpdir(), 'panepilot-refs-')); directories.push(directory)
    const root = join(directory, 'project'); await mkdir(root)
    const connection: Connection = { id: 'local', name: 'Fixture', kind: 'local', sshAlias: null }
    if (remote) {
      const bin = join(directory, 'bin'); await mkdir(bin)
      await writeFile(join(bin, 'ssh'), '#!/bin/sh\nfor panepilot_arg in "$@"; do panepilot_command="$panepilot_arg"; done\nexec /bin/sh -c "$panepilot_command"\n')
      await chmod(join(bin, 'ssh'), 0o700); process.env.PATH = `${bin}:${originalPath}`
      connection.kind = 'ssh'; connection.sshAlias = 'fixture-only'
    }
    return { directory, root, connection }
  }
  it('indexes multiple source/bibliography folders without reading hidden paths or escaping symlinks', async () => {
    const { directory, root, connection } = await fixture()
    await mkdir(join(root, 'refs')); await mkdir(join(root, '.private'))
    await writeFile(join(root, 'main.tex'), String.raw`\label{sec:intro}\bibitem{manual} A reference`)
    await writeFile(join(root, 'refs/library.bib'), '@article{remote2026,title={Project-wide result},year={2026}}')
    await writeFile(join(root, '.private/secret.bib'), '@article{hidden,title={Secret}}')
    await writeFile(join(directory, 'external.bib'), '@article{external,title={Outside}}')
    await symlink(join(directory, 'external.bib'), join(root, 'escape.bib'))
    const before = await readFile(join(root, 'main.tex'), 'utf8')
    const index = await readReferenceIndex(root, connection)
    expect(index.citations.map((item) => item.key).sort()).toEqual(['manual', 'remote2026'])
    expect(index.labels).toEqual([{ key: 'sec:intro', path: 'main.tex' }])
    expect(index.files).toBe(2); expect(index.truncated).toBe(false)
    expect(await readFile(join(root, 'main.tex'), 'utf8')).toBe(before)
    expect((await readdir(root)).sort()).toEqual(['.private', 'escape.bib', 'main.tex', 'refs'])
    const cache = new LatexReferenceIndex()
    expect(cache.read(root, connection)).toBe(cache.read(root, connection))
    await cache.read(root, connection)
  })
  it('reports scan limits and skips oversized files rather than freezing or returning unbounded data', async () => {
    const { root, connection } = await fixture()
    await writeFile(join(root, 'oversized.bib'), 'x'.repeat(1024 * 1024 + 1))
    await writeFile(join(root, 'valid.bib'), '@article{kept,title={Still available}}')
    const index = await readReferenceIndex(root, connection)
    expect(index.citations.map((item) => item.key)).toEqual(['kept'])
    expect(index.truncated).toBe(true); expect(index.warnings).not.toHaveLength(0)
  })
})
