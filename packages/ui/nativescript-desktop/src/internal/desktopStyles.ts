/**
 * The style resolver the desktop hosts share: tag defaults, a fixed set of
 * Tailwind-style utility classes and shadcn-style color tokens, then a subset
 * of inline `style` declarations, resolved to a flat box style in monochrome
 * light and dark palettes.
 */

/** @internal */
export interface RgbaColor {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

/** @internal */
export interface ComputedBoxStyle {
  display: "flex" | "grid" | "block" | "none"
  flexDirection: "column" | "row"
  gridCols: number
  alignItems: "stretch" | "center" | "flex-start" | "flex-end"
  justifyContent: "flex-start" | "center" | "flex-end" | "space-between"
  flexGrow: number
  gap: number
  padTop: number
  padRight: number
  padBottom: number
  padLeft: number
  marginTop: number
  marginBottom: number
  width?: number | undefined
  height?: number | undefined
  fullWidth: boolean
  backgroundColor?: RgbaColor | undefined
  borderColor?: RgbaColor | undefined
  borderWidth: number
  borderRadius: number
  color: RgbaColor
  fontSize: number
  fontWeight: "regular" | "medium" | "semibold" | "bold"
  textAlign: "left" | "center" | "right"
  strikethrough: boolean
}

/** @internal */
export const hex = (code: string, alpha = 1): RgbaColor => {
  const n = Number.parseInt(code.replace("#", ""), 16)
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
    a: alpha
  }
}

/** @internal */
export interface ThemePalette {
  readonly background: RgbaColor
  readonly foreground: RgbaColor
  readonly card: RgbaColor
  readonly primary: RgbaColor
  readonly primaryForeground: RgbaColor
  readonly secondary: RgbaColor
  readonly secondaryForeground: RgbaColor
  readonly mutedForeground: RgbaColor
  readonly border: RgbaColor
}

/** @internal */
export const lightPalette: ThemePalette = {
  background: hex("#ffffff"),
  foreground: hex("#09090b"),
  card: hex("#fafafa"),
  primary: hex("#09090b"),
  primaryForeground: hex("#ffffff"),
  secondary: hex("#f4f4f5"),
  secondaryForeground: hex("#18181b"),
  mutedForeground: hex("#71717a"),
  border: hex("#e4e4e7")
}

/** @internal */
export const darkPalette: ThemePalette = {
  background: hex("#000000"),
  foreground: hex("#fafafa"),
  card: hex("#0c0c0e"),
  primary: hex("#fafafa"),
  primaryForeground: hex("#09090b"),
  secondary: hex("#18181b"),
  secondaryForeground: hex("#fafafa"),
  mutedForeground: hex("#a1a1aa"),
  border: hex("#27272a")
}

/** @internal */
export const paletteOf = (dark: boolean): ThemePalette => dark ? darkPalette : lightPalette

const spacingScale = (token: string): number | undefined => {
  const n = Number.parseFloat(token)
  return Number.isFinite(n) ? n * 4 : undefined
}

const isHidden = (tag: string, attrs: Readonly<Record<string, string | undefined>>): boolean =>
  attrs["hidden"] !== undefined || (tag === "input" && attrs["type"]?.toLowerCase() === "hidden")

/**
 * Resolves a tag's defaults, then its classes, then its inline `style`.
 * Unknown classes and declarations are ignored.
 *
 * @internal
 */
