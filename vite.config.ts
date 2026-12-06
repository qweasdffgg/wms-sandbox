import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        manualChunks(id: string): string | undefined {
          const normalized = id.replace(/\\/g, '/')
          if (normalized.includes('/node_modules/three/')) {
            return 'three'
          }
          if (normalized.includes('/node_modules/maplibre-gl/')) {
            return 'maplibre'
          }
          if (
            normalized.includes('/node_modules/echarts/') ||
            normalized.includes('/node_modules/zrender/')
          ) {
            return 'echarts'
          }
          return undefined
        },
      },
    },
  },
})
