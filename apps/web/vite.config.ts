import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development the API runs on :8787 (go run ./cmd/server or wrangler dev); /api is proxied so
// the browser sees one origin, exactly as in production (spec 9.5).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://localhost:8787", changeOrigin: false } },
  },
  build: { outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 900 },
});
