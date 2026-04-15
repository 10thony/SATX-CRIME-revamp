import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
  },
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, './src') },
      {
        find: /^leaflet$/,
        replacement: path.resolve(__dirname, './node_modules/leaflet/dist/leaflet-src.esm.js'),
      },
    ],
  },
  optimizeDeps: {
    include: ['leaflet', 'react-leaflet'],
  },
})