export const resolveDesktopStyle = (
  tag: string,
  className: string,
  attrs: Readonly<Record<string, string | undefined>>,
  inheritedColor: RgbaColor,
  dark: boolean
): ComputedBoxStyle => {
  const pal = paletteOf(dark)

  const isInlineText = tag === "span" || tag === "p" || tag === "h1" || tag === "h2" || tag === "label"
  const style: ComputedBoxStyle = {
    display: "flex",
    flexDirection: tag === "button" ? "row" : "column",
    gridCols: 1,
    alignItems: tag === "button" ? "center" : "stretch",
    justifyContent: tag === "button" ? "center" : "flex-start",
    flexGrow: 0,
    gap: 0,
    padTop: 0,
    padRight: 0,
    padBottom: 0,
    padLeft: 0,
    marginTop: 0,
    marginBottom: 0,
    width: undefined,
    height: undefined,
    fullWidth: tag === "main" || tag === "section" || tag === "form",
    backgroundColor: undefined,
    borderColor: undefined,
    borderWidth: 0,
    borderRadius: 0,
    color: inheritedColor,
    fontSize: tag === "h1" ? 24 : tag === "h2" ? 16 : 14,
    fontWeight: tag === "h1" || tag === "h2" ? "bold" : "regular",
    textAlign: tag === "button" ? "center" : "left",
    strikethrough: false
  }

  // `<input type="hidden">` and `[hidden]` never lay out or paint, whatever
  // their classes say: kit controls such as Switch put a named hidden input
  // inside their track.
  if (isHidden(tag, attrs)) {
    style.display = "none"
    style.width = 0
    style.height = 0
    return style
  }

  if (tag === "input") {
    style.height = 38
    style.fullWidth = true
    style.padLeft = 10
    style.padRight = 10
    style.borderWidth = 1
    style.borderColor = pal.border
    style.borderRadius = 10
    style.backgroundColor = pal.background
    style.color = pal.foreground
  }

  const classes = className.split(/\s+/).filter(Boolean)

  for (const cls of classes) {
    if (cls === "flex") style.display = "flex"
    else if (cls === "flex-col") style.flexDirection = "column"
    else if (cls === "flex-row") {
      style.flexDirection = "row"
      if (style.alignItems === "stretch") style.alignItems = "center"
    } else if (cls === "grid") style.display = "grid"
    else if (cls.startsWith("grid-cols-")) {
      const cols = Number.parseInt(cls.slice("grid-cols-".length), 10)
      if (cols > 0) {
        style.display = "grid"
        style.gridCols = cols
      }
    } else if (cls === "items-center") style.alignItems = "center"
    else if (cls === "items-start") style.alignItems = "flex-start"
    else if (cls === "items-end") style.alignItems = "flex-end"
    else if (cls === "justify-between") style.justifyContent = "space-between"
    else if (cls === "justify-center") {
      style.justifyContent = "center"
      style.textAlign = "center"
    } else if (cls === "justify-end") style.justifyContent = "flex-end"
    else if (cls === "flex-1") style.flexGrow = 1
    else if (cls === "w-full") style.fullWidth = true
    else if (cls.startsWith("w-")) {
      const v = spacingScale(cls.slice(2))
      if (v !== undefined) style.width = v
    } else if (cls.startsWith("h-")) {
      const v = spacingScale(cls.slice(2))
      if (v !== undefined) style.height = v
    } else if (cls.startsWith("gap-")) {
      const v = spacingScale(cls.slice(4))
      if (v !== undefined) style.gap = v
    } else if (cls.startsWith("p-")) {
      const v = spacingScale(cls.slice(2))
      if (v !== undefined) {
        style.padTop =
          style.padRight =
          style.padBottom =
          style.padLeft =
            v
      }
    } else if (cls.startsWith("px-")) {
      const v = spacingScale(cls.slice(3))
      if (v !== undefined) style.padLeft = style.padRight = v
    } else if (cls.startsWith("py-")) {
      const v = spacingScale(cls.slice(3))
      if (v !== undefined) style.padTop = style.padBottom = v
    } else if (cls.startsWith("pb-")) {
      const v = spacingScale(cls.slice(3))
      if (v !== undefined) style.padBottom = v
    } else if (cls.startsWith("mb-")) {
      const v = spacingScale(cls.slice(3))
      if (v !== undefined) style.marginBottom = v
    } else if (cls.startsWith("mt-")) {
      const v = spacingScale(cls.slice(3))
      if (v !== undefined) style.marginTop = v
    } else if (cls === "rounded-full") style.borderRadius = 999
    else if (cls === "rounded-2xl") style.borderRadius = 16
    else if (cls === "rounded-xl") style.borderRadius = 12
    else if (cls === "rounded-lg") style.borderRadius = 8
    else if (cls === "border") style.borderWidth = 1
    else if (cls === "border-2") style.borderWidth = 2
    else if (cls === "border-border") style.borderColor = pal.border
    else if (cls === "bg-background") style.backgroundColor = pal.background
    else if (cls === "bg-card") style.backgroundColor = pal.card
    else if (cls === "bg-primary") style.backgroundColor = pal.primary
    else if (cls === "bg-secondary") style.backgroundColor = pal.secondary
    else if (cls === "text-foreground" || cls === "text-card-foreground") style.color = pal.foreground
    else if (cls === "text-primary-foreground") style.color = pal.primaryForeground
    else if (cls === "text-secondary-foreground") style.color = pal.secondaryForeground
    else if (cls === "text-muted-foreground") style.color = pal.mutedForeground
    else if (cls === "text-primary") style.color = pal.primary
    else if (cls === "text-xs") style.fontSize = 12
    else if (cls === "text-sm") style.fontSize = 14
    else if (cls === "text-base") style.fontSize = 15
    else if (cls === "text-lg") style.fontSize = 18
    else if (cls === "text-xl") style.fontSize = 20
    else if (cls === "text-2xl") style.fontSize = 24
    else if (cls === "font-medium") style.fontWeight = "medium"
    else if (cls === "font-semibold") style.fontWeight = "semibold"
    else if (cls === "font-bold") style.fontWeight = "bold"
    else if (cls === "text-left") {
      style.textAlign = "left"
      if (tag === "button") style.justifyContent = "flex-start"
    } else if (cls === "text-center") style.textAlign = "center"
    else if (cls === "line-through") style.strikethrough = true
  }

  if (isInlineText && !classes.includes("w-full") && style.flexGrow === 0) {
    style.fullWidth = false
  }

  const inline = attrs["style"]
  if (inline) applyInlineStyle(style, inline)

  return style
}

