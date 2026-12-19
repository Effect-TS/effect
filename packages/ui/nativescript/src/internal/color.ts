/**
 * Static resolution of CSS Color 4/5 functions (`oklch()`, `oklab()`, `lab()`,
 * `lch()`, `color()`, `color-mix()`, space-separated `rgb()`/`hsl()`) to the
 * `#rrggbb` / `rgba(r, g, b, a)` forms every NativeScript and MasonKit colour
 * parser reads.
 *
 * Pure and dependency-free: safe to import in the NativeScript runtime.
 */

type Vec3 = [number, number, number]

type Space = "srgb" | "srgb-linear" | "oklab" | "oklch" | "lab" | "lch" | "xyz-d65" | "xyz-d50" | "hsl"

/** `NaN` coordinates are CSS "missing" components (`none`, or a powerless hue). */
interface ParsedColor {
  readonly space: Space
  readonly coords: Vec3
  readonly alpha: number
}

const POLAR_SPACES: ReadonlySet<Space> = new Set(["oklch", "lch", "hsl"])

const multiply = (m: ReadonlyArray<Vec3>, v: Vec3): Vec3 => {
  const [r0, r1, r2] = m as [Vec3, Vec3, Vec3]
  return [
    r0[0] * v[0] + r0[1] * v[1] + r0[2] * v[2],
    r1[0] * v[0] + r1[1] * v[1] + r1[2] * v[2],
    r2[0] * v[0] + r2[1] * v[1] + r2[2] * v[2]
  ]
}

const LINEAR_SRGB_TO_XYZ_D65: ReadonlyArray<Vec3> = [
  [0.41239079926595934, 0.357584339383878, 0.1804807884018343],
  [0.21263900587151027, 0.715168678767756, 0.07219231536073371],
  [0.01933081871559182, 0.11919477979462598, 0.9505321522496607]
]
const XYZ_D65_TO_LINEAR_SRGB: ReadonlyArray<Vec3> = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786]
]
const XYZ_D50_TO_D65: ReadonlyArray<Vec3> = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124]
]
const XYZ_D65_TO_D50: ReadonlyArray<Vec3> = [
  [1.0479297925449969, 0.022946870601609652, -0.05019226628920524],
  [0.02962780877005599, 0.9904344267538799, -0.017073799063418826],
  [-0.009243040646204504, 0.015055191490298152, 0.7518742814281371]
]
const LINEAR_SRGB_TO_LMS: ReadonlyArray<Vec3> = [
  [0.412221469470763, 0.5363325372617348, 0.0514459932675022],
  [0.2119034958178252, 0.6806995506452344, 0.1073969535369406],
  [0.0883024591900564, 0.2817188391361215, 0.6299787016738222]
]
const LMS_TO_OKLAB: ReadonlyArray<Vec3> = [
  [0.210454268309314, 0.7936177747023054, -0.0040720430116193],
  [1.9779985324311684, -2.4285922420485799, 0.450593709617411],
  [0.0259040424655478, 0.7827717124575296, -0.8086757549230774]
]
const OKLAB_TO_LMS: ReadonlyArray<Vec3> = [
  [1, 0.3963377773761749, 0.2158037573099136],
  [1, -0.1055613458156586, -0.0638541728258133],
  [1, -0.0894841775298119, -1.2914855480194092]
]
const LMS_TO_LINEAR_SRGB: ReadonlyArray<Vec3> = [
  [4.0767416360759583, -3.3077115392580629, 0.2309699031821043],
  [-1.2684379732850315, 2.6097573492876882, -0.341319376002657],
  [-0.0041960761386756, -0.7034186179359362, 1.7076146940746117]
]
const D50_WHITE: Vec3 = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585]
const LAB_KAPPA = 24389 / 27
const LAB_EPSILON = 216 / 24389

const gammaToLinear = (c: number): number => {
  const abs = Math.abs(c)
  return abs <= 0.04045 ? c / 12.92 : Math.sign(c) * ((abs + 0.055) / 1.055) ** 2.4
}
const linearToGamma = (c: number): number => {
  const abs = Math.abs(c)
  return abs > 0.0031308 ? Math.sign(c) * (1.055 * abs ** (1 / 2.4) - 0.055) : 12.92 * c
}

const oklabToLinearSrgb = (lab: Vec3): Vec3 =>
  multiply(LMS_TO_LINEAR_SRGB, multiply(OKLAB_TO_LMS, lab).map((v) => v ** 3) as Vec3)
