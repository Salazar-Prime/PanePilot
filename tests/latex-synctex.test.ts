import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { captureSyncIdentity, locateSourceInPdf, parseSyncTexOutput, validateSourceLocation } from '../src/main/latex-synctex'
import type { Connection, PdfDocument } from '../src/shared/types'

describe('SyncTeX protocol', () => {
  it('validates positions and rejects traversal, controls and invalid offsets', () => {
    for (const value of [{path:'../outside.tex',line:1,column:1},{path:'main.tex',line:0,column:1},
      {path:'main.tex',line:1,column:NaN},{path:'x\n.tex',line:1,column:1},{path:'main.pdf',line:1,column:1}]) {
      expect(() => validateSourceLocation(value)).toThrow()
    }
  })
  it('parses the first valid page rectangle and ignores malformed records', () => {
    expect(parseSyncTexOutput('SyncTeX result begin\nPage:2\nx:30\ny:95\nh:25\nv:100\nW:200\nH:12\n')).toEqual({page:2,x:25,y:88,width:200,height:12})
    expect(() => parseSyncTexOutput('Page:NaN\nx:Infinity\ny:0')).toThrow('No typeset')
  })
})

const texbin = '/Library/TeX/texbin'
const available = existsSync(join(texbin, 'pdflatex')) && existsSync(join(texbin, 'synctex'))
describe.skipIf(!available)('real source-to-PDF navigation', () => {
  let directory: string, root: string, originalPath: string | undefined
  const local: Connection = {id:'local',name:'Fixture',kind:'local',sshAlias:null}
  const remote: Connection = {...local,id:'ssh:fixture-only',kind:'ssh',sshAlias:'fixture-only'}
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'panepilot-real-synctex-'))
    root = join(directory, "paper with spaces"); await mkdir(root)
    await writeFile(join(root, 'main.tex'), String.raw`\documentclass{article}
\begin{document}
First page.
\newpage
\input{body}
\end{document}
`)
    await writeFile(join(root, 'body.tex'), 'A paragraph in an included source file.\n\nThe equation is $E=mc^2$.\n')
    execFileSync(join(texbin, 'pdflatex'), ['-interaction=nonstopmode', '-halt-on-error', '-synctex=1', 'main.tex'], {cwd:root,stdio:'pipe',timeout:15_000})
    const bin = join(directory, 'bin'); await mkdir(bin)
    await writeFile(join(bin, 'ssh'), '#!/bin/sh\nfor panepilot_arg in "$@"; do panepilot_command="$panepilot_arg"; done\nexec /bin/sh -c "$panepilot_command"\n')
    await chmod(join(bin, 'ssh'), 0o700)
    originalPath = process.env.PATH; process.env.PATH = `${bin}:${texbin}:${originalPath}`
  })
  afterAll(async () => { process.env.PATH = originalPath; await rm(directory,{recursive:true,force:true}) })
  async function document(connection: Connection): Promise<PdfDocument> {
    const bytes = await readFile(join(root, 'main.pdf'))
    const pdf: PdfDocument = {path:'main.pdf',size:bytes.length,modifiedAt:new Date().toISOString(),dataBase64:bytes.toString('base64')}
    pdf.syncIdentity = await captureSyncIdentity(root, connection, 'main.tex', 'fixture', pdf)
    return pdf
  }
  for (const [name, connection] of [['local',local],['SSH fixture',remote]] as const) {
    it(`locates included-file text on page two without modifying project files (${name})`, async () => {
      const pdf = await document(connection)
      expect(pdf.syncIdentity).toBeDefined()
      const before = await readdir(root)
      const result = await locateSourceInPdf(root,connection,'main.tex','fixture',pdf,{path:'body.tex',line:1,column:10})
      expect(result.page).toBe(2); expect(result.x).toBeGreaterThan(0); expect(result.y).toBeGreaterThan(0)
      expect(await readdir(root)).toEqual(before)
      expect((await document(connection)).dataBase64).toBe(pdf.dataBase64)
    })
    it(`rejects mismatched sidecars/PDFs and changed source rather than guessing (${name})`, async () => {
      const pdf = await document(connection)
      await expect(locateSourceInPdf(root,connection,'main.tex','fixture',{
        ...pdf,syncIdentity:{...pdf.syncIdentity!,sidecarHash:'wrong'}
      },{path:'body.tex',line:1,column:1})).rejects.toThrow('out of date')
      await expect(locateSourceInPdf(root,connection,'main.tex','other-project',pdf,{path:'body.tex',line:1,column:1})).rejects.toThrow('unavailable')
      const before = await stat(join(root, 'body.tex'))
      await utimes(join(root,'body.tex'),new Date(),new Date(Date.now()+10000))
      try { await expect(locateSourceInPdf(root,connection,'main.tex','fixture',pdf,{path:'body.tex',line:1,column:1})).rejects.toThrow('out of date') }
      finally { await utimes(join(root,'body.tex'),before.atime,before.mtime) }
    })
  }
  it('does not execute a SYNCTEX_VIEWER environment command', async () => {
    const previous=process.env.SYNCTEX_VIEWER
    const marker=join(directory,'must-not-exist')
    process.env.SYNCTEX_VIEWER=`/usr/bin/touch ${marker}`
    try {
      const pdf=await document(local)
      expect((await locateSourceInPdf(root,local,'main.tex','fixture',pdf,{path:'body.tex',line:1,column:1})).page).toBe(2)
      expect(existsSync(marker)).toBe(false)
    } finally { if(previous===undefined)delete process.env.SYNCTEX_VIEWER;else process.env.SYNCTEX_VIEWER=previous }
  })
  it('also locates LuaLaTeX output and a main file inside a subfolder', async () => {
    if (!existsSync(join(texbin, 'lualatex'))) return
    const nested=join(root,'nested'); await mkdir(nested)
    await writeFile(join(nested,'main.tex'), String.raw`\documentclass{article}
\begin{document}
First page.
\newpage
\input{../body}
\end{document}
`)
    execFileSync(join(texbin,'lualatex'), ['-interaction=nonstopmode','-halt-on-error','-synctex=1','main.tex'], {cwd:nested,stdio:'pipe',timeout:15_000})
    const bytes=await readFile(join(nested,'main.pdf'))
    const pdf: PdfDocument={path:'nested/main.pdf',size:bytes.length,modifiedAt:'',dataBase64:bytes.toString('base64')}
    for (const connection of [local,remote]) {
      pdf.syncIdentity=await captureSyncIdentity(root,connection,'nested/main.tex','fixture',pdf)
      expect(pdf.syncIdentity).toBeDefined()
      expect((await locateSourceInPdf(root,connection,'nested/main.tex','fixture',pdf,{path:'body.tex',line:1,column:5})).page).toBe(2)
    }
  })
})
