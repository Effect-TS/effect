import { DevToolsVite } from "@effect/ui-devtools/node"
import tailwindcss from "@tailwindcss/vite"
import { plugin as htmlServer } from "effect/ui/html/HtmlServerVite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [
    tailwindcss(),
    htmlServer({ entry: "/src/entry.server.ts" }),
    DevToolsVite.plugin()
  ]
})
