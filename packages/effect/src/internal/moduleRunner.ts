// Evaluates modules in the format of Vite's module runner (`moduleRunnerTransform`):
// each module's code is the body of an async function that imports, exports and
// reads `import.meta` through its parameters. Modules are kept by URL, so each is
// evaluated once; a module imported while it evaluates, in a cycle, is seen with
// the exports it has so far, as with native modules.

/** @internal */
export type Answer =
  | { readonly _tag: "External"; readonly url: string }
  | { readonly _tag: "Code"; readonly url: string; readonly code: string }

/** @internal */
export interface ModuleRunner {
  readonly import: (answer: Answer) => Promise<object>
}

interface Entry {
  readonly url: string
  readonly imports: Set<string>
  exports: object | undefined
  promise: Promise<object> | undefined
  evaluated: boolean
}

const AsyncFunction = async function() {}.constructor as new(
  ...parameters: Array<string>
) => (...args: Array<unknown>) => Promise<void>

const parameters = [
  "__vite_ssr_exports__",
  "__vite_ssr_import_meta__",
  "__vite_ssr_import__",
  "__vite_ssr_dynamic_import__",
  "__vite_ssr_exportAll__",
  "__vite_ssr_exportName__"
]

const importMetaOf = (url: string): object => {
  if (!url.startsWith("/")) return { url }
  return {
    url: `file://${encodeURI(url)}`,
    filename: url,
    dirname: url.slice(0, url.lastIndexOf("/")) || "/"
  }
}

const exportAll = (exports: object, source: unknown): void => {
  if (source === null || typeof source !== "object" || exports === source || Array.isArray(source)) return
  for (const key in source) {
    if (key === "default" || key === "__esModule" || key in exports) continue
    Object.defineProperty(exports, key, {
      enumerable: true,
      configurable: true,
      get: () => (source as Record<string, unknown>)[key]
    })
  }
}

/** @internal */
export const make = (fetch: (specifier: string, importer: string) => Promise<Answer>): ModuleRunner => {
  const modules = new Map<string, Entry>()
  const answers = new Map<string, Promise<Answer>>()

  const entryOf = (url: string): Entry => {
    let entry = modules.get(url)
    if (entry === undefined) {
      entry = { url, imports: new Set(), exports: undefined, promise: undefined, evaluated: false }
      modules.set(url, entry)
    }
    return entry
  }

  // Whether a module that is evaluating waits, through its imports, for one in
  // the callstack: then waiting for it would never end
  const isCircular = (entry: Entry, callstack: ReadonlyArray<string>, visited = new Set<string>()): boolean => {
    if (visited.has(entry.url)) return false
    visited.add(entry.url)
    for (const url of entry.imports) {
      const imported = modules.get(url)
      if (
        imported?.promise !== undefined && !imported.evaluated &&
        (callstack.includes(url) || isCircular(imported, callstack, visited))
      ) return true
    }
    return false
  }

  const request = async (answer: Answer, callstack: ReadonlyArray<string>): Promise<object> => {
    const entry = entryOf(answer.url)
    if (entry.promise !== undefined) {
      if (
        !entry.evaluated && entry.exports !== undefined &&
        (callstack.includes(entry.url) || isCircular(entry, callstack))
      ) return entry.exports
      return entry.promise
    }
    entry.promise = evaluate(entry, answer, callstack)
    try {
      return await entry.promise
    } finally {
      entry.evaluated = true
    }
  }

  const evaluate = async (entry: Entry, answer: Answer, callstack: ReadonlyArray<string>): Promise<object> => {
    if (answer._tag === "External") {
      const namespace: object = await import(/* @vite-ignore */ answer.url)
      entry.exports = namespace
      return namespace
    }
    const stack = [...callstack, entry.url]
    const importModule = async (specifier: unknown): Promise<object> => {
      const key = `${entry.url}\0${String(specifier)}`
      let fetched = answers.get(key)
      if (fetched === undefined) {
        fetched = fetch(String(specifier), entry.url)
        answers.set(key, fetched)
      }
      const imported = await fetched
      entry.imports.add(imported.url)
      return request(imported, stack)
    }
    const exports = Object.create(null) as object
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module", enumerable: false, configurable: false })
    entry.exports = exports
    await new AsyncFunction(...parameters, `"use strict";\n${answer.code}`)(
      exports,
      importMetaOf(entry.url),
      importModule,
      importModule,
      (source: unknown) => exportAll(exports, source),
      (name: string, get: () => unknown) =>
        Object.defineProperty(exports, name, { enumerable: true, configurable: true, get })
    )
    return Object.seal(exports)
  }

  return { import: (answer) => request(answer, []) }
}
