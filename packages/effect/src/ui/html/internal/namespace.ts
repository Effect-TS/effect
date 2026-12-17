import { asciiLower, attributeName } from "./elements.ts"

/** @internal */
export const HTML = "http://www.w3.org/1999/xhtml"
/** @internal */
export const SVG = "http://www.w3.org/2000/svg"
/** @internal */
export const MathML = "http://www.w3.org/1998/Math/MathML"

type Namespace = typeof HTML | typeof SVG | typeof MathML

// Child parsing contexts can differ from the parent's namespace at integration points.
/** @internal */
export type Content = Namespace | "MathText" | "Annotation"

/**
 * Resolve an element's namespace from the parent's child parsing context and an ASCII lowercase tag.
 *
 * @internal
 */
export const namespaceOf = (content: Content, name: string): Namespace => {
  if (content === SVG || content === MathML) return content
  if (content === "Annotation") return name === "svg" ? SVG : MathML
  if (content === "MathText" && (name === "mglyph" || name === "malignmark")) return MathML
  return name === "svg" ? SVG : name === "math" ? MathML : HTML
}

/** @internal */
export const annotationEncoding = (attrs: Readonly<Record<string, string>>): string | undefined => {
  let encoding: string | undefined
  for (const key in attrs) {
    if (attributeName(key, false) === "encoding") encoding = attrs[key]
  }
  return encoding
}

/**
 * Child parsing context for an SVG or MathML element. `name` must be ASCII lowercase.
 *
 * @internal
 */
export const foreignContent = (
  namespace: typeof SVG | typeof MathML,
  name: string,
  encoding: string | null | undefined
): Content => {
  if (namespace === SVG) {
    return name === "foreignobject" || name === "desc" || name === "title" ? HTML : SVG
  }
  switch (name) {
    case "mi":
    case "mo":
    case "mn":
    case "ms":
    case "mtext":
      return "MathText"
    case "annotation-xml": {
      const type = asciiLower(encoding ?? "")
      return type === "text/html" || type === "application/xhtml+xml" ? HTML : "Annotation"
    }
  }
  return MathML
}
