import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { initScriptPlugin } from './vite/init-script.ts';
import { pwaPlugin } from './vite/pwa-plugin.ts';

/** Version of the site: set by the build (BUILD_ID) or the date and time of the build */
const BUILD_ID_MAX = 40;
const STAMP_LENGTH = 12;
const BUILD_ID = process.env['BUILD_ID']?.replace(/[^\w.-]/g, '').slice(0, BUILD_ID_MAX) || new Date().toISOString().replace(/[-:T]/g, '').slice(0, STAMP_LENGTH);
/** Port of the API in development (npm run dev:api) */
const DEV_API = process.env['DEV_API_URL'] ?? 'http://127.0.0.1:3001';
/** In development the proxy plays the gateway: it sends the key the API expects (GATEWAY_SECRET or the key file) */
const DEV_GATEWAY_KEY = process.env['DEV_GATEWAY_KEY']?.trim() || '';
const devProxy = { '/api': { target: DEV_API, changeOrigin: false, headers: DEV_GATEWAY_KEY ? { 'x-gateway-key': DEV_GATEWAY_KEY } : {} } };
const DEV_PORT = 5173;
/** Chunks larger than this (kB) are reported (the viewers are big on purpose: they load on demand) */
const CHUNK_WARNING_KB = 1200;

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  plugins: [react(), tailwindcss(), initScriptPlugin(), pwaPlugin(BUILD_ID)],
  resolve: {
    alias: {
      '@fonts': fileURLToPath(new URL('../node_modules/@fontsource-variable/roboto-flex/files', import.meta.url)),
    },
  },
  server: {
    host: true,
    port: DEV_PORT,
    proxy: devProxy,
  },
  preview: { host: true, port: DEV_PORT, proxy: devProxy },
  build: {
    target: 'es2022',
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: CHUNK_WARNING_KB,
  },
  worker: { format: 'es' },
});
