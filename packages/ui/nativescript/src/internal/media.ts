/**
 * Media query evaluation (Media Queries Level 3 and Level 4 range syntax)
 * against a NativeScript screen, for `HtmlSubscription.MediaQueries`.
 */

export interface MediaEnvironment {
  /** Viewport width in DIPs (= CSS px). */
  readonly width: number
  /** Viewport height in DIPs (= CSS px). */
  readonly height: number
  readonly colorScheme: "light" | "dark"
  readonly reducedMotion?: boolean | undefined
}

const ROOT_FONT_SIZE = 16

function parseLength(text: string, env: MediaEnvironment): number | undefined {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem|em|vw|vh|dvw|dvh|svw|svh|lvw|lvh)?$/i.exec(text.trim())
  if (!m) return undefined
  const n = Number(m[1])
  const unit = (m[2] ?? "px").toLowerCase()
  if (unit === "rem" || unit === "em") return n * ROOT_FONT_SIZE
  if (unit.endsWith("vw")) return (n / 100) * env.width
  if (unit.endsWith("vh")) return (n / 100) * env.height
  return n
}

function parseRatio(text: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?$/.exec(text.trim())
  if (!m) return undefined
  const den = m[2] === undefined ? 1 : Number(m[2])
  return den === 0 ? undefined : Number(m[1]) / den
}

function rangeValue(name: string, env: MediaEnvironment): number | undefined {
  switch (name) {
    case "width":
    case "device-width":
      return env.width
    case "height":
    case "device-height":
      return env.height
    case "aspect-ratio":
    case "device-aspect-ratio":
      return env.height === 0 ? undefined : env.width / env.height
    case "resolution":
      return undefined
    default:
      return undefined
  }
}

function parseOperand(name: string, text: string, env: MediaEnvironment): number | undefined {
  return name.endsWith("aspect-ratio") ? parseRatio(text) : parseLength(text, env)
}

function compare(a: number, op: string, b: number): boolean {
  switch (op) {
    case "<":
      return a < b
    case "<=":
      return a <= b
    case ">":
      return a > b
    case ">=":
      return a >= b
    case "=":
      return a === b
    default:
      return false
  }
}

const FLIP: Readonly<Record<string, string>> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "=": "=" }

/** Evaluates the inside of one `( … )` feature. `undefined` = not understood. */
function evalFeature(raw: string, env: MediaEnvironment): boolean | undefined {
  const text = raw.trim().toLowerCase()
  if (text === "") return undefined

  // Level 4 range forms: `width < 48rem`, `48rem <= width`, `400px < width <= 800px`.
  const range = /^(.+?)\s*(<=|>=|<|>|=)\s*(.+?)(?:\s*(<=|>=|<|>|=)\s*(.+))?$/.exec(text)
  if (range && !text.includes(":")) {
    const [, left, op1, middle, op2, right] = range as unknown as [string, string, string, string, string?, string?]
    if (op2 !== undefined && right !== undefined) {
      const name = middle.trim()
      const actual = rangeValue(name, env)
      const lo = parseOperand(name, left, env)
      const hi = parseOperand(name, right, env)
      if (actual === undefined || lo === undefined || hi === undefined) return undefined
      return compare(lo, op1, actual) && compare(actual, op2, hi)
    }
    const leftName = left.trim()
    const rightName = middle.trim()
    const leftActual = rangeValue(leftName, env)
    if (leftActual !== undefined) {
      const bound = parseOperand(leftName, rightName, env)
      return bound === undefined ? undefined : compare(leftActual, op1, bound)
    }
    const rightActual = rangeValue(rightName, env)
    if (rightActual !== undefined) {
      const bound = parseOperand(rightName, leftName, env)
      return bound === undefined ? undefined : compare(rightActual, FLIP[op1]!, bound)
    }
    return undefined
  }

  const colon = text.indexOf(":")
  const name = (colon < 0 ? text : text.slice(0, colon)).trim()
  const value = colon < 0 ? undefined : text.slice(colon + 1).trim()

  const prefixed = /^(min|max)-(.+)$/.exec(name)
  if (prefixed && value !== undefined) {
    const feature = prefixed[2]!
    const actual = rangeValue(feature, env)
    const bound = parseOperand(feature, value, env)
    if (actual === undefined || bound === undefined) return undefined
    return prefixed[1] === "min" ? actual >= bound : actual <= bound
  }

  const actualRange = rangeValue(name, env)
  if (actualRange !== undefined) {
    if (value === undefined) return actualRange !== 0
    const bound = parseOperand(name, value, env)
    return bound === undefined ? undefined : actualRange === bound
  }

  switch (name) {
    case "orientation":
      if (value === "landscape") return env.width > env.height
      if (value === "portrait") return env.height >= env.width
      return undefined
    case "prefers-color-scheme":
      if (value === undefined) return true
      return value === env.colorScheme
    case "prefers-reduced-motion":
      if (value === undefined || value === "reduce") return env.reducedMotion === true
      if (value === "no-preference") return env.reducedMotion !== true
      return undefined
    case "hover":
    case "any-hover":
      return value === undefined ? false : value === "none"
    case "pointer":
    case "any-pointer":
      return value === undefined ? true : value === "coarse"
    case "display-mode":
      return value === "standalone" || value === "fullscreen"
    case "color":
      return true
    case "monochrome":
    case "inverted-colors":
    case "forced-colors":
      return value === undefined || value === "none" || value === "0"
    case "prefers-contrast":
      return value === "no-preference"
    default:
      return undefined
  }
}

