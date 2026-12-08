import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Built into ../static by the Docker image; FastAPI serves it at /static and / .
export default defineConfig({
  plugins: [react()],
  base: "/static/",
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: { proxy: { "/api": "http://127.0.0.1:8001", "/healthz": "http://127.0.0.1:8001" } },
});
