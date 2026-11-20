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
  // `clipper2-wasm`'s Emscripten factory locates its own `.wasm` binary via
  // a path relative to its own `.js` file's `import.meta.url` — correct in
  // Node and in a production build, but Vite's DEV-server dependency
  // pre-bundling (esbuild) relocates the `.js` into `node_modules/.vite/deps/`
  // without its sibling `.wasm`, so that self-relative lookup 404s and falls
  // through to Vite's SPA index.html fallback (confirmed directly: the
  // factory's `WebAssembly.instantiate` failed on HTML bytes, not wasm
  // bytes). Excluding it from pre-bundling serves it straight from its real
  // `node_modules/clipper2-wasm/dist/es/` location instead, where the `.js`
  // and `.wasm` sit side by side exactly as the factory expects.
  optimizeDeps: {
    exclude: ['clipper2-wasm'],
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
