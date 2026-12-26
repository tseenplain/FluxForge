import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const proxy = { '/api/v1/import': { target: 'http://127.0.0.1:5197' } }
export default defineConfig({
  plugins: [react()],
  server: {
    proxy,
    watch: { ignored: ['**/.test-results/**', '**/.go-cache/**', '**/dist/**', '**/tests/**'] },
  },
  preview: { proxy },
  build: { rollupOptions: { output: { manualChunks: { yaml: ['yaml'] } } } },
})