const parseLength = (value: string): number | undefined => {
  const match = /^(-?\d*\.?\d+)(px|rem)?$/.exec(value.trim())
  if (!match) return undefined
  const n = Number.parseFloat(match[1]!)
  return match[2] === "rem" ? n * 16 : n
}

const parseColor = (value: string): RgbaColor | undefined => {
  const v = value.trim().toLowerCase()
  if (v === "transparent") return { r: 0, g: 0, b: 0, a: 0 }
  if (v === "black") return hex("#000000")
  if (v === "white") return hex("#ffffff")
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v)
  if (short) return hex(`#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`)
  const long = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(v)
  if (long) return hex(long[1]!, long[2] === undefined ? 1 : Number.parseInt(long[2], 16) / 255)
  const fn = /^rgba?\(([^)]*)\)$/.exec(v)
  if (!fn) return undefined
  const parts = fn[1]!.split(/[\s,/]+/).filter(Boolean).map((part) =>
    part.endsWith("%") ? Number.parseFloat(part) / 100 : Number.parseFloat(part)
  )
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return undefined
  return { r: parts[0]! / 255, g: parts[1]! / 255, b: parts[2]! / 255, a: parts[3] ?? 1 }
}

const alignValue = (value: string): ComputedBoxStyle["alignItems"] | undefined =>
  value === "stretch" || value === "center" || value === "flex-start" || value === "flex-end"
    ? value
    : value === "start"
    ? "flex-start"
    : value === "end"
    ? "flex-end"
    : undefined

const justifyValue = (value: string): ComputedBoxStyle["justifyContent"] | undefined =>
  value === "center" || value === "flex-start" || value === "flex-end" || value === "space-between"
    ? value
    : value === "start"
    ? "flex-start"
    : value === "end"
    ? "flex-end"
    : undefined

