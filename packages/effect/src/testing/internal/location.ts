/**
 * Where suites and tests are declared: `Test` captures a stack where each is
 * made, and `TestExecutor` reads it when it reports the spec, never before.
 *
 * @internal
 */
import type * as TestFailure from "../TestFailure.ts"

/**
 * The property of a spec that holds the `Error` made where it was declared,
 * by a function of `Test`, which is the top frame of its stack.
 *
 * @internal
 */
export const siteKey = "~effect/testing/Test/site"

/**
 * The site of a spec, when it has one.
 *
 * @internal
 */
export const siteOf = (spec: object): Error | undefined => (spec as { readonly [siteKey]?: Error })[siteKey]

/**
 * `file` as a path when it is a `file:` URL, such as `import.meta.url` or the
 * file of a frame of an ES module; as it is otherwise.
 *
 * @internal
 */
export const pathOf = (file: string): string => {
  if (!file.startsWith("file:")) return file
  try {
    const path = decodeURIComponent(new URL(file).pathname)
    // `file:///C:/x` is the path `C:/x`
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path
  } catch {
    return file
  }
}

// The location of a frame: `at fn (file:1:2)`, `at file:1:2`, `at async
// file:1:2` (V8), or `fn@file:1:2` (JavaScriptCore, SpiderMonkey);
// `undefined` for a frame without one, such as `at Array.map (<anonymous>)`
/** @internal */
export const frameOf = (text: string): TestFailure.Location | undefined => {
  const trimmed = text.trim()
  let location: string
  if (trimmed.startsWith("at ")) {
    const body = trimmed.slice(3)
    location = body.endsWith(")")
      ? body.slice(body.lastIndexOf("(") + 1, -1)
      // a frame without a function name keeps its `async` in front of the file
      : body.startsWith("async ")
      ? body.slice(6)
      : body
  } else {
    const at = trimmed.indexOf("@")
    if (at === -1) return undefined
    location = trimmed.slice(at + 1)
  }
  const columnAt = location.lastIndexOf(":")
  const lineAt = location.lastIndexOf(":", columnAt - 1)
  if (lineAt <= 0) return undefined
  const line = Number(location.slice(lineAt + 1, columnAt))
  const column = Number(location.slice(columnAt + 1))
  if (!Number.isInteger(line) || !Number.isInteger(column)) return undefined
  return { file: location.slice(0, lineAt), line, column }
}

// Frames of the runtime itself, which no spec is declared in
const isRuntime = (file: string): boolean =>
  file.startsWith("node:") || file.startsWith("internal/") || file.includes("<anonymous>")

/**
 * Where a spec was declared, from its formatted stack: the first frame in
 * `file`, the path of the file the spec comes from ({@link pathOf}), or,
 * when it is not given or not on the stack, the first frame outside the
 * modules of `effect/testing` and the runtime. The modules of
 * `effect/testing` are those in the directory of the top frame, that of the
 * `Test` function that captured the stack, and below. The stack is read here, and
 * only as far as the frame it looks for.
 *
 * @internal
 */
const resolve = (
  stack: string,
  file: string | undefined,
  path: (url: string) => string
): TestFailure.Location | undefined => {
  let own: ((file: string) => boolean) | undefined
  let outside: TestFailure.Location | undefined
  for (let start = 0; start < stack.length;) {
    const end = stack.indexOf("\n", start)
    const frame = frameOf(stack.slice(start, end === -1 ? stack.length : end))
    start = end === -1 ? stack.length : end + 1
    if (frame === undefined) continue
    if (own === undefined) {
      const top = frame.file
      const cut = Math.max(top.lastIndexOf("/"), top.lastIndexOf("\\"))
      const directory = top.slice(0, cut + 1)
      own = cut === -1 ? (file) => file === top : (file) => file.startsWith(directory)
      continue
    }
    if (own(frame.file) || isRuntime(frame.file)) continue
    const located = { ...frame, file: path(frame.file) }
    if (file === undefined || located.file === file) return located
    outside ??= located
  }
  return outside
}

const cacheLast = <A>(f: (key: string) => A) => {
  let previous: string | undefined
  let value: A
  return (key: string) => {
    if (key !== previous) {
      value = f(key)
      previous = key
    }
    return value
  }
}

// Loop-generated specs often have identical mapped stacks. Distinct
// declarations in an ES module still share a file URL. Keep one of each
// per run, reading every stack so the runtime can release captured frames.
export const makeResolver = (
  file: string | undefined,
  read: (site: Error) => string | undefined = (site) => site.stack
) => {
  const normalize = cacheLast(pathOf)
  const locate = cacheLast((stack) => resolve(stack, file, normalize))
  return (site: Error) => locate(read(site) ?? "")
}