/** Splits on `sep` at parenthesis depth 0. */
function splitTopLevel(text: string, sep: RegExp): Array<string> {
  const out: Array<string> = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === "(") depth++
    else if (ch === ")") depth = Math.max(0, depth - 1)
    else if (depth === 0) {
      sep.lastIndex = i
      const m = sep.exec(text)
      if (m && m.index === i) {
        out.push(text.slice(start, i))
        start = i + m[0].length
        i = start - 1
      }
    }
  }
  out.push(text.slice(start))
  return out
}

function evalCondition(raw: string, env: MediaEnvironment): boolean | undefined {
  let text = raw.trim()
  if (text.startsWith("not ")) {
    const inner = evalCondition(text.slice(4), env)
    return inner === undefined ? undefined : !inner
  }
  const ors = splitTopLevel(text, / or /y)
  if (ors.length > 1) {
    let unknown = false
    for (const part of ors) {
      const r = evalCondition(part, env)
      if (r === true) return true
      if (r === undefined) unknown = true
    }
    return unknown ? undefined : false
  }
  const ands = splitTopLevel(text, / and /y)
  if (ands.length > 1) {
    let unknown = false
    for (const part of ands) {
      const r = evalCondition(part, env)
      if (r === false) return false
      if (r === undefined) unknown = true
    }
    return unknown ? undefined : true
  }
  text = text.trim()
  if (text.startsWith("(") && text.endsWith(")")) {
    const inner = text.slice(1, -1)
    if (/^\s*\(/.test(inner) || /\s(and|or)\s/.test(inner) || /^\s*not\s/.test(inner)) {
      return evalCondition(inner, env)
    }
    return evalFeature(inner, env)
  }
  return undefined
}

function evalSingleQuery(raw: string, env: MediaEnvironment): boolean | undefined {
  let text = raw.trim().toLowerCase().replace(/\s+/g, " ")
  if (text === "") return undefined
  let negate = false
  if (text.startsWith("only ")) text = text.slice(5)
  else if (text.startsWith("not ") && !text.startsWith("not (")) {
    negate = true
    text = text.slice(4)
  }
  const typeMatch = /^(all|screen|print|speech)\b\s*(?:and\s+)?/.exec(text)
  let typeOk = true
  if (typeMatch) {
    typeOk = typeMatch[1] === "all" || typeMatch[1] === "screen"
    text = text.slice(typeMatch[0].length)
  }
  const condition = text.trim() === "" ? true : evalCondition(text, env)
  if (condition === undefined) return undefined
  const result = typeOk && condition
  return negate ? !result : result
}

/**
 * Evaluates a media query list against `env`. Returns `undefined` only when no
 * part of the list could be understood.
 */
export function evaluateMediaQuery(query: string, env: MediaEnvironment): boolean | undefined {
  const parts = splitTopLevel(query, /,/y)
  let unknown = false
  for (const part of parts) {
    const r = evalSingleQuery(part, env)
    if (r === true) return true
    if (r === undefined) unknown = true
  }
  return unknown && parts.length === 1 ? undefined : false
}
