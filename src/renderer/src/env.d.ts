/// <reference types="vite/client" />

import type { ProjectConsoleApi } from '../../shared/types'

declare global {
  interface Window {
    projectConsole: ProjectConsoleApi // Includes owner-scoped local/SSH PDF previews, guarded LaTeX IO, and updates.
  }
}

export {}
