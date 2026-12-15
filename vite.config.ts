import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    // mupdf's ES bundle contains a top-level `await import("node:fs")` inside a
    // Node-only branch. esbuild's dependency pre-bundler chokes on it, so it is
    // served unbundled in dev. Browsers take the other branch and never touch
    // node:fs.
    exclude: ['mupdf'],
  },
  worker: {
    format: 'es',
  },
  build: {
    // mupdf-wasm ships a top-level await in its ES bundle, which changed the
    // minimum viable target to ES2022.
    target: 'es2022',
    chunkSizeWarningLimit: 3000,
  },
})
