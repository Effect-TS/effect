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
 * its declaration.
 *
 * @internal
 */
export const cssPropertyName = /^(?:[\w-]|[^\0-\x7f]|\\(?:[\da-f]{1,6}\s?|[^\n\r\f\da-f]))+$/i
