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
 * Only identifier characters and CSS escapes, so a name can't end itself or
 * its declaration. A hex escape takes all of its up to six digits and one CSS
 * whitespace terminator (CRLF counts as one), so each name has a single parse.
 *
 * @internal
 */
export const cssPropertyName =
  /^(?:[\w-]|[^\0-\x7f]|\\(?:(?:[\da-f]{6}|[\da-f]{1,5}(?![\da-f]))(?:\r\n|[ \t\n\r\f])?|[^\n\r\f\da-f]))+$/i
