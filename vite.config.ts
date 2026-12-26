import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Match production (vercel.json) COOP/COEP in dev (M14), so anything the
  // cross-origin isolation policy breaks (e.g. a CDN asset without CORP)
  // breaks here first, not only after deploy.
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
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
