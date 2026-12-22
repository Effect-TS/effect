import { defineConfig } from "vite"

// The build Bombadil runs against. It has its own `index.html`, whose script
// is the test entry, so the app's own build never includes the Inspector.
// `DevToolsVite.plugin` is left out: it would mount the overlay in the page,
// and Bombadil would click on it.
export default defineConfig({
  root: import.meta.dirname,
  // The app's routes are nested, so asset URLs have to be absolute.
  base: "/",
  build: { outDir: "dist", emptyOutDir: true }
})
