/**
 * Native `<svg>` rendering for `MasonHost`.
 *
 * The SVG subtree (`<g>`, `<path>`, `<circle>`, ...) stays in MasonHost's
 * logical tree only; the host hands the outer `<svg>` element a plain
 * {@link SvgNode} snapshot of it, {@link buildSvgScene} flattens that into
 * absolute drawing commands in view coordinates, and the element draws them
 * with CAShapeLayers (iOS) or a Canvas overlay drawable (Android).
 */
import { Color, colorProperty, CSSType, Utils, type View as NSView } from "@nativescript/core"
import { Div } from "@triniwiz/nativescript-masonkit"
import {
  PATH_CLOSE,
  PATH_CUBIC,
  PATH_LINE,
  PATH_MOVE,
  PATH_QUAD,
  pathCommands
} from "@triniwiz/nativescript-masonkit/svg-path-commands.js"
import type { ElementConstructor, Extension, MasonNode } from "../MasonHost.ts"
import { makeAttrStore } from "./attrStore.ts"
import { convertModernColor } from "./color.ts"
import {
  type AndroidCanvasLike,
  type AndroidDrawableLike,
  type AndroidPaintLike,
  type AndroidPathLike,
  androidRuntime,
  type AndroidViewLike,
  apple,
  isAndroid,
  isApple,
  type UIViewLike
} from "./platform.ts"

/**
 * Tags whose geometry the scene builder draws (plus `a`, drawn as a group).
 *
 * @internal
 */
export const SVG_TAGS: ReadonlySet<string> = new Set([
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon"
])

/**
 * A logical SVG element: lower-case tag, raw attribute strings, element children.
 *
 * @internal
 */
export interface SvgNode {
  readonly tag: string
  readonly attrs: Readonly<Record<string, string>>
  readonly children: ReadonlyArray<SvgNode>
}

/** @internal */
export type SvgLineCap = "butt" | "round" | "square"
/** @internal */
export type SvgLineJoin = "miter" | "round" | "bevel"

/**
 * One drawable shape, already transformed into view coordinates (DIPs).
 *
 * @internal
 */
export interface SvgShape {
  /** Flat absolute commands: `PATH_MOVE x y`, `PATH_LINE x y`, `PATH_CUBIC x1 y1 x2 y2 x y`, `PATH_QUAD x1 y1 x y`, `PATH_CLOSE`. */
  readonly commands: ReadonlyArray<number>
  /** CSS colour, or `undefined` for no fill. */
  readonly fill: string | undefined
  readonly fillOpacity: number
  readonly fillRule: "nonzero" | "evenodd"
  /** CSS colour, or `undefined` for no stroke. */
  readonly stroke: string | undefined
  readonly strokeOpacity: number
  readonly strokeWidth: number
  readonly lineCap: SvgLineCap
  readonly lineJoin: SvgLineJoin
  readonly miterLimit: number
  readonly dashArray: ReadonlyArray<number> | undefined
  readonly dashOffset: number
  /** Group opacity for the whole shape (fill and stroke composited together). */
  readonly opacity: number
}

/** @internal */
export interface SvgScene {
  readonly width: number
  readonly height: number
  readonly shapes: ReadonlyArray<SvgShape>
}

export {
  /** @internal */
  PATH_CLOSE,
  /** @internal */
  PATH_CUBIC,
  /** @internal */
  PATH_LINE,
  /** @internal */
  PATH_MOVE,
  /** @internal */
  PATH_QUAD
}

/** @internal */
export type Matrix = readonly [number, number, number, number, number, number]

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5]
]

const translate = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y]

const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g

const numbers = (text: string | undefined): Array<number> =>
  text === undefined ? [] : (text.match(NUMBER) ?? []).map(Number)

const LENGTH = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|%|em|rem|pt|pc|mm|cm|in)?$/i

const UNIT_PX: Readonly<Record<string, number>> = {
  px: 1,
  em: 16,
  rem: 16,
  pt: 4 / 3,
  pc: 16,
  mm: 96 / 25.4,
  cm: 96 / 2.54,
  in: 96
}

/** An SVG length in user units; `%` resolves against `reference`. */
function length(text: string | undefined, reference: number): number | undefined {
  if (text === undefined) return undefined
  const m = LENGTH.exec(text.trim())
  if (!m) return undefined
  const n = Number(m[1])
  const unit = (m[2] ?? "px").toLowerCase()
  if (unit === "%") return (n / 100) * reference
  return n * (UNIT_PX[unit] ?? 1)
}

const DEG = Math.PI / 180

/**
 * Parses an SVG `transform` list into one matrix (left-most applies last).
 *
 * @internal
 */
export function parseTransform(text: string | undefined): Matrix {
  if (!text) return IDENTITY
  let m: Matrix = IDENTITY
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const args = numbers(match[2])
    let op: Matrix | undefined
    switch (match[1]!.toLowerCase()) {
      case "matrix":
        if (args.length >= 6) op = [args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, args[5]!]
        break
      case "translate":
        if (args.length >= 1) op = translate(args[0]!, args[1] ?? 0)
        break
      case "scale":
        if (args.length >= 1) op = [args[0]!, 0, 0, args[1] ?? args[0]!, 0, 0]
        break
      case "rotate": {
        if (args.length < 1) break
        const a = args[0]! * DEG
        const cos = Math.cos(a)
        const sin = Math.sin(a)
        const rotation: Matrix = [cos, sin, -sin, cos, 0, 0]
        if (args.length >= 3) {
          const cx = args[1]!
          const cy = args[2]!
          op = multiply(multiply(translate(cx, cy), rotation), translate(-cx, -cy))
        } else {
          op = rotation
        }
        break
      }
      case "skewx":
        if (args.length >= 1) op = [1, 0, Math.tan(args[0]! * DEG), 1, 0, 0]
        break
      case "skewy":
        if (args.length >= 1) op = [1, Math.tan(args[0]! * DEG), 0, 1, 0, 0]
        break
    }
    if (op) m = multiply(m, op)
  }
  return m
}

