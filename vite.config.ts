import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The website is built into its own folder, so the server's files in dist/ are never published.
// Fonts stay files of their own: the page's security rules refuse fonts that are written into the style sheet.
// "v2" gave every file a new address, because some browsers remembered files of the first redesign release as missing.
// The map library is large. It is its own file and only loads when a map is opened.
export default defineConfig({ plugins: [react(), tailwindcss()], build: { outDir: "dist/web", assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined), chunkSizeWarningLimit: 1100,
  rollupOptions: { output: { entryFileNames: "assets/v2-[name]-[hash].js", chunkFileNames: "assets/v2-[name]-[hash].js", assetFileNames: "assets/v2-[name]-[hash][extname]" } } } });
