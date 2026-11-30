// A Vite project whose test files need Vite: a plugin serves `virtual:greeting`
export default {
  plugins: [{
    name: "greeting",
    resolveId: (id: string) => id === "virtual:greeting" ? "\0virtual:greeting" : undefined,
    load: (id: string) => id === "\0virtual:greeting" ? `export const greeting = "hello from vite"` : undefined
  }]
}
