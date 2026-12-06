/**
 * Pure CSS value rewrites shared by the build-time PostCSS pipeline and
 * runtime inline `style` handling, so stylesheet rules and inline styles reach
 * MasonKit in the same form.
 *
 * Dependency-free: safe to import in the NativeScript runtime.
 */
import { convertModernColor } from "./color.ts"

export { convertModernColor }

/** Tailwind v4's default `--spacing` (0.25rem) in CSS px. */
export const DEFAULT_SPACING = 4

export interface MasonValueOptions {
  /** CSS px per `var(--spacing)` step; defaults to {@link DEFAULT_SPACING}. */
  readonly spacing?: number
}

const round = (n: number): number => Math.round(n * 10000) / 10000

const SPACING_CALC = /calc\(\s*var\(--spacing\)\s*\*\s*(-?(?:\d+\.?\d*|\.\d+))\s*\)/g
const REM = /(-?(?:\d+\.?\d*|\.\d+))rem\b/g

/** `calc(var(--spacing) * N)` → `N * spacing` (unitless, CSS px), or with `unit` appended. */
export function resolveSpacingCalc(value: string, spacing = DEFAULT_SPACING, unit = ""): string {
  return value.replace(SPACING_CALC, (_, n: string) => `${round(Number(n) * spacing)}${unit}`)
}

/** `Nrem` → `N * 16` (unitless, CSS px), or with `unit` appended. */
export function resolveRem(value: string, unit = ""): string {
  return value.replace(REM, (_, n: string) => `${round(Number(n) * 16)}${unit}`)
}

/**
 * MasonKit reads a unitless `line-height` as a multiplier of the font size and
 * a length (`32px`) as the line box height, like CSS. Lengths must therefore
 * keep a unit: Tailwind's `calc(var(--spacing) * 8)` and `2rem` become `32px`,
 * never a bare `32`. A percentage is a font-size multiple, so `150%` becomes `1.5`.
 */
export function normalizeLineHeight(value: string, spacing = DEFAULT_SPACING): string {
  const v = resolveRem(resolveSpacingCalc(value.trim(), spacing, "px"), "px")
  const percent = /^(\d+\.?\d*|\.\d+)%$/.exec(v)
  return percent ? String(round(Number(percent[1]) / 100)) : v
}

/** Inline-level displays MasonKit lays out as blocks, mapped to their block-level twin. */
const DISPLAY_FALLBACKS: Readonly<Record<string, string>> = {
  "inline-flex": "flex",
  "inline-grid": "grid"
}

/** Dynamic/small/large viewport units → the plain unit MasonKit resolves against the window. */
const VIEWPORT_VARIANT = /(\d|\.)[dsl](vh|vw|vmin|vmax)\b/gi

/**
 * Rewrites one declaration value into the form MasonKit lays out correctly:
 * - `display: inline-flex | inline-grid` → `flex | grid` (flex/grid items are
 *   blockified anyway; in block flow the box fills the line instead of shrinking)
 * - `position: sticky` → `relative` (MasonKit has no sticky positioning)
 * - `position: fixed` → `absolute`: MasonKit re-parents fixed boxes natively,
 *   placing them offset by their root's window origin twice and aborting the
 *   app when one is removed. `MasonHost` renders `<dialog>` in a full-window
 *   top layer, so `absolute` inside a dialog still covers the viewport.
 * - `Ndvh/svh/lvh` (and `vw`/`vmin`/`vmax` variants) → `Nvh` etc.
 * - `line-height` / `--tw-leading` lengths keep a unit (see {@link normalizeLineHeight})
 * - modern colour functions → `#rrggbb` / `rgba()` (see {@link convertModernColor})
 */
export function normalizeMasonDeclaration(prop: string, value: string, options: MasonValueOptions = {}): string {
  const name = prop.trim().toLowerCase()
  let v = value
  if (name === "display") {
    v = DISPLAY_FALLBACKS[v.trim().toLowerCase()] ?? v
  } else if (name === "position") {
    if (/^(-webkit-)?sticky$/i.test(v.trim())) v = "relative"
    else if (/^fixed$/i.test(v.trim())) v = "absolute"
  } else if (name === "line-height" || name === "--tw-leading") {
    v = normalizeLineHeight(v, options.spacing ?? DEFAULT_SPACING)
  }
  if (/\d[dsl]v/i.test(v)) v = v.replace(VIEWPORT_VARIANT, "$1$2")
  return convertModernColor(v)
}

// ---------------------------------------------------------------------------
// Media queries

const LENGTH_FEATURES: ReadonlySet<string> = new Set(["width", "height", "device-width", "device-height"])
const KEYWORD_FEATURES: ReadonlySet<string> = new Set(["orientation", "prefers-color-scheme"])
const MEDIA_TYPES: ReadonlySet<string> = new Set(["all", "screen", "print"])

/**
 * A media-query length in CSS px (= NativeScript DIPs). Bare numbers are DIPs
 * to core; `px` there would mean device pixels, so it is never emitted.
 */
function mediaLength(text: string): number | null {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|r?em)?$/i.exec(text.trim())
  if (!m) return null
  const n = Number(m[1])
  return m[2] && /em$/i.test(m[2]) ? n * 16 : n
}

const FLIP: Readonly<Record<string, string>> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "=": "=" }

/**
 * Core compares against the screen size in whole device pixels after
 * rounding, so a strict bound is moved half a DIP inward to stay strict.
 */
