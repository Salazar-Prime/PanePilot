import hljs from 'highlight.js/lib/common'
import cmake from 'highlight.js/lib/languages/cmake'
import dart from 'highlight.js/lib/languages/dart'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import latex from 'highlight.js/lib/languages/latex'
import powershell from 'highlight.js/lib/languages/powershell'

for (const [name, grammar] of Object.entries({ cmake, dart, dockerfile, latex, powershell })) {
  hljs.registerLanguage(name, grammar)
}

// A small but token-dense file can expand to hundreds of thousands of elements.
// Retain the original text in that case, without building a huge DOM on the UI thread.
const MAX_TOKENS = 20_000
self.onmessage = ({ data }: MessageEvent<{ content: string; grammar: string }>) => {
  const html = hljs.highlight(data.content, { language: data.grammar }).value
  let count = 0
  for (const _ of html.matchAll(/<span /g)) {
    if (++count > MAX_TOKENS) {
      self.postMessage(null)
      return
    }
  }
  self.postMessage(html)
}
