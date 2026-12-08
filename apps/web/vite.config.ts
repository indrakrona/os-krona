import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `vite build` makes the demo (data in the browser, one file, publishable as an artifact).
// `vite build --mode server` makes the app that talks to the K-OS API (served by apps/api).
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'server' ? [] : [viteSingleFile()])],
  define: mode === 'server' ? { 'import.meta.env.VITE_SERVER': JSON.stringify('1') } : {},
  build: {
    target: 'es2020',
    outDir: mode === 'server' ? 'dist-server' : 'dist',
    cssCodeSplit: false,
    assetsInlineLimit: mode === 'server' ? 4096 : 100000000,
  },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/socket.io': { target: 'http://localhost:3000', ws: true },
    },
  },
}));
