import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import process from "node:process";
import tailwindcss from '@tailwindcss/vite'


const host = process.env.TAURI_DEV_HOST;

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(),
   ],

  // share the repo-root .env with the Rust shells: GOOGLE_* vars feed the
  // server/desktop via dotenvy, VITE_* vars feed the frontend from the
  // same file
  envDir: fileURLToPath(new URL("../../", import.meta.url)),

  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },

  clearScreen: false,
  cacheDir: mode === 'test' ? 'node_modules/.vite-browser-tests' : undefined,
  // Browser fixtures import optional AI Elements directly. Discover their
  // dependencies up front instead of re-optimizing/reloading mid-test.
  optimizeDeps: mode === 'test' ? { entries: ['index.html', 'tests/browser/*fixture*.tsx'] } : undefined,

  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: mode === 'test' ? false : host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
