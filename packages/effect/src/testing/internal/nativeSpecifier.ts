// Discovery supplies filesystem paths. Keep URLs and other module specifiers
// intact, but never interpret a filename as a URL query, fragment or escape.
/** @internal */
export const nativeSpecifier = (specifier: string): string => {
  const windows = /^[a-z]:[\\/]/i.test(specifier) || specifier.startsWith("\\\\")
  if (!windows && !specifier.startsWith("/")) return specifier
  const file = windows ? specifier.replaceAll("\\", "/") : specifier
  const url = new URL("file:///")
  let pathname = file
  if (windows && file.startsWith("//")) {
    const slash = file.indexOf("/", 2)
    if (slash < 0) throw new TypeError("Expected a UNC share path")
    url.hostname = file.slice(2, slash)
    if (url.hostname === "") throw new TypeError("Invalid UNC host")
    pathname = file.slice(slash)
  }
  url.pathname = pathname.replace(/[%\t\n\r\\]/g, encodeURIComponent)
  return url.href
}
