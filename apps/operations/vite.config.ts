import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/operations/',
  plugins: [react()],
  server: { port: 5174, strictPort: true, proxy: { '/api': 'http://127.0.0.1:4000' } },
  // Fonts and icons stay as files, so the content security policy needs no exceptions.
  build: { assetsInlineLimit: 0 },
});