/** The viewBox -> viewport matrix per `preserveAspectRatio` (default `xMidYMid meet`). */
function viewBoxMatrix(
  viewBox: string | undefined,
  preserveAspectRatio: string | undefined,
  width: number,
  height: number
): Matrix | null | undefined {
  const vb = numbers(viewBox)
  if (vb.length < 4) return undefined
  const [minX, minY, vbWidth, vbHeight] = vb as [number, number, number, number]
  if (vbWidth <= 0 || vbHeight <= 0) return null
  let sx = width / vbWidth
  let sy = height / vbHeight
  const par = (preserveAspectRatio ?? "").trim().split(/\s+/)
  const align = par[0] && par[0] !== "defer" ? par[0] : (par[1] ?? "xMidYMid")
  if (align !== "none") {
    const slice = par.includes("slice")
    sx = sy = slice ? Math.max(sx, sy) : Math.min(sx, sy)
  }
  let tx = -minX * sx
  let ty = -minY * sy
  const lower = align.toLowerCase()
  if (lower !== "none") {
    const extraX = width - vbWidth * sx
    const extraY = height - vbHeight * sy
    if (lower.includes("xmid")) tx += extraX / 2
    else if (lower.includes("xmax")) tx += extraX
    if (lower.includes("ymid")) ty += extraY / 2
    else if (lower.includes("ymax")) ty += extraY
  }
  return [sx, 0, 0, sy, tx, ty]
}

/** Properties that inherit down the tree (SVG 2 presentation attributes). */
interface Inherited {
  readonly fill: string
  readonly fillOpacity: number
  readonly fillRule: "nonzero" | "evenodd"
  readonly stroke: string
  readonly strokeOpacity: number
  readonly strokeWidth: string
  readonly lineCap: SvgLineCap
  readonly lineJoin: SvgLineJoin
  readonly miterLimit: number
  readonly dashArray: string
  readonly dashOffset: string
  readonly color: string
  readonly visible: boolean
}

interface Context {
  readonly inherited: Inherited
  readonly matrix: Matrix
  readonly opacity: number
  /** Viewport size in user units, for percentage lengths. */
  readonly viewport: { readonly width: number; readonly height: number }
}

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1)

function opacityValue(text: string | undefined, fallback: number): number {
  if (text === undefined) return fallback
  const t = text.trim()
  if (t.endsWith("%")) {
    const n = Number(t.slice(0, -1))
    return Number.isFinite(n) ? clamp01(n / 100) : fallback
  }
  const n = Number(t)
  return Number.isFinite(n) ? clamp01(n) : fallback
}

/** Lower-cases attribute names and folds `style="fill: red"` declarations over them. */
function presentation(attrs: Readonly<Record<string, string>>): Map<string, string> {
  const out = new Map<string, string>()
  for (const key of Object.keys(attrs)) {
    const value = attrs[key]
    if (typeof value === "string") out.set(key.toLowerCase(), value)
  }
  const style = out.get("style")
  if (style) {
    for (const decl of style.split(";")) {
      const colon = decl.indexOf(":")
      if (colon <= 0) continue
      const prop = decl.slice(0, colon).trim().toLowerCase()
      const value = decl.slice(colon + 1).replace(/!important/i, "").trim()
      if (prop && value) out.set(prop, value)
    }
  }
  return out
}

function inherit(parent: Inherited, p: Map<string, string>): Inherited {
  const pick = (name: string, current: string): string => {
    const v = p.get(name)?.trim()
    return v === undefined || v === "" || v === "inherit" ? current : v
  }
  const enumOf = <T extends string>(name: string, current: T, allowed: ReadonlyArray<T>): T => {
    const v = p.get(name)?.trim().toLowerCase() as T | undefined
    return v !== undefined && allowed.includes(v) ? v : current
  }
  const visibility = p.get("visibility")?.trim().toLowerCase()
  const miter = Number(p.get("stroke-miterlimit"))
  return {
    fill: pick("fill", parent.fill),
    fillOpacity: opacityValue(p.get("fill-opacity"), parent.fillOpacity),
    fillRule: enumOf("fill-rule", parent.fillRule, ["nonzero", "evenodd"]),
    stroke: pick("stroke", parent.stroke),
    strokeOpacity: opacityValue(p.get("stroke-opacity"), parent.strokeOpacity),
    strokeWidth: pick("stroke-width", parent.strokeWidth),
    lineCap: enumOf("stroke-linecap", parent.lineCap, ["butt", "round", "square"]),
    lineJoin: enumOf("stroke-linejoin", parent.lineJoin, ["miter", "round", "bevel"]),
    miterLimit: Number.isFinite(miter) && miter >= 1 ? miter : parent.miterLimit,
    dashArray: pick("stroke-dasharray", parent.dashArray),
    dashOffset: pick("stroke-dashoffset", parent.dashOffset),
    color: pick("color", parent.color),
    visible: visibility === "hidden" || visibility === "collapse"
      ? false
      : visibility === "visible"
      ? true
      : parent.visible
  }
}

