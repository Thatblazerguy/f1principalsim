import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  // Workers are created with { type: 'module' } (game/strategy/strategyClient.js),
  // and the default iife format can't bundle a worker that imports other modules.
  worker: { format: 'es' },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './'),
    },
  },
});
