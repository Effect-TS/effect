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

/** A record's `data-*` attributes, normalized; other names aren't the head's to set. @internal */
export const data = (
  record: Readonly<Record<string, string>>
): ReadonlyArray<readonly [string, string]> =>
  normalize(Object.entries(record)).filter(([name]) => name.length > 5 && name.startsWith("data-"))

/** The attributes of a meta or link tag, in a stable order, without the marker. Links have no `nonce` or event attributes. @internal */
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

/** The head with no entries. @internal */
export const empty: HtmlHead.HtmlHead = emptyHtml
