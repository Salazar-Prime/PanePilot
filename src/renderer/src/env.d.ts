/// <reference types="vite/client" />

import type { ProjectConsoleApi } from '../../shared/types'

declare global {
  interface Window {
    remoteBrowser?: import('../../shared/remoteBrowser').RemoteBrowserApi
    projectConsole: ProjectConsoleApi // Includes project reference indexes and snapshot-bound local/SSH SyncTeX queries.
  }
}

export {}
