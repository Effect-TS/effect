/** Shared attribute rules for head tags and document ownership markers. */
import { attributeName } from "../../internal/attributeName.ts"
import { emptyHtml } from "../../internal/heads.ts"
import type * as HtmlHead from "../HtmlHead.ts"
import * as url from "./url.ts"

/** @internal */
export const marker = "data-eui"

/** @internal */
export const name = (name: string): string | undefined => {
  const normalized = attributeName(name, false)
  return normalized === marker ? undefined : normalized
}

/** Canonical names with last-write wins, without script URLs; the ownership marker is host-managed. @internal */
export const normalize = (
  pairs: ReadonlyArray<readonly [string, string]>
): ReadonlyArray<readonly [string, string]> => {
  const out = new Map<string, string>()
  for (const [key, value] of pairs) {
    const normalized = name(key)
    if (normalized === undefined) continue
    if (url.blockedAttribute("", normalized, value)) out.delete(normalized)
    else out.set(normalized, value)
  }
  return [...out]
}

/** Normalized `data-*` attributes with non-empty suffixes, excluding `data-eui`. @internal */
export const data = (
  record: Readonly<Record<string, string>>
): ReadonlyArray<readonly [string, string]> =>
  normalize(Object.entries(record)).filter(([name]) => name.length > 5 && name.startsWith("data-"))

/** @internal */
export const attributes = (
  entry: HtmlHead.Meta | HtmlHead.Link
): ReadonlyArray<readonly [string, string]> => {
  if (entry._tag === "Meta") {
    return [
      entry.name !== undefined
        ? ["name", entry.name] as const
        : ["property", entry.property!] as const,
      ["content", entry.content]
    ]
  }
  const out: Array<readonly [string, string]> = []
  for (const [key, value] of Object.entries(entry.attributes)) {
    const normalized = name(key)
    if (
      value !== undefined && normalized !== undefined && normalized !== "nonce" && !normalized.startsWith("on")
    ) out.push([key, value])
  }
  return out
}

/**
 * A style's canonical text: `</style` in any case becomes the CSS escape `<\/style`, so it can't end
 * the tag, and CR and NUL become what the HTML parser turns them into, so the server's tag reads
 * back as this text. Idempotent, so serializers apply it to entries built without `HtmlHead.style`.
 *
 * @internal
 */
export const styleText = (css: string): string =>
  css.replace(
    // oxlint-disable-next-line no-control-regex
    /\r\n?|\u0000|<\/style/gi,
    (match) => match[0] === "<" ? `<\\${match.slice(1)}` : match === "\u0000" ? "\uFFFD" : "\n"
  )

/** The head with no entries. @internal */
export const empty: HtmlHead.HtmlHead = emptyHtml