const linearSrgbToOklab = (rgb: Vec3): Vec3 =>
  multiply(LMS_TO_OKLAB, multiply(LINEAR_SRGB_TO_LMS, rgb).map(Math.cbrt) as Vec3)

const labToXyzD50 = ([l, a, b]: Vec3): Vec3 => {
  const f1 = (l + 16) / 116
  const f0 = a / 500 + f1
  const f2 = f1 - b / 200
  const x = f0 ** 3 > LAB_EPSILON ? f0 ** 3 : (116 * f0 - 16) / LAB_KAPPA
  const y = l > LAB_KAPPA * LAB_EPSILON ? f1 ** 3 : l / LAB_KAPPA
  const z = f2 ** 3 > LAB_EPSILON ? f2 ** 3 : (116 * f2 - 16) / LAB_KAPPA
  return [x * D50_WHITE[0], y * D50_WHITE[1], z * D50_WHITE[2]]
}
const xyzD50ToLab = (xyz: Vec3): Vec3 => {
  const [f0, f1, f2] = xyz.map((v, i) => {
    const n = v / D50_WHITE[i]!
    return n > LAB_EPSILON ? Math.cbrt(n) : (LAB_KAPPA * n + 16) / 116
  }) as Vec3
  return [116 * f1 - 16, 500 * (f0 - f1), 200 * (f1 - f2)]
}

/** `powerless` is the chroma below which the hue is treated as missing. */
const toPolar = ([l, a, b]: Vec3, powerless: number): Vec3 => {
  const chroma = Math.hypot(a, b)
  const hue = (Math.atan2(b, a) * 180) / Math.PI
  return [l, chroma, chroma < powerless ? Number.NaN : (hue + 360) % 360]
}
const fromPolar = ([l, c, h]: Vec3): Vec3 => {
  const hue = Number.isNaN(h) ? 0 : (h * Math.PI) / 180
  return [l, c * Math.cos(hue), c * Math.sin(hue)]
}

