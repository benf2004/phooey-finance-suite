import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  resolve: {
    dedupe: ['react', 'react-dom', 'lucide-react'],
    alias: { '@shared': resolve(existsSync('packages/shared/Select.tsx') ? 'packages/shared' : '../../packages/shared') },
  },
  plugins: [react()],
  server: { proxy: { '/api': 'http://127.0.0.1:8787', '/auth': 'http://127.0.0.1:8787', '/s': 'http://127.0.0.1:8787' } },
  build: { outDir: 'dist', sourcemap: true },
});
