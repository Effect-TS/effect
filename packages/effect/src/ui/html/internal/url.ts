/** URL filtering shared by the HTML renderers. */
import { isScriptUrl } from "../../internal/url.ts"
import { asciiLower, isCustomTag } from "./elements.ts"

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
  const lower = asciiLower(name)
  return attributes.has(lower)
    ? isScriptUrl(value)
    : lower === "values"
    ? animation.test(tag) && value.split(";").some(isScriptUrl)
    : (lower === "to" || lower === "from" || lower === "by") &&
      animation.test(tag) && isScriptUrl(value)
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
  isScriptUrl(value)
