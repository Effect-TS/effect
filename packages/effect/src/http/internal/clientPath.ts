import * as Context from "../../Context.ts"
import * as Redactable from "../../Redactable.ts"
import { stripSearchAndHash } from "./urlParams.ts"

/**
 * The path of the request a client executes: as declared, with its params
 * filled in, and when it has redacted params, as sent and as recorded in
 * spans and errors.
 *
 * @internal
 */
export interface ClientPath {
  readonly template: string
  readonly path: string
  readonly sent?: string | undefined
  readonly redacted?: string | undefined
}

/** @internal */
export const CurrentClientPath = Context.Reference<ClientPath | undefined>(
  "effect/http/internal/clientPath/CurrentClientPath",
  { defaultValue: () => undefined }
)

/** @internal */
export const currentClientPath = (): ClientPath | undefined =>
  Context.get((globalThis as any)[Redactable.currentFiberTypeId]?.context ?? Context.empty(), CurrentClientPath)

/**
 * Replaces the path of a URL with its redacted form. A pathname that does not
 * match the expected sent pathname is replaced by `/REDACTED`.
 *
 * @internal
 */
export const redactClientPath = (url: string, path: ClientPath): string => {
  if (path.redacted === undefined) return url
  const head = stripSearchAndHash(url)
  const origin = /^[a-z][a-z\d+.-]*:\/\/[^/]*/i.exec(head)?.[0] ?? ""
  const pathname = head.slice(origin.length)
  if (pathname === path.redacted) return url
  const tail = url.slice(head.length)
  return origin + (pathname === path.sent ? path.redacted : "/REDACTED") + tail
}

/**
 * The declared path of a request, while its URL still ends with the path the
 * client built. Base URL prefixes keep it, path rewrites drop it.
 *
 * @internal
 */
export const urlTemplate = (url: string, path: ClientPath | undefined): string | undefined =>
  path !== undefined && stripSearchAndHash(url).endsWith(path.path) ? path.template : undefined
