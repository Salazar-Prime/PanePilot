// Monaco and highlight.js sometimes use different names for the same syntax.
// Keep the choice independent of both bundles so the SSH browser stays light.
export interface FileLanguage {
  label: string
  grammar: string
  monaco: string
}

const extensions = new Map<string, FileLanguage>()
function register(suffixes: string, label: string, grammar: string, monaco = grammar): void {
  const language = { label, grammar, monaco }
  for (const suffix of suffixes.split(' ')) extensions.set(suffix, language)
}

register('js jsx mjs cjs', 'JavaScript', 'javascript')
register('ts tsx mts cts', 'TypeScript', 'typescript')
register('json jsonc jsonl ndjson ipynb', 'JSON', 'json')
register('html htm xhtml', 'HTML', 'xml', 'html')
register('vue', 'Vue', 'xml', 'html')
register('svelte', 'Svelte', 'xml', 'html')
register('xml xsd xsl xslt plist', 'XML', 'xml')
register('css', 'CSS', 'css')
register('scss', 'SCSS', 'scss')
register('less', 'Less', 'less')
register('md markdown mdown mkd mkdn', 'Markdown', 'markdown')
register('tex latex sty cls', 'LaTeX', 'latex')
register('py pyw pyi', 'Python', 'python')
register('rb rake gemspec', 'Ruby', 'ruby')
register('rs', 'Rust', 'rust')
register('go', 'Go', 'go')
register('c h', 'C', 'c')
register('cpp cc cxx hpp hh hxx', 'C++', 'cpp')
register('cs csx', 'C#', 'csharp')
register('m mm', 'Objective-C', 'objectivec', 'objective-c')
register('swift', 'Swift', 'swift')
register('java', 'Java', 'java')
register('kt kts', 'Kotlin', 'kotlin')
register('dart', 'Dart', 'dart')
register('php', 'PHP', 'php')
register('pl pm', 'Perl', 'perl')
register('lua', 'Lua', 'lua')
register('r rmd', 'R', 'r')
register('sql', 'SQL', 'sql')
register('graphql gql', 'GraphQL', 'graphql')
register('sh bash zsh ksh bashrc zshrc bash_profile zprofile profile', 'Shell', 'bash', 'shell')
register('ps1 psm1 psd1', 'PowerShell', 'powershell')
register('yaml yml', 'YAML', 'yaml')
register('toml', 'TOML', 'ini')
register('ini gitconfig properties editorconfig', 'INI', 'ini')
register('env', 'Environment', 'ini')
register('dockerfile', 'Dockerfile', 'dockerfile')
register('mk mak', 'Makefile', 'makefile', 'plaintext')
register('cmake', 'CMake', 'cmake', 'plaintext')
register('diff patch', 'Diff', 'diff', 'plaintext')

const names = new Map([
  ['makefile', 'mk'], ['gnumakefile', 'mk'], ['cmakelists.txt', 'cmake'],
  ['gemfile', 'rb'], ['rakefile', 'rb'], ['.latexmkrc', 'pl']
])

export function fileLanguage(path: string, content = ''): FileLanguage | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (/^(dockerfile|containerfile)(\.|$)/.test(name)) return extensions.get('dockerfile')
  if (name.startsWith('.env.')) return extensions.get('env')
  const dot = name.lastIndexOf('.')
  const suffix = names.get(name) ?? (dot >= 0 ? name.slice(dot + 1) : '')
  const language = extensions.get(suffix)
  if (language || !content.startsWith('#!')) return language

  // Executable scripts often have no extension. Only inspect the interpreter.
  const interpreter = content.slice(0, 256).match(/^#![ \t]*(?:[^\s]*\/)?(?:env[ \t]+(?:-S[ \t]+)?)?([\w-]+)(?:\.\d+)*(?=\s|$)/)?.[1]
  switch (interpreter) {
    case 'python': case 'python2': case 'python3': return extensions.get('py')
    case 'node': case 'nodejs': return extensions.get('js')
    case 'sh': case 'bash': case 'zsh': case 'ksh': return extensions.get('sh')
    case 'ruby': return extensions.get('rb')
    case 'perl': return extensions.get('pl')
    default: return undefined
  }
}