/** An SVG paint as a CSS colour or `currentColor`, or `undefined` for no paint. */
function paintValue(paint: string): string | undefined {
  let value = paint.trim()
  if (value.toLowerCase().startsWith("url(")) {
    // Paint servers (gradients, patterns) are not drawn; use the fallback colour if any.
    const close = value.indexOf(")")
    value = close < 0 ? "" : value.slice(close + 1).trim()
    if (!value) return undefined
  }
  const lower = value.toLowerCase()
  return lower === "none" || lower === "transparent" || lower === "" ? undefined : value
}

const isCurrentColor = (value: string | undefined): boolean => value?.toLowerCase() === "currentcolor"

/** Resolves an SVG paint to a CSS colour, or `undefined` for no paint. */
function resolvePaint(paint: string, color: string): string | undefined {
  const value = paintValue(paint)
  if (!isCurrentColor(value)) return value
  const current = paintValue(color)
  return isCurrentColor(current) ? "black" : current
}

const KAPPA = 0.5522847498307936

function ellipseCommands(cx: number, cy: number, rx: number, ry: number): Array<number> {
  const kx = KAPPA * rx
  const ky = KAPPA * ry
  // dprint-ignore
  return [
    PATH_MOVE, cx + rx, cy,
    PATH_CUBIC, cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry,
    PATH_CUBIC, cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy,
    PATH_CUBIC, cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry,
    PATH_CUBIC, cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy,
    PATH_CLOSE,
  ];
}

function rectCommands(x: number, y: number, w: number, h: number, rx: number, ry: number): Array<number> {
  if (rx <= 0 || ry <= 0) {
    return [PATH_MOVE, x, y, PATH_LINE, x + w, y, PATH_LINE, x + w, y + h, PATH_LINE, x, y + h, PATH_CLOSE]
  }
  const kx = KAPPA * rx
  const ky = KAPPA * ry
  const r = x + w
  const b = y + h
  // dprint-ignore
  return [
    PATH_MOVE, x + rx, y,
    PATH_LINE, r - rx, y,
    PATH_CUBIC, r - rx + kx, y, r, y + ry - ky, r, y + ry,
    PATH_LINE, r, b - ry,
    PATH_CUBIC, r, b - ry + ky, r - rx + kx, b, r - rx, b,
    PATH_LINE, x + rx, b,
    PATH_CUBIC, x + rx - kx, b, x, b - ry + ky, x, b - ry,
    PATH_LINE, x, y + ry,
    PATH_CUBIC, x, y + ry - ky, x + rx - kx, y, x + rx, y,
    PATH_CLOSE,
  ];
}

function pointsCommands(text: string | undefined, close: boolean): Array<number> {
  const pts = numbers(text)
  const count = Math.floor(pts.length / 2)
  if (count < 2) return []
  const out: Array<number> = [PATH_MOVE, pts[0]!, pts[1]!]
  for (let i = 1; i < count; i++) out.push(PATH_LINE, pts[i * 2]!, pts[i * 2 + 1]!)
  if (close) out.push(PATH_CLOSE)
  return out
}

/**
 * The element's geometry in its own user space, or empty when it has none.
 *
 * @internal
 */
export function shapeCommands(
  tag: string,
  p: ReadonlyMap<string, string>,
  viewport: { readonly width: number; readonly height: number }
): Array<number> {
  const w = viewport.width
  const h = viewport.height
  const diag = Math.sqrt((w * w + h * h) / 2)
  switch (tag) {
    case "path": {
      const d = p.get("d")
      return d ? pathCommands(d) : []
    }
    case "circle": {
      const r = length(p.get("r"), diag) ?? 0
      if (r <= 0) return []
      return ellipseCommands(length(p.get("cx"), w) ?? 0, length(p.get("cy"), h) ?? 0, r, r)
    }
    case "ellipse": {
      let rx = length(p.get("rx"), w)
      let ry = length(p.get("ry"), h)
      rx ??= ry
      ry ??= rx
      if (rx === undefined || ry === undefined || rx <= 0 || ry <= 0) return []
      return ellipseCommands(length(p.get("cx"), w) ?? 0, length(p.get("cy"), h) ?? 0, rx, ry)
    }
    case "rect": {
      const rw = length(p.get("width"), w) ?? 0
      const rh = length(p.get("height"), h) ?? 0
      if (rw <= 0 || rh <= 0) return []
      let rx = length(p.get("rx"), w)
      let ry = length(p.get("ry"), h)
      rx ??= ry
      ry ??= rx
      return rectCommands(
        length(p.get("x"), w) ?? 0,
        length(p.get("y"), h) ?? 0,
        rw,
        rh,
        Math.min(Math.max(rx ?? 0, 0), rw / 2),
        Math.min(Math.max(ry ?? 0, 0), rh / 2)
      )
    }
    case "line":
      // dprint-ignore
      return [
        PATH_MOVE, length(p.get('x1'), w) ?? 0, length(p.get('y1'), h) ?? 0,
        PATH_LINE, length(p.get('x2'), w) ?? 0, length(p.get('y2'), h) ?? 0,
      ];
    case "polyline":
      return pointsCommands(p.get("points"), false)
    case "polygon":
      return pointsCommands(p.get("points"), true)
    default:
      return []
  }
}