const hslToSrgb = ([h, s, l]: Vec3): Vec3 => {
  const hue = Number.isNaN(h) ? 0 : ((h % 360) + 360) % 360
  const sat = s / 100
  const light = l / 100
  const f = (n: number) => {
    const k = (n + hue / 30) % 12
    return light - sat * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return [f(0), f(8), f(4)]
}
const srgbToHsl = ([r, g, b]: Vec3): Vec3 => {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const light = (max + min) / 2
  const d = max - min
  if (d === 0) return [Number.NaN, 0, light * 100]
  const sat = light === 0 || light === 1 ? 0 : (max - light) / Math.min(light, 1 - light)
  const hue = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [hue * 60, sat * 100, light * 100]
}

/** Missing components convert as 0, except a polar hue, which `fromPolar`/`hslToSrgb` treat as powerless. */
const zeroMissing = (v: Vec3, keep = -1): Vec3 => v.map((c, i) => (Number.isNaN(c) && i !== keep ? 0 : c)) as Vec3

function toLinearSrgb(space: Space, raw: Vec3): Vec3 {
  const coords = zeroMissing(raw, space === "hsl" ? 0 : POLAR_SPACES.has(space) ? 2 : -1)
  switch (space) {
    case "srgb":
      return coords.map(gammaToLinear) as Vec3
    case "srgb-linear":
      return coords
    case "hsl":
      return hslToSrgb(coords).map(gammaToLinear) as Vec3
    case "oklab":
      return oklabToLinearSrgb(coords)
    case "oklch":
      return oklabToLinearSrgb(fromPolar(coords))
    case "lab":
      return multiply(XYZ_D65_TO_LINEAR_SRGB, multiply(XYZ_D50_TO_D65, labToXyzD50(coords)))
    case "lch":
      return multiply(XYZ_D65_TO_LINEAR_SRGB, multiply(XYZ_D50_TO_D65, labToXyzD50(fromPolar(coords))))
    case "xyz-d65":
      return multiply(XYZ_D65_TO_LINEAR_SRGB, coords)
    case "xyz-d50":
      return multiply(XYZ_D65_TO_LINEAR_SRGB, multiply(XYZ_D50_TO_D65, coords))
  }
}

function fromLinearSrgb(space: Space, rgb: Vec3): Vec3 {
  switch (space) {
    case "srgb":
      return rgb.map(linearToGamma) as Vec3
    case "srgb-linear":
      return rgb
    case "hsl":
      return srgbToHsl(rgb.map(linearToGamma) as Vec3)
    case "oklab":
      return linearSrgbToOklab(rgb)
    case "oklch":
      return toPolar(linearSrgbToOklab(rgb), 1e-4)
    case "lab":
      return xyzD50ToLab(multiply(XYZ_D65_TO_D50, multiply(LINEAR_SRGB_TO_XYZ_D65, rgb)))
    case "lch":
      return toPolar(xyzD50ToLab(multiply(XYZ_D65_TO_D50, multiply(LINEAR_SRGB_TO_XYZ_D65, rgb))), 1e-2)
    case "xyz-d65":
      return multiply(LINEAR_SRGB_TO_XYZ_D65, rgb)
    case "xyz-d50":
      return multiply(XYZ_D65_TO_D50, multiply(LINEAR_SRGB_TO_XYZ_D65, rgb))
  }
}

function convert(color: ParsedColor, space: Space): Vec3 {
  if (color.space === space) return [...color.coords]
  return fromLinearSrgb(space, toLinearSrgb(color.space, color.coords))
}

// ---------------------------------------------------------------------------
// Gamut mapping (CSS Color 4 §13.2: OKLCH chroma reduction with a deltaEOK JND).

const GAMUT_EPSILON = 1e-5
const inSrgbGamut = (rgb: Vec3): boolean => rgb.every((c) => c >= -GAMUT_EPSILON && c <= 1 + GAMUT_EPSILON)
const clip = (rgb: Vec3): Vec3 => rgb.map((c) => Math.min(1, Math.max(0, c))) as Vec3
const oklchToSrgb = (lch: Vec3): Vec3 => oklabToLinearSrgb(fromPolar(lch)).map(linearToGamma) as Vec3
const deltaEOK = (srgbA: Vec3, oklchB: Vec3): number => {
  const a = linearSrgbToOklab(srgbA.map(gammaToLinear) as Vec3)
  const b = fromPolar(oklchB)
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function gamutMapToSrgb(color: ParsedColor): Vec3 {
  const srgb = convert(color, "srgb")
  if (inSrgbGamut(srgb)) return clip(srgb)
  const origin = convert(color, "oklch")
  const lightness = origin[0]
  if (lightness >= 1) return [1, 1, 1]
  if (lightness <= 0) return [0, 0, 0]
  const JND = 0.02
  const EPSILON = 0.0001
  let current: Vec3 = [lightness, origin[1], Number.isNaN(origin[2]) ? 0 : origin[2]]
  let clipped = clip(oklchToSrgb(current))
  if (deltaEOK(clipped, current) < JND) return clipped
  let min = 0
  let max = current[1]
  let minInGamut = true
  while (max - min > EPSILON) {
    const chroma = (min + max) / 2
    current = [current[0], chroma, current[2]]
    const candidate = oklchToSrgb(current)
    if (minInGamut && inSrgbGamut(candidate)) {
      min = chroma
      continue
    }
    clipped = clip(candidate)
    const e = deltaEOK(clipped, current)
    if (e < JND) {
      if (JND - e < EPSILON) return clipped
      minInGamut = false
      min = chroma
    } else {
      max = chroma
    }
  }
  return clipped
}

const roundTo = (n: number, digits: number): number => {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

function formatColor(color: ParsedColor): string {
  const [r, g, b] = gamutMapToSrgb(color).map((c) => Math.round(c * 255)) as Vec3
  const alpha = Math.min(1, Math.max(0, color.alpha))
  if (Math.round(alpha * 255) === 255) {
    return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`
  }
  return `rgba(${r}, ${g}, ${b}, ${roundTo(alpha, 3)})`
}

// ---------------------------------------------------------------------------
// Parsing

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i

interface Token {
  readonly value: number
  readonly unit: string
}

/** A numeric token (`0.5`, `40%`, `120deg`), `none` as NaN, or null for anything else. */
function parseToken(text: string): Token | null {
  if (text.toLowerCase() === "none") return { value: Number.NaN, unit: "" }
  const m = NUMBER.exec(text)
  if (!m) return null
  const unit = text.slice(m[0].length).toLowerCase()
  if (unit !== "" && unit !== "%" && !/^(deg|rad|grad|turn)$/.test(unit)) return null
  return { value: Number.parseFloat(m[0]), unit }
}

/** `value` as a plain number, where `100%` maps to `percentScale`. */
function component(token: Token, percentScale: number): number | null {
  if (token.unit === "") return token.value
  if (token.unit === "%") return (token.value / 100) * percentScale
  return null
}

function hue(token: Token): number | null {
  switch (token.unit) {
    case "":
    case "deg":
      return token.value
    case "rad":
      return (token.value * 180) / Math.PI
    case "grad":
      return token.value * 0.9
    case "turn":
      return token.value * 360
    default:
      return null
  }
}

function alphaOf(token: Token | undefined): number | null {
  if (!token) return 1
  if (Number.isNaN(token.value)) return 0
  const a = component(token, 1)
  return a === null ? null : Math.min(1, Math.max(0, a))
}

/** Splits `text` on top-level `separator` (or whitespace when omitted), ignoring nested parentheses. */
function splitTopLevel(text: string, separator?: string): Array<string> {
  const parts: Array<string> = []
  let depth = 0
  let current = ""
  for (const ch of text) {
    if (ch === "(") depth++
    else if (ch === ")") depth--
    const splits = depth === 0 && (separator === undefined ? /\s/.test(ch) : ch === separator)
    if (splits) {
      if (current.trim() !== "") parts.push(current.trim())
      current = ""
    } else {
      current += ch
    }
  }
  if (current.trim() !== "") parts.push(current.trim())
  return parts
}

/** `a b c [/ alpha]` → tokens and alpha token. */
function spaceArgs(args: string): { readonly channels: Array<Token>; readonly alpha: Token | undefined } | null {
  const [main, alphaText, ...extra] = args.split("/")
  if (main === undefined || extra.length > 0) return null
  const channels = splitTopLevel(main).map(parseToken)
  if (channels.length !== 3 || channels.some((t) => t === null)) return null
  let alpha: Token | undefined
  if (alphaText !== undefined) {
    const t = parseToken(alphaText.trim())
    if (!t) return null
    alpha = t
  }
  return { channels: channels as Array<Token>, alpha }
}

function parseHex(text: string): ParsedColor | null {
  const hex = text.slice(1)
  if (!/^[0-9a-f]+$/i.test(hex) || ![3, 4, 6, 8].includes(hex.length)) return null
  const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex
  const n = (i: number) => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16)
  return { space: "srgb", coords: [n(0) / 255, n(1) / 255, n(2) / 255], alpha: full.length === 8 ? n(3) / 255 : 1 }
}

const NAMED: Record<string, ParsedColor> = {
  transparent: { space: "srgb", coords: [0, 0, 0], alpha: 0 },
  black: { space: "srgb", coords: [0, 0, 0], alpha: 1 },
  white: { space: "srgb", coords: [1, 1, 1], alpha: 1 }
}

function parseRgb(args: string): ParsedColor | null {
  let channels: Array<Token>
  let alpha: Token | undefined
  if (args.includes(",")) {
    const parts = args.split(",").map((p) => parseToken(p.trim()))
    if ((parts.length !== 3 && parts.length !== 4) || parts.some((t) => t === null)) return null
    ;[channels, alpha] = [parts.slice(0, 3) as Array<Token>, parts[3] ?? undefined]
  } else {
    const parsed = spaceArgs(args)
    if (!parsed) return null
    ;({ channels, alpha } = parsed)
  }
  const coords = channels.map((t) => component(t, 255))
  const a = alphaOf(alpha)
  if (coords.some((c) => c === null) || a === null) return null
  return { space: "srgb", coords: (coords as Array<number>).map((c) => c / 255) as Vec3, alpha: a }
}

function parseHsl(args: string): ParsedColor | null {
  let channels: Array<Token>
  let alpha: Token | undefined
  if (args.includes(",")) {
    const parts = args.split(",").map((p) => parseToken(p.trim()))
    if ((parts.length !== 3 && parts.length !== 4) || parts.some((t) => t === null)) return null
    ;[channels, alpha] = [parts.slice(0, 3) as Array<Token>, parts[3] ?? undefined]
  } else {
    const parsed = spaceArgs(args)
    if (!parsed) return null
    ;({ channels, alpha } = parsed)
  }
  const [hT, sT, lT] = channels as [Token, Token, Token]
  const h = hue(hT)
  const s = component(sT, 100)
  const l = component(lT, 100)
  const a = alphaOf(alpha)
  if (h === null || s === null || l === null || a === null) return null
  return { space: "hsl", coords: [h, s, l], alpha: a }
}

/** `oklab`/`lab`: lightness, then two axes; `oklch`/`lch`: lightness, chroma, hue. */
function parseLabLike(
  space: "oklab" | "oklch" | "lab" | "lch",
  args: string
): ParsedColor | null {
  const parsed = spaceArgs(args)
  if (!parsed) return null
  const [lT, xT, yT] = parsed.channels as [Token, Token, Token]
  const isOk = space === "oklab" || space === "oklch"
  const l = component(lT, isOk ? 1 : 100)
  const axisScale = space === "oklab" ? 0.4 : space === "oklch" ? 0.4 : space === "lab" ? 125 : 150
  const x = component(xT, axisScale)
  const polar = space === "oklch" || space === "lch"
  const y = polar ? hue(yT) : component(yT, axisScale)
  const a = alphaOf(parsed.alpha)
  if (l === null || x === null || y === null || a === null) return null
  const lightness = Math.min(isOk ? 1 : 100, Math.max(0, l))
  const coords: Vec3 = polar ? [lightness, Math.max(0, x), y] : [lightness, x, y]
  return { space, coords, alpha: a }
}

const COLOR_FUNCTION_SPACES: Record<string, Space> = {
  srgb: "srgb",
  "srgb-linear": "srgb-linear",
  xyz: "xyz-d65",
  "xyz-d65": "xyz-d65",
  "xyz-d50": "xyz-d50"
}

function parseColorFunction(args: string): ParsedColor | null {
  const m = /^\s*([a-z0-9-]+)\s+([\s\S]*)$/i.exec(args)
  if (!m) return null
  const space = COLOR_FUNCTION_SPACES[m[1]!.toLowerCase()]
  const parsed = spaceArgs(m[2]!)
  if (!space || !parsed) return null
  const coords = parsed.channels.map((t) => component(t, 1))
  const a = alphaOf(parsed.alpha)
  if (coords.some((c) => c === null) || a === null) return null
  return { space, coords: coords as Vec3, alpha: a }
}

const MIX_SPACES: Record<string, Space> = {
  srgb: "srgb",
  "srgb-linear": "srgb-linear",
  oklab: "oklab",
  oklch: "oklch",
  lab: "lab",
  lch: "lch",
  hsl: "hsl",
  xyz: "xyz-d65",
  "xyz-d65": "xyz-d65",
  "xyz-d50": "xyz-d50"
}

type HueMethod = "shorter" | "longer" | "increasing" | "decreasing"

function interpolateHue(h1: number, h2: number, t: number, method: HueMethod): number {
  if (Number.isNaN(h1) && Number.isNaN(h2)) return Number.NaN
  if (Number.isNaN(h1)) return h2
  if (Number.isNaN(h2)) return h1
  let a = ((h1 % 360) + 360) % 360
  let b = ((h2 % 360) + 360) % 360
  const d = b - a
  switch (method) {
    case "shorter":
      if (d > 180) a += 360
      else if (d < -180) b += 360
      break
    case "longer":
      if (d > 0 && d < 180) a += 360
      else if (d > -180 && d <= 0) b += 360
      break
    case "increasing":
      if (d < 0) b += 360
      break
    case "decreasing":
      if (d > 0) a += 360
      break
  }
  return a + (b - a) * t
}

function parseColorMix(args: string): ParsedColor | null {
  const parts = splitTopLevel(args, ",")
  if (parts.length !== 3) return null
  const method = /^in\s+([a-z0-9-]+)(?:\s+(shorter|longer|increasing|decreasing)\s+hue)?$/i.exec(parts[0]!)
  if (!method) return null
  const space = MIX_SPACES[method[1]!.toLowerCase()]
  if (!space) return null
  const hueMethod = (method[2]?.toLowerCase() ?? "shorter") as HueMethod

  const stops = parts.slice(1).map((part) => {
    const tokens = splitTopLevel(part)
    let pct: number | undefined
    const colorTokens = tokens.filter((t) => {
      if (pct === undefined && /^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(t)) {
        pct = Number.parseFloat(t)
        return false
      }
      return true
    })
    if (colorTokens.length !== 1) return null
    const color = parseColor(colorTokens[0]!)
    return color ? { color, pct } : null
  })
  const [s1, s2] = stops
  if (!s1 || !s2) return null

  let p1 = s1.pct
  let p2 = s2.pct
  if (p1 === undefined && p2 === undefined) [p1, p2] = [50, 50]
  else if (p1 === undefined) p1 = 100 - p2!
  else if (p2 === undefined) p2 = 100 - p1
  if (p1! < 0 || p2! < 0 || p1! > 100 || p2! > 100) return null
  const sum = p1! + p2!
  if (sum === 0) return null
  const alphaMultiplier = sum < 100 ? sum / 100 : 1
  const t = p2! / sum

  const polar = POLAR_SPACES.has(space)
  const hueIndex = space === "hsl" ? 0 : 2
  const c1 = convert(s1.color, space)
  const c2 = convert(s2.color, space)
  // A missing component takes the other colour's value (CSS Color 4 §12.2).
  for (let i = 0; i < 3; i++) {
    if (Number.isNaN(c1[i]!) && !Number.isNaN(c2[i]!)) c1[i] = c2[i]!
    if (Number.isNaN(c2[i]!) && !Number.isNaN(c1[i]!)) c2[i] = c1[i]!
  }
  const a1 = s1.color.alpha
  const a2 = s2.color.alpha
  const alpha = a1 * (1 - t) + a2 * t
  const coords = [0, 1, 2].map((i) => {
    if (polar && i === hueIndex) return interpolateHue(c1[i]!, c2[i]!, t, hueMethod)
    const v1 = Number.isNaN(c1[i]!) ? 0 : c1[i]! * a1
    const v2 = Number.isNaN(c2[i]!) ? 0 : c2[i]! * a2
    const mixed = v1 * (1 - t) + v2 * t
    return alpha === 0 ? mixed : mixed / alpha
  }) as Vec3
  return { space, coords, alpha: alpha * alphaMultiplier }
}

function parseColor(text: string): ParsedColor | null {
  const value = text.trim()
  if (value.startsWith("#")) return parseHex(value)
  const named = NAMED[value.toLowerCase()]
  if (named) return named
  const fn = /^([a-z-]+)\(([\s\S]*)\)$/i.exec(value)
  if (!fn) return null
  const args = fn[2]!
  if (/var\(|calc\(|env\(|attr\(|\bfrom\b|currentcolor/i.test(args)) return null
  switch (fn[1]!.toLowerCase()) {
    case "rgb":
    case "rgba":
      return parseRgb(args)
    case "hsl":
    case "hsla":
      return parseHsl(args)
    case "oklab":
      return parseLabLike("oklab", args)
    case "oklch":
      return parseLabLike("oklch", args)
    case "lab":
      return parseLabLike("lab", args)
    case "lch":
      return parseLabLike("lch", args)
    case "color":
      return parseColorFunction(args)
    case "color-mix":
      return parseColorMix(args)
    default:
      return null
  }
}

// ---------------------------------------------------------------------------

const COLOR_FUNCTION = /(?<![\w-])(color-mix|oklch|oklab|lab|lch|color|rgba?|hsla?)\(/.source

/** Legacy comma-separated `rgb()`/`hsl()` is already what every native parser reads. */
const isLegacySyntax = (name: string, args: string): boolean => /^(rgba?|hsla?)$/i.test(name) && args.includes(",")

function closingParen(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++
    else if (text[i] === ")" && --depth === 0) return i
  }
  return -1
}

/**
 * Replaces every statically resolvable modern colour function in a CSS value
 * with `#rrggbb` (opaque) or `rgba(r, g, b, a)`. Works on whole declaration
 * values (`0 1px 2px oklch(...)`, gradients, custom property values).
 * Functions that can't be resolved without the cascade (`var()`, `calc()`,
 * `currentcolor`, relative colours, unsupported spaces) are left as written;
 * colour functions nested inside them are still converted.
 */
export function convertModernColor(value: string): string {
  if (!/\(/.test(value)) return value
  let out = ""
  let last = 0
  const functions = new RegExp(COLOR_FUNCTION, "gi")
  let match: RegExpExecArray | null
  while ((match = functions.exec(value))) {
    const start = match.index
    const open = start + match[1]!.length
    const close = closingParen(value, open)
    if (close === -1) break
    const whole = value.slice(start, close + 1)
    const args = value.slice(open + 1, close)
    let replacement: string
    if (isLegacySyntax(match[1]!, args)) {
      replacement = whole
    } else {
      const parsed = parseColor(whole)
      replacement = parsed ? formatColor(parsed) : `${value.slice(start, open + 1)}${convertModernColor(args)})`
    }
    out += value.slice(last, start) + replacement
    last = close + 1
    functions.lastIndex = last
  }
  return last === 0 ? value : out + value.slice(last)
}
