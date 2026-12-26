import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    lib: {
      entry: resolve(import.meta.dirname, 'src/wing/entry.tsx'),
      name: 'WingOriginalVisuals',
      formats: ['iife'],
      fileName: () => 'wing-original-visuals.js',
    },
  },
})
