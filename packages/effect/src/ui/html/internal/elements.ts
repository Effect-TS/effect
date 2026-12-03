/** Shared HTML element rules for the browser host and server serializer. */

/** @internal */
export const svgTags = [
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "rect",
  "text",
  "tspan",
  "textPath",
  "defs",
  "use",
  "symbol",
  "clipPath",
  "mask",
  "pattern",
  "marker",
  "linearGradient",
  "radialGradient",
  "stop",
  "filter",
  "image",
  "foreignObject"
] as const

/** @internal */
export const svgTagSet: ReadonlySet<string> = new Set(svgTags)

/** SVG elements whose children the HTML parser reads as HTML. @internal */
export const svgHtmlIntegrationPoint = (tag: string): boolean =>
  tag === "foreignObject" || tag === "desc" || tag === "title"

/** @internal */
export const isCustomTag = (tag: string): boolean => tag.includes("-")

export { asciiLower, attributeName } from "../../internal/attributeName.ts"
