import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The map library is large. It is its own file and only loads when a map is opened.
export default defineConfig({ plugins: [react(), tailwindcss()], build: { chunkSizeWarningLimit: 1100 } });
