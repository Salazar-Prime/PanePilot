import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin(), {
      name: 'sandboxed-remote-browser-preload',
      buildStart() { this.addWatchFile(resolve('src/preload/remote-browser.ts')) },
      async generateBundle() {
        const { build } = await import('esbuild')
        const result = await build({ entryPoints: [resolve('src/preload/remote-browser.ts')],
          bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false })
        this.emitFile({ type: 'asset', fileName: 'remote-browser.cjs', source: result.outputFiles[0].text })
      }
    }],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react()]
  }
})
