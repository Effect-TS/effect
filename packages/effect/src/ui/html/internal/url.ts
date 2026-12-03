/** URL scheme rules shared by `Markdown` and the HTML renderers. */
import { asciiLower, isCustomTag } from "./elements.ts"

// oxlint-disable-next-line no-control-regex
const ignored = /[\u0000-\u0020]/g
const schemePattern = /^[a-zA-Z][a-zA-Z0-9+.-]*$/

/**
 * The lowercase scheme of `url`, ignoring ASCII controls and spaces, or
 * `undefined` when no scheme is recognized.
 *
 * @internal
 */
export const scheme = (url: string): string | undefined => {
  const colon = url.indexOf(":")
  if (colon === -1) return undefined
  const found = url.slice(0, colon).replace(ignored, "")
  return schemePattern.test(found) ? found.toLowerCase() : undefined
}

const isScript = (url: string): boolean => {
  const found = scheme(url)
  return found === "javascript" || found === "vbscript"
}

const attributes: ReadonlySet<string> = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "xlink:href",
  "data"
])

// Match case-insensitively because the HTML parser folds tag names.
const animation = /^(set|animate(transform)?)$/i

const properties: ReadonlySet<string> = new Set([
  "href",
  "src",
  "action",
  "formAction",
  "data"
])

/**
 * Whether `value` is blocked for attribute `name` of `tag`, ignoring ASCII case.
 * Animation checks ignore `attributeName` because the target can change independently.
 *
 * @internal
 */
export const blockedAttribute = (
  tag: string,
  name: string,
  value: string
): boolean => {
  // Bits 2, 3, 4, 6 and 10: the lengths of the names above and of `values`, `to`, `from` and `by`.
  // Folding case keeps a name's length, so one of another length, as `class` is, is none of them.
  // A shift wraps at 32, so a few longer names are checked in full too.
  if ((0b10001011100 >> name.length & 1) === 0) return false
  const lower = asciiLower(name)
  return attributes.has(lower)
    ? isScript(value)
    : lower === "values"
    ? animation.test(tag) && value.split(";").some(isScript)
    : (lower === "to" || lower === "from" || lower === "by") &&
      animation.test(tag) && isScript(value)
}

/**
 * Whether a URL is blocked for property `name` of a built-in `tag`.
 *
 * @internal
 */
export const blockedProperty = (
  tag: string,
  name: string,
  value: unknown
): boolean =>
  typeof value === "string" && properties.has(name) && !isCustomTag(tag) &&
  isScript(value)
