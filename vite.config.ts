import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@rapidtool/cad-ui': fileURLToPath(new URL('./packages/cad-ui/src', import.meta.url)),
      '@rapidtool/cad-core': fileURLToPath(new URL('./packages/cad-core/src', import.meta.url)),
      '@rapidtool/nest-core': fileURLToPath(new URL('./packages/nest-core/src', import.meta.url)),
      '@rapidtool/storage': fileURLToPath(new URL('./packages/storage/src', import.meta.url)),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-utils': ['zustand', 'immer', 'clsx', 'tailwind-merge'],
          'vendor-jszip': ['jszip'],
          'vendor-icons': ['lucide-react'],
        },
      },
    },
  },
});
