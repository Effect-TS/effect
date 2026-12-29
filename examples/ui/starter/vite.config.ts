import { DevToolsVite } from "@effect/ui-devtools/node"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [
    // Open /__workbench/ to see every case in App.cases.ts.
    DevToolsVite.plugin({
      workbench: { cases: "/src/**/*.cases.ts", setup: "/src/styles.css" }
    })
  ]
})
