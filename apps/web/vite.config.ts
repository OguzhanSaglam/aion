import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env.TOAGIS_API_URL ?? 'http://localhost:8080';
export default defineConfig({
  plugins: [react()],
  build: { target: 'es2023', assetsInlineLimit: 0, sourcemap: false, chunkSizeWarningLimit: 700 },
  server: { proxy: { '/api': api, '/auth': api } },
});
