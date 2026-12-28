import * as Module from "node:module"
import { plainNode } from "./workerRuntime.ts"

// Only the CLI and built-in worker entry use this, before importing any
// configuration, environment, setup or spec. Leave custom loaders alone.
const resolutionCache = (): Module.ModuleHooks | undefined => {
  if (typeof Module.registerHooks !== "function" || !plainNode()) return undefined

  const entry = import.meta.resolve("effect/Effect")
  if (!entry.startsWith("file:") || !/\/Effect\.[jt]s$/.test(entry)) return undefined
  return Module.registerHooks({ resolve: makeResolver(entry) })
}

export const makeResolver = (entry: string): Module.ResolveHookSync => {
  const root = new URL(".", entry).href
  const extension = entry.slice(-3)
  const cache = new Map<string, Module.ResolveFnOutput>()
  return (specifier, context, next) => {
    const parent = context.parentURL
    if (
      !parent?.startsWith(root) || !specifier.endsWith(extension) ||
      !(specifier.startsWith("./") || specifier.startsWith("../")) ||
      !Array.isArray(context.conditions) || !context.conditions.includes("import") ||
      Object.keys(context.importAttributes).length > 0 || !/^[.\w/-]+$/.test(specifier)
    ) return next(specifier, context)

    // Effect modules use explicit relative paths. Resolve each target
    // natively first. Symlinks, aliases and out-of-package paths fall back.
    const url = new URL(specifier, parent).href
    const hit = cache.get(url)
    if (hit !== undefined) return hit
    const answer = next(specifier, context)
    if (
      url.startsWith(root) && answer.url === url && answer.importAttributes === undefined &&
      (answer.format === "module" || answer.format === "module-typescript")
    ) cache.set(url, { ...answer, shortCircuit: true })
    return answer
  }
}

export const importRuntime = async <A>(load: () => Promise<A>): Promise<A> => {
  const hooks = resolutionCache()
  try {
    return await load()
  } finally {
    hooks?.deregister()
  }
}
