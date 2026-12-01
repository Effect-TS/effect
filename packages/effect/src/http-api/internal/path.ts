import { getClosingParenthensePosition } from "../../http/FindMyWay/internal/router.ts"
import type * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"

const emptyParamNames: ReadonlySet<string> = new Set()
const segmentParamRegex = /:(\w+)(?:$|[/?(.:-])/y
const wordParamRegex = /:(\w+)/y

function skipParenthesized(path: string, index: number): number {
  let depth = 1
  while (++index < path.length) {
    const code = path.charCodeAt(index)
    if (code === 92) {
      index++
    } else if (code === 40) {
      depth++
    } else if (code === 41 && --depth === 0) {
      return index + 1
    }
  }
  return path.length
}

/**
 * @internal
 */
export function assertPathParams(
  identifier: string,
  method: string,
  path: string,
  schema: Schema.Constraint | undefined
): void {
  if (schema === undefined || !path.includes(":")) return
  const paramNames = getParamNames(schema)
  if (paramNames === undefined) return

  let missing: Array<string> | undefined
  let i = 0
  while (i < path.length) {
    if (path.charCodeAt(i) === 58) {
      segmentParamRegex.lastIndex = i
      const match = segmentParamRegex.exec(path)
      if (match !== null) {
        const name = match[1]
        if (!paramNames.has(name) && !(missing !== undefined && missing.includes(name))) {
          ;(missing ??= []).push(name)
        }
        i += name.length + 1
        if (path.charCodeAt(i) === 40) {
          i = skipParenthesized(path, i)
        }
      }
    }
    while (i < path.length && path.charCodeAt(i) !== 47) {
      if (path.charCodeAt(i) === 58) {
        if (path.charCodeAt(i + 1) === 58) {
          i += 2
          continue
        }
        wordParamRegex.lastIndex = i
        const match = wordParamRegex.exec(path)
        if (match !== null && paramNames.has(match[1])) {
          i += match[0].length
          if (path.charCodeAt(i) === 40) {
            i = skipParenthesized(path, i)
          }
          continue
        }
      }
      i++
    }
    if (path.charCodeAt(i) === 47) i++
  }
  if (missing !== undefined) {
    const label = missing.length === 1 ? "parameter" : "parameters"
    const names = missing.map((name) => `":${name}"`).join(", ")
    throw new Error(
      `HttpApiEndpoint "${identifier}" (${method} ${path}): missing path ${label} ${names} in params schema`
    )
  }
}

/**
 * @internal
 */
export function getParamNames(schema: Schema.Constraint | undefined): ReadonlySet<string> | undefined {
  if (schema === undefined) return emptyParamNames
  const ast = SchemaAST.getLastEncoding(schema.ast)
  return SchemaAST.isObjects(ast) && ast.indexSignatures.length === 0
    ? new Set(ast.propertySignatures.map((ps) => String(ps.name)))
    : undefined
}

/**
 * @internal
 */
export function toRouterPath(path: string, schema: Schema.Constraint | undefined): string {
  // Preserve undeclared params for raw RouteContext consumers.
  if (schema === undefined || !path.includes(":")) return path
  const paramNames = getParamNames(schema)
  if (paramNames === undefined) return path

  let out = ""
  for (let i = 0; i < path.length; i++) {
    const char = path[i]
    if (char !== ":") {
      out += char
      continue
    }
    if (path[i + 1] === ":") {
      out += "::"
      i++
      continue
    }

    const param = /^:(\w+)/.exec(path.slice(i))
    if (param !== null && paramNames.has(param[1])) {
      out += param[0]
      i += param[0].length - 1
      const next = path[i + 1]
      if (next === "(") {
        const end = getClosingParenthensePosition(path, i + 1)
        out += path.slice(i + 1, end + 1)
        i = end
      } else if (next !== undefined && !"/.-?".includes(next)) {
        // FindMyWay needs a regex to end the parameter name here.
        out += "(.*?)"
      }
    } else {
      out += "::"
    }
  }
  return out
}

/**
 * Replaces declared `:name` params, including any regex constraint and `?`.
 * Returning `undefined` also removes a preceding `/`.
 *
 * @internal
 */
export function replaceParams(
  path: string,
  paramNames: ReadonlySet<string> | undefined,
  replace: (name: string, optional: boolean) => string | undefined
): string {
  const params = /::|:(\w+)/g
  let out = ""
  let last = 0
  for (let param = params.exec(path); param !== null; param = params.exec(path)) {
    const name = param[1]
    if (name === undefined || (paramNames !== undefined && !paramNames.has(name))) continue
    let end = params.lastIndex
    if (path[end] === "(") end = getClosingParenthensePosition(path, end) + 1
    const optional = path[end] === "?"
    if (optional) end++
    const value = replace(name, optional)
    let start = param.index
    if (value === undefined && path[start - 1] === "/") start--
    out += path.slice(last, start) + (value ?? "")
    params.lastIndex = end
    last = end
  }
  return out + path.slice(last)
}
