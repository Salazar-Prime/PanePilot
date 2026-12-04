import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LatexCompiler } from '../src/shared/types'
import { validateLatexCompiler } from '../src/shared/latexCompiler'
import { LatexProjectService, latexCompileArguments } from '../src/main/latex-project-service'
import { Store } from '../src/main/store'
import type { TerminalManager } from '../src/main/terminal-manager'

const subprocess = vi.hoisted(() => ({ calls: [] as Array<{ file: string; args: string[]; options: { cwd?: string } }> }))
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, execFile: (file: string, args: string[], options: { cwd?: string }, callback: (error: null, stdout: string, stderr: string) => void) => {
    subprocess.calls.push({ file, args, options })
    queueMicrotask(() => callback(null, '', ''))
  } }
})

const directories: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  subprocess.calls.length = 0
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
function directory() {
  const path = mkdtempSync(join(tmpdir(), 'panepilot-latex-compiler-'))
  directories.push(path)
  return path
}

describe('LaTeX compiler selection', () => {
  it('accepts only known engines, defaulting an omitted setting to Auto', () => {
    expect(validateLatexCompiler()).toBe('auto')
    for (const value of ['auto', 'pdflatex', 'lualatex', 'xelatex']) expect(validateLatexCompiler(value)).toBe(value)
    for (const value of ['', null, false, {}, 'LuaLaTeX', '-shell-escape', 'lualatex; touch /tmp/no']) {
      expect(() => validateLatexCompiler(value)).toThrow('Choose Auto')
    }
  })

  for (const remote of [false, true]) it(`uses the latest project override for every compile (${remote ? 'SSH' : 'local'})`, async () => {
    const root = directory()
    const store = new Store(root)
    store.syncConnections(['fixture-only'])
    const folder = remote ? "/srv/paper's folder" : root
    const project = store.createProject({ type: 'latex', name: 'Compiler fixture',
      connectionId: remote ? 'ssh:fixture-only' : 'local', folder, repositoryUrl: null,
      latex: { mainFile: 'main.tex', overleafUrl: null, contextFolder: 'context' } })
    const service = new LatexProjectService(store, {} as TerminalManager)
    vi.spyOn(service, 'getWorkspace').mockImplementation(async () => ({
      details: store.getLatexProject(project.id)!, sections: [], contextAvailable: false
    }))
    vi.spyOn(service, 'getPdf').mockResolvedValue({ path: 'main.pdf', size: 10, modifiedAt: '', dataBase64: '' })
    try {
      for (const compiler of ['auto', 'lualatex', 'xelatex', 'pdflatex'] as const) {
        store.updateLatexProject(project.id, { mainFile: 'main.tex', overleafUrl: null, contextFolder: 'context', compiler })
        await service.compile(project.id)
        const call = subprocess.calls.at(-1)!
        if (remote) {
          expect(call.file).toBe('ssh')
          expect(call.args).toContain('fixture-only')
          // Execute the generated two-layer shell quoting against a harmless
          // fake latexmk. This checks $pdf_mode survives both SSH/login shells.
          const bin = join(root, 'bin')
          mkdirSync(bin, { recursive: true })
          const logArguments = '#!/bin/sh\nexec /usr/bin/printf "%s\\n" "$@"\n'
          writeFileSync(join(bin, 'latexmk'), logArguments, { mode: 0o700 })
          // Replace only the fixture's cd target; keep production quoting intact.
          const command = call.args.at(-1)!.replace("cd '/srv/paper'\\''s folder'", `cd '${root}'`)
          const shell = join(bin, 'login-shell')
          writeFileSync(shell, '#!/bin/sh\nexec /bin/sh -c "$2"\n', { mode: 0o700 })
          const output = execFileSync('/bin/sh', ['-c', command], {
            encoding: 'utf8', env: { ...process.env, SHELL: shell, PATH: `${bin}:${process.env.PATH}` }
          }).trimEnd().split('\n')
          expect(output).toEqual(latexCompileArguments(`${folder}/main.tex`, compiler))
        } else {
          expect(call.file).toBe('latexmk')
          expect(call.options.cwd).toBe(root)
          expect(call.args).toEqual(latexCompileArguments(join(root, 'main.tex'), compiler))
        }
      }
    } finally { store.close() }
  })

  it('validates settings before saving or running project IO', async () => {
    const root = directory()
    const store = new Store(root)
    store.syncConnections([])
    writeFileSync(join(root, 'main.tex'), '\\documentclass{article}')
    const project = store.createProject({ type: 'latex', name: 'Settings fixture', connectionId: 'local',
      folder: root, repositoryUrl: null, latex: { mainFile: 'main.tex', overleafUrl: null, contextFolder: 'context' } })
    const service = new LatexProjectService(store, {} as TerminalManager)
    try {
      await expect(service.update({ projectId: project.id, mainFile: 'main.tex', contextFolder: 'context',
        compiler: 'invalid' as LatexCompiler })).rejects.toThrow('Choose Auto')
      expect(store.getLatexProject(project.id)?.compiler).toBe('auto')
      await service.update({ projectId: project.id, mainFile: 'main.tex', contextFolder: 'context', compiler: 'lualatex' })
      await service.update({ projectId: project.id, mainFile: 'main.tex', contextFolder: 'context' })
      expect(store.getProject(project.id)?.latex?.compiler).toBe('lualatex')
    } finally { store.close() }
  })
})

