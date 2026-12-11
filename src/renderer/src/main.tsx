import React from 'react'
import ReactDOM from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import './drive-command.css'
import './latex-pdf.css'
import './git-pane.css'
import './markdown-preview.css'
const Workspace = React.lazy(() => window.remoteBrowser
  ? import('./components/RemoteFileBrowser').then(module => ({ default: module.RemoteFileBrowser }))
  : import('./components/App').then(module => ({ default: module.App })))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={null}><Workspace /></React.Suspense>
  </React.StrictMode>
)
