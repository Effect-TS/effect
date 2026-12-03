/**
 * Shared by `.style` and its matcher so both normalize names the same way.
 *
 * @internal
 */
export const cssProperty = (name: string): string =>
  name.startsWith("--")
    ? name
    : name.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase())
      .replace(/^(webkit|moz|ms)-/, "-$1-")

/**
 * Keeps names within one declaration. Hex escape boundaries prevent ambiguous
 * matches; CRLF counts as one whitespace terminator.
 *
 * @internal
 */
export const cssPropertyName =
  /^(?:[\w-]|[^\0-\x7f]|\\(?:(?:[\da-f]{6}|[\da-f]{1,5}(?![\da-f]))(?:\r\n|[ \t\n\r\f])?|[^\n\r\f\da-f]))+$/i