function rangeFeature(name: string, op: string, value: string): string | null {
  if (!LENGTH_FEATURES.has(name)) return null
  const dip = mediaLength(value)
  if (dip === null) return null
  switch (op) {
    case ">=":
      return `(min-${name}: ${round(dip)})`
    case ">":
      return `(min-${name}: ${round(dip + 0.5)})`
    case "<=":
      return `(max-${name}: ${round(dip)})`
    case "<":
      return `(max-${name}: ${round(dip - 0.5)})`
    case "=":
      return `(${name}: ${round(dip)})`
    default:
      return null
  }
}

/** One `( ... )` media feature → the `(min-width: 768)` forms core evaluates, or null. */
function convertFeature(inner: string): Array<string> | null {
  const text = inner.trim()
  const range = /^([^<>=]+?)\s*(<=|>=|<|>|=)\s*([^<>=]+?)(?:\s*(<=|>=|<|>|=)\s*([^<>=]+?))?$/.exec(text)
  if (range && !/^[a-z-]+\s*:/i.test(text)) {
    const [, a, op1, b, op2, c] = range as unknown as [
      string,
      string,
      string,
      string,
      string | undefined,
      string | undefined
    ]
    const isName = (s: string) => /^[a-z-]+$/i.test(s.trim())
    if (op2 !== undefined && c !== undefined) {
      if (!isName(b)) return null
      const name = b.trim().toLowerCase()
      const lower = rangeFeature(name, FLIP[op1]!, a)
      const upper = rangeFeature(name, op2, c)
      return lower && upper ? [lower, upper] : null
    }
    if (isName(a)) {
      const feature = rangeFeature(a.trim().toLowerCase(), op1, b)
      return feature ? [feature] : null
    }
    if (isName(b)) {
      const feature = rangeFeature(b.trim().toLowerCase(), FLIP[op1]!, a)
      return feature ? [feature] : null
    }
    return null
  }
  const plain = /^([a-z-]+)\s*:\s*(.+)$/i.exec(text)
  if (!plain) return null
  const name = plain[1]!.toLowerCase()
  const base = name.replace(/^(min|max)-/, "")
  if (LENGTH_FEATURES.has(base)) {
    const dip = mediaLength(plain[2]!)
    return dip === null ? null : [`(${name}: ${round(dip)})`]
  }
  if (KEYWORD_FEATURES.has(name)) return [`(${name}: ${plain[2]!.trim().toLowerCase()})`]
  return null
}

/** Top-level words and `( ... )` groups of one media query. */
function mediaTokens(query: string): Array<string> | null {
  const tokens: Array<string> = []
  let i = 0
  while (i < query.length) {
    const ch = query[i]!
    if (/\s/.test(ch)) {
      i++
    } else if (ch === "(") {
      let depth = 0
      let j = i
      for (; j < query.length; j++) {
        if (query[j] === "(") depth++
        else if (query[j] === ")" && --depth === 0) break
      }
      if (j >= query.length) return null
      tokens.push(query.slice(i, j + 1))
      i = j + 1
    } else {
      const m = /^[^\s(]+/.exec(query.slice(i))!
      tokens.push(m[0])
      i += m[0].length
    }
  }
  return tokens
}

function convertQuery(query: string): string | null {
  const tokens = mediaTokens(query)
  if (!tokens || tokens.length === 0) return null
  let i = 0
  let modifier = ""
  let type = ""
  const first = tokens[0]!.toLowerCase()
  if (first === "not" || first === "only") {
    modifier = first
    i++
  }
  const maybeType = tokens[i]
  if (maybeType !== undefined && !maybeType.startsWith("(")) {
    type = maybeType.toLowerCase()
    if (!MEDIA_TYPES.has(type)) return null
    i++
  }
  const features: Array<string> = []
  let expectFeature = type === ""
  for (; i < tokens.length; i++) {
    const token = tokens[i]!
    if (expectFeature) {
      if (!token.startsWith("(")) return null
      const converted = convertFeature(token.slice(1, -1))
      if (!converted) return null
      features.push(...converted)
      expectFeature = false
    } else {
      if (token.toLowerCase() !== "and") return null
      expectFeature = true
    }
  }
  if (expectFeature) return null
  // Core's grammar needs a media type after `not`/`only`.
  if (modifier === "not" && type === "") type = "all"
  if (modifier === "only" && type === "") return null
  return [[modifier, type].filter(Boolean).join(" "), features.join(" and ")].filter(Boolean).join(" and ") || null
}

/**
 * Rewrites a Media Queries Level 4 prelude into the subset NativeScript core
 * evaluates (`min-`/`max-` `width`/`height`/`device-*`, `orientation`,
 * `prefers-color-scheme`): `(width >= 48rem)` → `(min-width: 768)`.
 * Queries core can't evaluate are dropped from the list; returns null when
 * none is left, meaning the whole `@media` rule can never match.
 */
export function convertMediaQuery(params: string): string | null {
  const queries: Array<string> = []
  let depth = 0
  let current = ""
  for (const ch of params) {
    if (ch === "(") depth++
    else if (ch === ")") depth--
    if (ch === "," && depth === 0) {
      queries.push(current)
      current = ""
    } else {
      current += ch
    }
  }
  queries.push(current)
  const converted = queries.map((q) => convertQuery(q.trim())).filter((q): q is string => q !== null)
  return converted.length > 0 ? converted.join(", ") : null
}
