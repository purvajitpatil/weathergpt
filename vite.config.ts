import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The website is built into its own folder, so the server's files in dist/ are never published.
// The map library is large. It is its own file and only loads when a map is opened.
export default defineConfig({ plugins: [react(), tailwindcss()], build: { outDir: "dist/web", chunkSizeWarningLimit: 1100 } });
