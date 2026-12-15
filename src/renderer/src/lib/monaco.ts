import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import cssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import htmlWorker from 'monaco-editor/language/html/html.worker.js?worker'
import jsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import tsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'
import { latexMonarchLanguage } from './latexLanguage'

loader.config({ monaco })
// Files can open TeX sources even when no Manuscript is mounted.
if (!monaco.languages.getLanguages().some((language) => language.id === 'latex')) {
  monaco.languages.register({ id: 'latex', extensions: ['.tex'] })
  monaco.languages.setMonarchTokensProvider('latex', latexMonarchLanguage)
}

self.MonacoEnvironment = {
  getWorker(_workerId, label) {
    if (label === 'json') return new jsonWorker()
    if (['css', 'scss', 'less'].includes(label)) return new cssWorker()
    if (['html', 'handlebars', 'razor'].includes(label)) return new htmlWorker()
    if (['typescript', 'javascript'].includes(label)) return new tsWorker()
    return new editorWorker()
  }
}

export { ManagedEditor as Editor, discardEditorDraft, forgetEditorModel, recordEditorSave } from './ManagedEditor'
export { monaco }