const applyInlineStyle = (style: ComputedBoxStyle, css: string): void => {
  for (const declaration of css.split(";")) {
    const colon = declaration.indexOf(":")
    if (colon < 0) continue
    const name = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).trim().toLowerCase()
    switch (name) {
      case "display":
        if (value === "flex" || value === "grid" || value === "block" || value === "none") style.display = value
        break
      case "flex-direction":
        if (value === "row" || value === "column") style.flexDirection = value
        break
      case "align-items": {
        const align = alignValue(value)
        if (align) style.alignItems = align
        break
      }
      case "justify-content": {
        const justify = justifyValue(value)
        if (justify) style.justifyContent = justify
        break
      }
      case "flex":
      case "flex-grow": {
        const grow = Number.parseFloat(value.split(/\s+/)[0]!)
        if (Number.isFinite(grow)) style.flexGrow = grow
        break
      }
      case "gap": {
        const gap = parseLength(value.split(/\s+/)[0]!)
        if (gap !== undefined) style.gap = gap
        break
      }
      case "padding": {
        const sides = value.split(/\s+/).map(parseLength)
        if (sides.length > 4 || sides.some((side) => side === undefined)) break
        const [top, right = top, bottom = top, left = right] = sides as Array<number>
        style.padTop = top!
        style.padRight = right!
        style.padBottom = bottom!
        style.padLeft = left!
        break
      }
      case "padding-top":
      case "padding-right":
      case "padding-bottom":
      case "padding-left":
      case "margin-top":
      case "margin-bottom":
      case "border-width":
      case "border-radius":
      case "font-size": {
        const length = parseLength(value)
        if (length === undefined) break
        if (name === "padding-top") style.padTop = length
        else if (name === "padding-right") style.padRight = length
        else if (name === "padding-bottom") style.padBottom = length
        else if (name === "padding-left") style.padLeft = length
        else if (name === "margin-top") style.marginTop = length
        else if (name === "margin-bottom") style.marginBottom = length
        else if (name === "border-width") style.borderWidth = length
        else if (name === "border-radius") style.borderRadius = length
        else style.fontSize = length
        break
      }
      case "width":
      case "height": {
        if (name === "width" && value === "100%") {
          style.fullWidth = true
          break
        }
        const length = parseLength(value)
        if (length !== undefined) style[name] = length
        break
      }
      case "background":
      case "background-color": {
        const color = parseColor(value)
        if (color) style.backgroundColor = color
        break
      }
      case "color":
      case "border-color": {
        const color = parseColor(value)
        if (!color) break
        if (name === "color") style.color = color
        else style.borderColor = color
        break
      }
      case "border": {
        for (const token of value.split(/\s+/)) {
          const length = parseLength(token)
          const color = length === undefined ? parseColor(token) : undefined
          if (length !== undefined) style.borderWidth = length
          else if (color) style.borderColor = color
        }
        break
      }
      case "font-weight": {
        const weight = value === "bold" ? 700 : value === "normal" ? 400 : Number.parseInt(value, 10)
        if (!Number.isFinite(weight)) break
        style.fontWeight = weight >= 700 ? "bold" : weight >= 600 ? "semibold" : weight >= 500 ? "medium" : "regular"
        break
      }
      case "text-align":
        if (value === "left" || value === "center" || value === "right") style.textAlign = value
        break
      case "text-decoration":
      case "text-decoration-line":
        style.strikethrough = value.split(/\s+/).includes("line-through")
        break
    }
  }
}

const toByte = (channel: number): number => Math.max(0, Math.min(255, Math.round(channel * 255)))

/**
 * A color as 8-bit `{ A, R, G, B }`, the WinRT `Color` shape.
 *
 * @internal
 */
export const toByteArgb = (
  c: RgbaColor
): { readonly A: number; readonly R: number; readonly G: number; readonly B: number } => ({
  A: toByte(c.a),
  R: toByte(c.r),
  G: toByte(c.g),
  B: toByte(c.b)
})

/**
 * A color as CSS `rgba(r, g, b, a)`, for GTK style sheets.
 *
 * @internal
 */
export const toCssRgba = (c: RgbaColor): string =>
  `rgba(${toByte(c.r)}, ${toByte(c.g)}, ${toByte(c.b)}, ${Number(Math.max(0, Math.min(1, c.a)).toFixed(3))})`
