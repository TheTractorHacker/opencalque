import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { csp } from '../web/csp'
import { devModel } from '../web/devModel'
import { devNote } from '../web/devNote'
import { isolation } from '../web/isolation'

// The window shows the web app unchanged; this package only adds the native shell around it.
const web = resolve(__dirname, '../web')

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    root: web,
    plugins: [react(), csp(), devModel(), devNote()],
    // A worktree's own port for the renderer (`OPENCALQUE_DEV_PORT`), electron-vite taking no
    // `--port`: 5173 is the main folder's (docs/RECIPES.md, "The Assistant with the Claude CLI").
    server: { headers: isolation, ...(process.env.OPENCALQUE_DEV_PORT ? { port: Number(process.env.OPENCALQUE_DEV_PORT), strictPort: true } : {}) },
    build: {
      outDir: resolve(__dirname, 'out/renderer'),
      rollupOptions: { input: resolve(web, 'index.html') },
    },
  },
})
