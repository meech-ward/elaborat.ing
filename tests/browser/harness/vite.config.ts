import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import react, { reactCompilerPreset } from "@vitejs/plugin-react"
import babel from "@rolldown/plugin-babel"
import tailwindcss from "@tailwindcss/vite"
import { excalidrawSubsetWorker } from "../../../vite-plugins/excalidraw-subset-worker.ts"
import { nativeFontAssets } from "../../../vite-plugins/native-font-assets.ts"
import { previewFrame } from "../../../vite-plugins/preview-frame.ts"

// The same plugins and React setup as the app's vite.config.ts, for
// test-only pages: a drawing (index.html), a rendered note (rendered.html) and
// the source editor on live text (source.html).
export default defineConfig({
  root: import.meta.dirname,
  plugins: [
    nativeFontAssets(),
    excalidrawSubsetWorker(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    // The frame's page for a sandbox domain, served by tests/browser/sandbox-server.ts.
    previewFrame({ sandboxDir: path.join(import.meta.dirname, "dist-sandbox") }),
  ],
  resolve: { alias: {
    // Use the package's DOM-independent named entity table in the editor and its worker.
    "decode-named-character-reference": fileURLToPath(import.meta.resolve("decode-named-character-reference")),
    "@": path.resolve(import.meta.dirname, "../../../src") } },
  // ES module workers, as in the app's config.
  worker: { format: "es" },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    license: { fileName: "third-party-notices.txt" },
    rolldownOptions: {
      input: {
        index: path.join(import.meta.dirname, "index.html"),
        rendered: path.join(import.meta.dirname, "rendered.html"),
        source: path.join(import.meta.dirname, "source.html"),
      },
    },
  },
})
