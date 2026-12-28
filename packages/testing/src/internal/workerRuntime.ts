// Shared by the host and bootstrap. Importing this file must not load the evaluator.
export const viteFormat = "vite/module-runner"

export const isNode = !("Bun" in globalThis || "Deno" in globalThis)

// Launch options may change while Vite configures the project.
export const plainNode = () => isNode && !process.env.NODE_OPTIONS && process.execArgv.length === 0
