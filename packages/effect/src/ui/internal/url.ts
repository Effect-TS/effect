/**
 * Search-param helpers shared by Route, the Router and the server render.
 *
 * @internal
 */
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
 * Encodes a search key or value as `application/x-www-form-urlencoded`.
 *
 * @internal
 */
export const encodeSearchComponent = (text: string): string =>
  encodeURIComponent(text).replace(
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

const dotSegment = /^(?:\.|%2e){1,2}$/i
// oxlint-disable-next-line no-control-regex
const unsafePath = /[\u0000-\u001f\\]/
// oxlint-disable-next-line no-control-regex
const unsafeSegment = /[\u0000-\u001f\\?#]/

/**
 * Whether a raw path segment is non-empty, not a dot segment, and free of
 * control characters, backslashes, or query/fragment delimiters.
 *
 * @internal
 */
export const isSafePathSegment = (segment: string): boolean =>
  segment !== "" && !segment.endsWith(" ") && !dotSegment.test(segment) && !unsafeSegment.test(segment)

const isSafeLocalPath = (path: string): boolean => {
  if (!path.startsWith("/") || path.startsWith("//") || path.endsWith(" ") || unsafePath.test(path)) {
    return false
  }
  for (const segment of path.slice(1).split("/")) {
    if (dotSegment.test(segment)) return false
  }
  return true
}

/**
 * The URL a resolved one is replaced with, on the server and in the Router: a redirect or a
 * trailing slash becomes the printed route, and search params dropped as invalid are removed, the
 * others kept as written. Anything else keeps its URL, falling back to the printed path if the
 * raw path could leave the origin or traverse out of the base.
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
  if (at < 0) return safePath
  if (resolved.invalid.length === 0) {
    return safePath === path ? url : `${safePath}${url.slice(at)}`
  }
  return withPairs(
    safePath,
    pairsWithout(url, new Set(resolved.invalid))
  )
}