// Exercise real latexmk configuration precedence when a toolchain is installed.
// Print the effective mode after rc loading and option parsing, then exit before
// invoking TeX. No user documents or installed fonts are involved.
const latexmk = ['/Library/TeX/texbin/latexmk', '/usr/bin/latexmk', '/opt/homebrew/bin/latexmk'].find(existsSync)
describe.skipIf(!latexmk)('latexmk configuration integration', () => {
  for (const [mode, expected] of [[0, 'pdflatex'], [4, 'lualatex'], [5, 'xelatex']] as const) {
    it(`Auto preserves configured PDF mode ${mode}, with pdfLaTeX as the fallback`, () => {
      const root = directory()
      mkdirSync(join(root, 'nested'))
      const main = join(root, 'nested/main.tex')
      writeFileSync(main, '\\documentclass{article}\n\\begin{document}Fixture\\end{document}\n')
      writeFileSync(join(root, '.latexmkrc'), `$pdf_mode = ${mode};\n`)
      const reportMode = ['-e', 'print "PANEPILOT_PDF_MODE=$pdf_mode\\n"; exit 0;']
      const modes = { pdflatex: 1, lualatex: 4, xelatex: 5 }
      const output = execFileSync(latexmk!, [...latexCompileArguments(main), ...reportMode], { cwd: root, encoding: 'utf8' })
      expect(output).toContain(`PANEPILOT_PDF_MODE=${modes[expected]}`)
      for (const override of ['pdflatex', 'lualatex', 'xelatex'] as const) {
        const overridden = execFileSync(latexmk!, [...latexCompileArguments(main, override), ...reportMode], { cwd: root, encoding: 'utf8' })
        expect(overridden).toContain(`PANEPILOT_PDF_MODE=${modes[override]}`)
      }
    })
  }

  it.skipIf(!latexmk || !existsSync(join(dirname(latexmk), 'lualatex')))(
    'builds a LuaLaTeX-only manuscript through Auto without forcing pdfLaTeX', () => {
      const root = directory()
      const main = join(root, 'main.tex')
      writeFileSync(join(root, '.latexmkrc'), '$pdf_mode = 4;\n')
      writeFileSync(main, String.raw`\documentclass{article}
\usepackage{iftex}
\RequireLuaTeX
\begin{document}
LuaLaTeX compile fixture.
\end{document}
`)
      const output = execFileSync(latexmk!, latexCompileArguments(main), {
        cwd: root, encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, PATH: `${dirname(latexmk!)}:${process.env.PATH}` }
      })
      expect(output).toContain("rule 'lualatex'")
      expect(existsSync(join(root, 'main.pdf'))).toBe(true)
    }, 20_000
  )
})
