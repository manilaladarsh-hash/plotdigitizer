import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    entries: ['index.html'],
    exclude: ['pdfjs-dist'],
  },
  server: {
    port: 5173,
    strictPort: false,
    watch: {
      ignored: ['**/re-evidence/**'],
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
