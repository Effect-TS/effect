/** Shared HTML element rules for the browser host and server serializer. */

import type { AriaAttributes } from "../Html.ts"

// `Html.ts` declarations reference these types, so `@internal` would strip them from the published types.
export type EventAttributeHint = "Use .on(event, message) for events"

export type AttributeName<Name extends string> = Name extends `on${string}` ? EventAttributeHint
  : Name extends `aria-${string}` ? keyof AriaAttributes
  : Name

/** A string property or a record passed to a builder cannot supply this key. */
export const innerHtml = Symbol()

/** @internal */
export const htmlOf = (props: Readonly<Record<string, unknown>>): string | undefined =>
  (props as { readonly [innerHtml]?: string })[innerHtml]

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

/**
 * Hyphenated SVG and MathML names are reserved even in the HTML namespace.
 *
 * @internal
 */
export const isCustomTag = (tag: string): boolean =>
  tag.includes("-") && /^[a-z]/.test(tag) && !/[A-Z\t\n\f\r \0/>]/.test(tag) &&
  !/^(annotation-xml|color-profile|font-face(-src|-uri|-format|-name)?|missing-glyph)$/.test(tag)

/** @internal */
export { asciiLower, attributeName } from "../../internal/attributeName.ts"