function transformCommands(commands: ReadonlyArray<number>, m: Matrix): Array<number> {
  const out: Array<number> = []
  for (let i = 0; i < commands.length;) {
    const op = commands[i++]!
    out.push(op)
    const pairs = op === PATH_CUBIC ? 3 : op === PATH_QUAD ? 2 : op === PATH_CLOSE ? 0 : 1
    for (let k = 0; k < pairs; k++) {
      const x = commands[i++]!
      const y = commands[i++]!
      out.push(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
    }
  }
  return out
}

const ROOT_INHERITED: Inherited = {
  fill: "black",
  fillOpacity: 1,
  fillRule: "nonzero",
  stroke: "none",
  strokeOpacity: 1,
  strokeWidth: "1",
  lineCap: "butt",
  lineJoin: "miter",
  miterLimit: 4,
  dashArray: "none",
  dashOffset: "0",
  color: "currentColor",
  visible: true
}

const CONTAINER_TAGS: ReadonlySet<string> = new Set(["g", "a", "svg"])

function visit(node: SvgNode, ctx: Context, out: Array<SvgShape>, isRoot: boolean): void {
  const tag = node.tag.toLowerCase()
  const p = presentation(node.attrs)
  if (p.get("display")?.trim().toLowerCase() === "none") return
  const inherited = inherit(ctx.inherited, p)

  if (tag === "svg" && !isRoot) {
    const vw = ctx.viewport.width
    const vh = ctx.viewport.height
    const width = length(p.get("width"), vw) ?? vw
    const height = length(p.get("height"), vh) ?? vh
    if (width <= 0 || height <= 0) return
    const vbm = viewBoxMatrix(p.get("viewbox"), p.get("preserveaspectratio"), width, height)
    if (vbm === null) return
    const vb = numbers(p.get("viewbox"))
    const inner: Context = {
      inherited,
      matrix: multiply(
        multiply(ctx.matrix, translate(length(p.get("x"), vw) ?? 0, length(p.get("y"), vh) ?? 0)),
        vbm ?? IDENTITY
      ),
      opacity: ctx.opacity * opacityValue(p.get("opacity"), 1),
      viewport: vbm ? { width: vb[2]!, height: vb[3]! } : { width, height }
    }
    for (const child of node.children) visit(child, inner, out, false)
    return
  }

  // The outer <svg> is a CSS box: its opacity and transform belong to the view.
  const matrix = isRoot ? ctx.matrix : multiply(ctx.matrix, parseTransform(p.get("transform")))
  const opacity = isRoot ? ctx.opacity : ctx.opacity * opacityValue(p.get("opacity"), 1)

  if (CONTAINER_TAGS.has(tag)) {
    const inner: Context = { inherited, matrix, opacity, viewport: ctx.viewport }
    for (const child of node.children) visit(child, inner, out, false)
    return
  }

  if (!SVG_TAGS.has(tag) || !inherited.visible || opacity <= 0) return
  const local = shapeCommands(tag, p, ctx.viewport)
  if (local.length === 0) return

  const vw = ctx.viewport.width
  const vh = ctx.viewport.height
  const diag = Math.sqrt((vw * vw + vh * vh) / 2)
  const scale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]))
  const fill = tag === "line" ? undefined : resolvePaint(inherited.fill, inherited.color)
  const strokeWidth = (length(inherited.strokeWidth, diag) ?? 1) * scale
  const stroke = strokeWidth > 0 ? resolvePaint(inherited.stroke, inherited.color) : undefined
  if (fill === undefined && stroke === undefined) return

  const dashes = inherited.dashArray.trim().toLowerCase() === "none" ? [] : numbers(inherited.dashArray)
  const validDashes = dashes.length > 0 && dashes.every((d) => d >= 0) && dashes.some((d) => d > 0)
  const dashArray = validDashes
    ? (dashes.length % 2 === 1 ? [...dashes, ...dashes] : dashes).map((d) => d * scale)
    : undefined

  out.push({
    commands: transformCommands(local, matrix),
    fill,
    fillOpacity: inherited.fillOpacity,
    fillRule: inherited.fillRule,
    stroke,
    strokeOpacity: inherited.strokeOpacity,
    strokeWidth: stroke === undefined ? 0 : strokeWidth,
    lineCap: inherited.lineCap,
    lineJoin: inherited.lineJoin,
    miterLimit: inherited.miterLimit,
    dashArray,
    dashOffset: (length(inherited.dashOffset, diag) ?? 0) * scale,
    opacity
  })
}

/**
 * Flattens an `<svg>` subtree into shapes in view coordinates for a view of
 * `box` size (DIPs). `currentColor` is the CSS `color` the `<svg>` element
 * inherits (defaults to black).
 *
 * @internal
 */
export function buildSvgScene(
  root: SvgNode,
  box: { readonly width: number; readonly height: number },
  currentColor: string | undefined
): SvgScene {
  const shapes: Array<SvgShape> = []
  const empty: SvgScene = { width: box.width, height: box.height, shapes }
  if (!(box.width > 0) || !(box.height > 0)) return empty
  const p = presentation(root.attrs)
  const vbm = viewBoxMatrix(p.get("viewbox"), p.get("preserveaspectratio"), box.width, box.height)
  if (vbm === null) return empty
  const vb = numbers(p.get("viewbox"))
  visit(
    root,
    {
      inherited: { ...ROOT_INHERITED, color: currentColor?.trim() || "black" },
      matrix: vbm ?? IDENTITY,
      opacity: 1,
      viewport: vbm ? { width: vb[2]!, height: vb[3]! } : box
    },
    shapes,
    true
  )
  return empty
}

/** @internal */
export interface SvgTreeAccess<N> {
  /** Lower-case tag name; `undefined` or `#…` (text, containers) are skipped. */
  readonly tagOf: (node: N) => string | undefined
  readonly attrsOf: (node: N) => Readonly<Record<string, string>>
  readonly childrenOf: (node: N) => ReadonlyArray<N>
}

