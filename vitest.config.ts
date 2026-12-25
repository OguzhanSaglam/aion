import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'server', include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 30_000, hookTimeout: 180_000 } },
      { plugins: [react()], test: { name: 'web', include: ['apps/web/src/**/*.test.tsx'], environment: 'jsdom', setupFiles: ['apps/web/src/test-setup.ts'] } },
    ],
  },
});
