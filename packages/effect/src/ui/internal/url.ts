/**
 * URL helpers shared by Route, the Router and the HTML renderers.
 *
 * @internal
 */
import type * as Route from "../Route.ts"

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

/** @internal */
export const isScriptUrl = (url: string): boolean => {
  const found = scheme(url)
  return found === "javascript" || found === "vbscript"
}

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

/**
 * The URL a resolved one is replaced with, on the server and in the Router: a redirect or a
 * trailing slash becomes the printed route, and search params dropped as invalid are removed, the
 * others kept as written. Anything else keeps its URL.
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
  if (at < 0 || resolved.invalid.length === 0) return url
  return withPairs(
    url.slice(0, at),
    pairsWithout(url, new Set(resolved.invalid))
  )
}
