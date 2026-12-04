import type { LatexCompiler } from './types'

export const LATEX_COMPILERS: ReadonlyArray<{ value: LatexCompiler; label: string }> = [
  { value: 'auto', label: 'Auto — use latexmk configuration' },
  { value: 'pdflatex', label: 'pdfLaTeX' },
  { value: 'lualatex', label: 'LuaLaTeX' },
  { value: 'xelatex', label: 'XeLaTeX' }
]

export function validateLatexCompiler(value: unknown = 'auto'): LatexCompiler {
  const compiler = LATEX_COMPILERS.find((option) => option.value === value)
  if (!compiler) throw new Error('Choose Auto, pdfLaTeX, LuaLaTeX, or XeLaTeX as the LaTeX compiler.')
  return compiler.value
}
