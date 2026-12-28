// The Vite config of the fixture project, which Vite loads from its root:
// a `define` and a plugin that serves a virtual module
import type { Plugin, UserConfig } from "vite"

const virtualAnswer: Plugin = {
  name: "virtual-answer",
  resolveId: (id) => (id === "virtual:answer" ? "\0virtual:answer" : undefined),
  load: (id) => (id === "\0virtual:answer" ? "export const answer = 42" : undefined)
}

export default {
  define: { __FROM_CONFIG__: JSON.stringify("from the config") },
  plugins: [
    virtualAnswer,
    {
      name: "broken-module",
      load: (id) => id.endsWith("/syntax-error.ts") ? "export const broken = (" : undefined
    }
  ]
} satisfies UserConfig
