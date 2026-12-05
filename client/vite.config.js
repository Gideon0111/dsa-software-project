import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Vite dev server proxies /api requests to the Node.js backend on port 3000.
// This lets the React frontend call the same REST API the backend serves,
// without CORS issues during development.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});