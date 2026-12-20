/**
 * Search-param helpers shared by Route, the Router and the server render.
 *
 * @internal
 */
import * as Str from "../../String.ts"
import type * as Route from "../Route.ts"

/**
 * `text` percent-decoded, or `undefined` if it isn't valid percent-encoding.
 *
 * @internal
 */
export const decodeComponent = (text: string): string | undefined => {
  try {
    return decodeURIComponent(text)
  } catch {
    return undefined
  }
}

/**
 * Decodes a search key or value, treating `+` as a space. Returns `undefined`
 * for invalid percent-encoding.
 *
 * @internal
 */
export const decodeSearchComponent = (text: string): string | undefined => decodeComponent(text.replaceAll("+", " "))

/**
 * `text` percent-encoded. Unpaired surrogates are printed as U+FFFD, as
 * `TextEncoder` and the WHATWG URL serializer do, since `encodeURIComponent`
 * throws on them.
 *
 * @internal
 */
export const encodeComponent = (text: string): string => encodeURIComponent(Str.toWellFormed(text))

/**
 * Encodes a search key or value as `application/x-www-form-urlencoded`.
 *
 * @internal
 */
export const encodeSearchComponent = (text: string): string =>
  encodeComponent(text).replace(
    /%20|[!'()~]/g,
    (found) =>
      found === "%20"
        ? "+"
        : `%${found.charCodeAt(0).toString(16).toUpperCase()}`
  )

/**
 * The raw search pairs of `url` whose keys aren't in `keys`, as written and in order.
 *
 * @internal
 */
export const pairsWithout = (
  url: string,
  keys: ReadonlySet<string>
): ReadonlyArray<string> => {
  const at = url.indexOf("?")
  if (at < 0) return []
  return url.slice(at + 1).split("&").filter((pair) => {
    const end = pair.indexOf("=")
    const key = decodeSearchComponent(end < 0 ? pair : pair.slice(0, end))
    return pair !== "" && (key === undefined || !keys.has(key))
  })
}

/**
 * The URL with the raw `pairs` appended to its search.
 *
 * @internal
 */
export const withPairs = (url: string, pairs: ReadonlyArray<string>): string =>
  pairs.length === 0
    ? url
    : `${url}${url.includes("?") ? "&" : "?"}${pairs.join("&")}`

// URL parsers can strip trailing spaces before resolving dot segments.
// oxlint-disable-next-line no-control-regex
const unsafeSegment = /^(?:\.|%2e){1,2}$|[\u0000-\u001f\\?#]| $/i

/**
 * Checks whether a segment can appear unescaped in a route template or base path.
 *
 * @internal
 */
export const isSafePathSegment = (segment: string): boolean => segment !== "" && !unsafeSegment.test(segment)

const isSafeLocalPath = (path: string): boolean =>
  path.startsWith("/") && !path.startsWith("//") &&
  !path.slice(1).split("/").some((segment) => unsafeSegment.test(segment))

/**
 * Prints redirected routes. Otherwise, replaces unsafe paths and removes invalid search
 * parameters, preserving the remaining URL text.
 *
 * @internal
 */
export const canonical = (
  routes: Route.AnyUnion,
  resolved: Route.Resolved<{ readonly _tag: string }>,
  url: string
): string => {
  if (resolved.redirected) return routes.print(resolved.route)
  const at = url.indexOf("?")
  const path = at < 0 ? url : url.slice(0, at)
  const safePath = url.startsWith("#") || isSafeLocalPath(path)
    ? path
    : routes.printPath(resolved.route)
  return at < 0 || resolved.invalid.length === 0
    ? safePath + url.slice(path.length)
    : withPairs(safePath, pairsWithout(url, new Set(resolved.invalid)))
}
