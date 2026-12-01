import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://127.0.0.1:8790' } },
  // Browser OCR (src/client/ocr): use onnxruntime-web's extern-wasm CPU build
  // so the runtime loads /ocr/ort/* static assets instead of bundling the
  // 23 MB WebGPU (jsep) wasm. Node/vitest keep the package's node build.
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm'] },
})