/**
 * Snapshots a host's logical subtree rooted at an `<svg>` element as an {@link SvgNode}.
 *
 * @internal
 */
export function collectSvgTree<N>(root: N, access: SvgTreeAccess<N>): SvgNode {
  const walk = (node: N, tag: string): SvgNode => {
    const children: Array<SvgNode> = []
    for (const child of access.childrenOf(node)) {
      const childTag = access.tagOf(child)
      if (childTag === undefined || childTag.startsWith("#")) continue
      children.push(walk(child, childTag))
    }
    return { tag, attrs: access.attrsOf(node), children }
  }
  return walk(root, access.tagOf(root) ?? "svg")
}

/** @internal */
export interface SvgElementView extends NSView {
  /** Replaces the logical subtree this element draws. */
  setSvgTree(root: SvgNode): void
}

/**
 * Pushes the current logical subtree to an element created by {@link createSvgElementClass}.
 *
 * @internal
 */
export function setSvgTree(view: NSView, root: SvgNode): void {
  ;(view as Partial<SvgElementView>).setSvgTree?.(root)
}

interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

function cssOfColor(value: unknown): string | undefined {
  if (typeof value === "string") return value
  const c = value as Partial<Rgba> | null | undefined
  if (!c || typeof c.r !== "number" || typeof c.g !== "number" || typeof c.b !== "number") return undefined
  const a = typeof c.a === "number" ? c.a / 255 : 1
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`
}

const colorCache = new Map<string, Rgba | null>()

function rgbaOf(css: string): Rgba | null {
  let cached = colorCache.get(css)
  if (cached !== undefined) return cached
  const normalized = convertModernColor(css)
  try {
    cached = Color.isValid(normalized) ? new Color(normalized) : null
  } catch {
    cached = null
  }
  if (colorCache.size > 256) colorCache.clear()
  colorCache.set(css, cached)
  return cached
}

// UIViewAutoresizing.FlexibleWidth | FlexibleHeight
const IOS_FLEXIBLE_SIZE = 2 | 16

interface HostOwner {
  _svgHostLayout(): void
}

type SvgHostView = UIViewLike & { owner?: WeakRef<HostOwner> | undefined }

let SvgHostViewClass: (new() => SvgHostView) | undefined

/** A plain UIView that reports size changes, so drawing follows Mason's native layout passes too. */
function svgHostViewClass(): new() => SvgHostView {
  const { UIView } = apple()
  SvgHostViewClass ??= UIView.extend({
    layoutSubviews(this: SvgHostView) {
      UIView.prototype.layoutSubviews.call(this)
      this.owner?.deref()?._svgHostLayout()
    }
  }) as new() => SvgHostView
  return SvgHostViewClass
}

function iosColor(css: string | undefined, opacity: number): unknown {
  if (css === undefined) return null
  const c = rgbaOf(css)
  if (!c) return null
  return apple().UIColor.colorWithRedGreenBlueAlpha(c.r / 255, c.g / 255, c.b / 255, (c.a / 255) * opacity).CGColor
}

const IOS_CAPS = {
  butt: "kCALineCapButt",
  round: "kCALineCapRound",
  square: "kCALineCapSquare"
} as const satisfies Readonly<Record<SvgLineCap, string>>

const IOS_JOINS = {
  miter: "kCALineJoinMiter",
  round: "kCALineJoinRound",
  bevel: "kCALineJoinBevel"
} as const satisfies Readonly<Record<SvgLineJoin, string>>

function iosPath(commands: ReadonlyArray<number>): unknown {
  const { UIBezierPath, CGPointMake } = apple()
  const path = UIBezierPath.bezierPath()
  let open = false
  for (let i = 0; i < commands.length;) {
    const op = commands[i++]
    if (op === PATH_MOVE) {
      path.moveToPoint(CGPointMake(commands[i++]!, commands[i++]!))
      open = true
    } else if (!open) {
      break
    } else if (op === PATH_LINE) {
      path.addLineToPoint(CGPointMake(commands[i++]!, commands[i++]!))
    } else if (op === PATH_CUBIC) {
      const c1 = CGPointMake(commands[i++]!, commands[i++]!)
      const c2 = CGPointMake(commands[i++]!, commands[i++]!)
      path.addCurveToPointControlPoint1ControlPoint2(CGPointMake(commands[i++]!, commands[i++]!), c1, c2)
    } else if (op === PATH_QUAD) {
      const c = CGPointMake(commands[i++]!, commands[i++]!)
      path.addQuadCurveToPointControlPoint(CGPointMake(commands[i++]!, commands[i++]!), c)
    } else if (op === PATH_CLOSE) {
      path.closePath()
    } else {
      break
    }
  }
  return path.CGPath
}

function renderIOS(host: UIViewLike, scene: SvgScene): void {
  const ui = apple()
  const layer = host.layer
  ui.CATransaction.begin()
  ui.CATransaction.setDisableActions(true)
  try {
    const old = layer.sublayers
    if (old) {
      for (let i = old.count - 1; i >= 0; i--) old.objectAtIndex(i).removeFromSuperlayer()
    }
    const scale = host.traitCollection?.displayScale || 2
    for (const shape of scene.shapes) {
      const shapeLayer = ui.CAShapeLayer.layer()
      shapeLayer.frame = host.bounds
      shapeLayer.contentsScale = scale
      shapeLayer.path = iosPath(shape.commands)
      shapeLayer.fillColor = iosColor(shape.fill, shape.fillOpacity)
      shapeLayer.fillRule = shape.fillRule === "evenodd" ? ui.kCAFillRuleEvenOdd : ui.kCAFillRuleNonZero
      shapeLayer.strokeColor = iosColor(shape.stroke, shape.strokeOpacity)
      shapeLayer.lineWidth = shape.strokeWidth
      shapeLayer.lineCap = ui[IOS_CAPS[shape.lineCap]]
      shapeLayer.lineJoin = ui[IOS_JOINS[shape.lineJoin]]
      shapeLayer.miterLimit = shape.miterLimit
      if (shape.dashArray) {
        const pattern = ui.NSMutableArray.array()
        for (const n of shape.dashArray) pattern.addObject(ui.NSNumber.numberWithDouble(n))
        shapeLayer.lineDashPattern = pattern
        shapeLayer.lineDashPhase = shape.dashOffset
      }
      shapeLayer.opacity = shape.opacity
      layer.addSublayer(shapeLayer)
    }
  } finally {
    ui.CATransaction.commit()
  }
}

interface AndroidOp {
  readonly path: AndroidPathLike
  readonly fill: AndroidPaintLike | undefined
  readonly stroke: AndroidPaintLike | undefined
  readonly alpha: number
}

function androidPaint(css: string, opacity: number, stroke: SvgShape | undefined): AndroidPaintLike | undefined {
  const c = rgbaOf(css)
  if (!c) return undefined
  const { Array: JavaArray, android } = androidRuntime()
  const { Paint } = android.graphics
  const paint = new Paint()
  paint.setAntiAlias(true)
  paint.setColor(android.graphics.Color.argb(Math.round(c.a * opacity), c.r, c.g, c.b))
  if (!stroke) {
    paint.setStyle(Paint.Style.FILL)
    return paint
  }
  paint.setStyle(Paint.Style.STROKE)
  paint.setStrokeWidth(stroke.strokeWidth)
  paint.setStrokeMiter(stroke.miterLimit)
  paint.setStrokeCap(
    stroke.lineCap === "round" ? Paint.Cap.ROUND : stroke.lineCap === "square" ? Paint.Cap.SQUARE : Paint.Cap.BUTT
  )
  paint.setStrokeJoin(
    stroke.lineJoin === "round" ? Paint.Join.ROUND : stroke.lineJoin === "bevel" ? Paint.Join.BEVEL : Paint.Join.MITER
  )
  if (stroke.dashArray) {
    const intervals = JavaArray.create("float", stroke.dashArray.length)
    stroke.dashArray.forEach((d, i) => (intervals[i] = d))
    paint.setPathEffect(new android.graphics.DashPathEffect(intervals, stroke.dashOffset))
  }
  return paint
}

function androidOps(scene: SvgScene): Array<AndroidOp> {
  const { Path } = androidRuntime().android.graphics
  const ops: Array<AndroidOp> = []
  for (const shape of scene.shapes) {
    const path = new Path()
    const c = shape.commands
    for (let i = 0; i < c.length;) {
      const op = c[i++]
      if (op === PATH_MOVE) path.moveTo(c[i++]!, c[i++]!)
      else if (op === PATH_LINE) path.lineTo(c[i++]!, c[i++]!)
      else if (op === PATH_CUBIC) path.cubicTo(c[i++]!, c[i++]!, c[i++]!, c[i++]!, c[i++]!, c[i++]!)
      else if (op === PATH_QUAD) path.quadTo(c[i++]!, c[i++]!, c[i++]!, c[i++]!)
      else if (op === PATH_CLOSE) path.close()
      else break
    }
    path.setFillType(shape.fillRule === "evenodd" ? Path.FillType.EVEN_ODD : Path.FillType.WINDING)
    ops.push({
      path,
      fill: shape.fill === undefined ? undefined : androidPaint(shape.fill, shape.fillOpacity, undefined),
      stroke: shape.stroke === undefined ? undefined : androidPaint(shape.stroke, shape.strokeOpacity, shape),
      alpha: Math.round(shape.opacity * 255)
    })
  }
  return ops
}

interface DrawableOwner {
  _svgAndroidDraw(canvas: AndroidCanvasLike, width: number, height: number): void
}

type SvgDrawable = AndroidDrawableLike & { owner?: WeakRef<DrawableOwner> | undefined }

let SvgDrawableClass: (new() => SvgDrawable) | undefined

function svgDrawableClass(): new() => SvgDrawable {
  const { android } = androidRuntime()
  SvgDrawableClass ??= android.graphics.drawable.Drawable.extend({
    draw(this: SvgDrawable, canvas: AndroidCanvasLike) {
      const bounds = this.getBounds()
      this.owner?.deref()?._svgAndroidDraw(canvas, bounds.width(), bounds.height())
    },
    setAlpha() {},
    setColorFilter() {},
    getOpacity() {
      return android.graphics.PixelFormat.TRANSLUCENT
    }
  }) as new() => SvgDrawable
  return SvgDrawableClass
}

const PRESENTATIONAL_LENGTH = /^\s*(\d+(?:\.\d+)?|\.\d+)\s*(px|%)?\s*$/i

/** `width`/`height` attribute -> a CSS-tier style value (DIP number or percent string). */
function presentationalLength(value: string | null | undefined): number | string | undefined {
  if (value == null) return undefined
  const m = PRESENTATIONAL_LENGTH.exec(value)
  if (!m) return undefined
  return m[2] === "%" ? `${m[1]}%` : Number(m[1])
}

interface SvgInternals {
  nativeViewProtected?: unknown
  initNativeView(): void
  disposeNativeView(): void
}

let SvgElementClass: ElementConstructor | undefined

/**
 * `@CSSType("svg")` MasonKit block that draws its {@link SvgNode} tree
 * natively. `width` / `height` attributes size it at stylesheet precedence,
 * so CSS (such as `w-5`) still overrides them as in a browser.
 *
 * @internal
 */
export function createSvgElementClass(): ElementConstructor {
  if (SvgElementClass) return SvgElementClass

  const Base = Div as unknown as new() => NSView & SvgInternals

  class MasonSvgElement extends Base implements HostOwner, DrawableOwner {
    _svgTree: SvgNode | undefined
    _svgDirty = true
    _svgDrawnWidth = -1
    _svgDrawnHeight = -1
    _svgHost: SvgHostView | undefined
    _svgDrawable: SvgDrawable | undefined
    _svgLayoutListener: unknown
    _svgOps: Array<AndroidOp> | undefined
    _svgPresentational: { width?: unknown; height?: unknown; noShrink?: boolean } = {}

    _svgStyle(): Record<string, unknown> {
      return this.style as unknown as Record<string, unknown>
    }

    setSvgTree(root: SvgNode): void {
      this._svgTree = root
      this._svgInvalidate()
    }

    _svgCurrentColor(): string | undefined {
      try {
        return cssOfColor(this._svgStyle()["color"])
      } catch {
        return undefined
      }
    }

    _svgInvalidate(): void {
      this._svgDirty = true
      if (isApple()) this._svgHost?.setNeedsLayout()
      else if (isAndroid()) this._svgDrawable?.invalidateSelf()
    }

    override initNativeView(): void {
      super.initNativeView()
      try {
        if (isApple()) this._svgAttachIOS()
        else if (isAndroid()) this._svgAttachAndroid()
      } catch {
        // Drawing is best-effort; the element still lays out as a box.
      }
    }

    override disposeNativeView(): void {
      try {
        if (isApple()) {
          this._svgHost?.removeFromSuperview()
          if (this._svgHost) this._svgHost.owner = undefined
          this._svgHost = undefined
        } else if (isAndroid()) {
          const native = this.nativeViewProtected as AndroidViewLike | undefined
          if (native && this._svgDrawable) native.getOverlay().remove(this._svgDrawable)
          if (native && this._svgLayoutListener) native.removeOnLayoutChangeListener(this._svgLayoutListener)
          if (this._svgDrawable) this._svgDrawable.owner = undefined
          this._svgDrawable = undefined
          this._svgLayoutListener = undefined
          this._svgOps = undefined
        }
      } catch {
        // Native view already gone.
      }
      this._svgDrawnWidth = this._svgDrawnHeight = -1
      this._svgDirty = true
      super.disposeNativeView()
    }

    _svgAttachIOS(): void {
      const native = this.nativeViewProtected as UIViewLike | undefined
      if (!native || this._svgHost) return
      const host = new (svgHostViewClass())()
      host.frame = native.bounds
      host.autoresizingMask = IOS_FLEXIBLE_SIZE
      host.userInteractionEnabled = false
      host.clipsToBounds = true
      host.backgroundColor = apple().UIColor.clearColor
      host.owner = new WeakRef<HostOwner>(this)
      // MasonUIView doesn't autoresize subviews; this element has no Mason
      // children, so the host is the only subview it resizes.
      native.autoresizesSubviews = true
      native.addSubview(host)
      this._svgHost = host
      host.setNeedsLayout()
    }

    _svgHostLayout(): void {
      const host = this._svgHost
      if (!host || !this._svgTree) return
      const bounds = host.superview?.bounds
      if (bounds && !apple().CGRectEqualToRect(host.frame, bounds)) host.frame = bounds
      const { width, height } = host.bounds.size
      if (!this._svgDirty && width === this._svgDrawnWidth && height === this._svgDrawnHeight) return
      this._svgDirty = false
      this._svgDrawnWidth = width
      this._svgDrawnHeight = height
      try {
        renderIOS(host, buildSvgScene(this._svgTree, { width, height }, this._svgCurrentColor()))
      } catch {
        // Leave the previous drawing in place.
      }
    }

    _svgAttachAndroid(): void {
      const native = this.nativeViewProtected as AndroidViewLike | undefined
      if (!native || this._svgDrawable) return
      const { android } = androidRuntime()
      const drawable = new (svgDrawableClass())()
      drawable.owner = new WeakRef<DrawableOwner>(this)
      drawable.setBounds(0, 0, native.getWidth(), native.getHeight())
      native.getOverlay().add(drawable)
      const listener = new android.view.View.OnLayoutChangeListener({
        onLayoutChange(_v, left, top, right, bottom) {
          drawable.setBounds(0, 0, right - left, bottom - top)
          drawable.invalidateSelf()
        }
      })
      native.addOnLayoutChangeListener(listener)
      this._svgDrawable = drawable
      this._svgLayoutListener = listener
    }

    _svgAndroidDraw(canvas: AndroidCanvasLike, width: number, height: number): void {
      if (!this._svgTree || width <= 0 || height <= 0) return
      const density = Utils.layout.getDisplayDensity() || 1
      const w = width / density
      const h = height / density
      if (this._svgDirty || !this._svgOps || w !== this._svgDrawnWidth || h !== this._svgDrawnHeight) {
        this._svgDirty = false
        this._svgDrawnWidth = w
        this._svgDrawnHeight = h
        try {
          this._svgOps = androidOps(buildSvgScene(this._svgTree, { width: w, height: h }, this._svgCurrentColor()))
        } catch {
          this._svgOps = []
        }
      }
      const saved = canvas.save()
      try {
        canvas.clipRect(0, 0, width, height)
        canvas.scale(density, density)
        for (const op of this._svgOps) {
          const layer = op.alpha < 255 ? canvas.saveLayerAlpha(0, 0, w, h, op.alpha) : -1
          if (op.fill) canvas.drawPath(op.path, op.fill)
          if (op.stroke) canvas.drawPath(op.path, op.stroke)
          if (layer >= 0) canvas.restoreToCount(layer)
        }
      } finally {
        canvas.restoreToCount(saved)
      }
    }

    /** Applies a `width`/`height` attribute unless a stylesheet or inline style already sizes that axis. */
    _svgSetPresentationalSize(prop: "width" | "height", value: string | null | undefined): void {
      const style = this._svgStyle()
      const mine = this._svgPresentational[prop]
      const current = style[prop]
      const ownedByAttribute = mine !== undefined && current === mine
      const unsized = current === undefined || current === "auto"
      if (!ownedByAttribute && !unsized) return
      const next = presentationalLength(value)
      try {
        if (next === undefined) {
          if (ownedByAttribute) style[`css:${prop}`] = "unset"
          delete this._svgPresentational[prop]
        } else {
          style[`css:${prop}`] = next
          this._svgPresentational[prop] = style[prop]
        }
        // An <svg> sized by attributes keeps that size in a flex row, as a
        // replaced element's automatic minimum size does in a browser.
        const fixed = typeof next === "number"
        if (prop === "width" && fixed !== (this._svgPresentational.noShrink === true)) {
          style["css:flex-shrink"] = fixed ? 0 : "unset"
          this._svgPresentational.noShrink = fixed
        }
      } catch {
        // Unsupported value for this platform's style.
      }
    }
  }

  const proto = MasonSvgElement.prototype as unknown as Record<PropertyKey, unknown>

  // `view.width = "24"` from the host's attribute path is a presentational
  // hint; numeric/Length writes from code keep NativeScript's local semantics.
  for (const prop of ["width", "height"] as const) {
    let owner: object | null = Object.getPrototypeOf(proto) as object | null
    let descriptor: PropertyDescriptor | undefined
    while (owner && !(descriptor = Object.getOwnPropertyDescriptor(owner, prop))) {
      owner = Object.getPrototypeOf(owner) as object | null
    }
    const base = descriptor
    Object.defineProperty(proto, prop, {
      configurable: true,
      enumerable: base?.enumerable ?? true,
      get(this: MasonSvgElement) {
        return base?.get ? base.get.call(this) : this._svgStyle()[prop]
      },
      set(this: MasonSvgElement, value: unknown) {
        if (value == null || typeof value === "string") {
          this._svgSetPresentationalSize(prop, value as string | null | undefined)
        } else if (base?.set) {
          base.set.call(this, value)
        } else {
          this._svgStyle()[prop] = value
        }
      }
    })
  }

  const setColorNative = (colorProperty as { setNative?: symbol } | undefined)?.setNative
  if (setColorNative) {
    const inherited = (Object.getPrototypeOf(proto) as Record<PropertyKey, unknown>)[setColorNative] as
      | ((this: unknown, value: unknown) => void)
      | undefined
    Object.defineProperty(proto, setColorNative, {
      configurable: true,
      writable: true,
      value(this: MasonSvgElement, value: unknown) {
        inherited?.call(this, value)
        this._svgInvalidate()
      }
    })
  }

  CSSType("svg")(MasonSvgElement)
  SvgElementClass = MasonSvgElement as unknown as ElementConstructor
  return SvgElementClass
}

/**
 * `<svg>` for `MasonHost`. The subtree stays in the logical tree; the
 * outermost `<svg>` redraws from it at commit.
 *
 * @internal
 */
export function svgExtension(): Extension {
  return {
    elements: () => ({ svg: createSvgElementClass() }),
    make: (host) => {
      const attrs = makeAttrStore()
      const dirty = new Set<NSView>()
      const isSvg = (node: MasonNode | undefined): node is NSView => host.isElement(node) && host.tagOf(node) === "svg"
      const insideSvg = (node: MasonNode): boolean => {
        for (let cur = host.parentOf(node); cur !== undefined; cur = host.parentOf(cur)) {
          if (isSvg(cur)) return true
        }
        return false
      }
      const markOutermost = (node: MasonNode): void => {
        let svg: NSView | undefined
        for (let cur: MasonNode | undefined = node; cur !== undefined; cur = host.parentOf(cur)) {
          if (isSvg(cur)) svg = cur
        }
        if (svg !== undefined) dirty.add(svg)
      }
      return {
        ownsChildren: (tag) => SVG_TAGS.has(tag),
        setAttr: (view, tag, name, value) => {
          if (!SVG_TAGS.has(tag) && !insideSvg(view)) return false
          attrs.set(view, name, value)
          markOutermost(view)
          return tag !== "svg"
        },
        inserted: markOutermost,
        childrenChanged: markOutermost,
        removed: (view) => {
          dirty.delete(view)
        },
        commit: () => {
          for (const svg of dirty) {
            if (insideSvg(svg)) continue
            setSvgTree(
              svg,
              collectSvgTree<MasonNode>(svg, {
                tagOf: host.tagOf,
                attrsOf: attrs.get,
                childrenOf: host.childrenOf
              })
            )
          }
          dirty.clear()
        },
        dispose: () => {
          dirty.clear()
        }
      }
    }
  }
}
