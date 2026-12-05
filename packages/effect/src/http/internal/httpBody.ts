import * as Headers from "../Headers.ts"
import type * as HttpBody from "../HttpBody.ts"

/**
 * @internal
 */
export const updateHeaders = (headers: Headers.Headers, body: HttpBody.HttpBody): Headers.Headers => {
  if (body._tag === "Empty" || body._tag === "FormData") {
    return Headers.remove(Headers.remove(headers, "content-type"), "content-length")
  }
  headers = body.contentType === undefined
    ? Headers.remove(headers, "content-type")
    : Headers.set(headers, "content-type", body.contentType)
  return updateContentLength(headers, body)
}

/**
 * @internal
 */
export const updateContentLength = (headers: Headers.Headers, body: HttpBody.HttpBody): Headers.Headers => {
  const contentLength = body._tag === "Empty" || body._tag === "FormData" ? undefined : body.contentLength
  return contentLength === undefined
    ? Headers.remove(headers, "content-length")
    : Headers.set(headers, "content-length", contentLength.toString())
}

const WebResponseKey = "~effect/http/HttpBody/WebResponse"

/**
 * Attaches the Web response that backs a stream body, so Web adapters can pass
 * its stream through unchanged. Transformed bodies are new values without it.
 *
 * @internal
 */
export const withWebResponse = (body: HttpBody.Stream, response: Response): HttpBody.Stream =>
  Object.defineProperty(body, WebResponseKey, { value: response })

/**
 * Reads the stream on each call, because `Response.clone` replaces it.
 *
 * @internal
 */
export const getWebStream = (body: HttpBody.HttpBody): ReadableStream<Uint8Array> | undefined =>
  (body as any)[WebResponseKey]?.body ?? undefined

/**
 * @internal
 */
export const parseContentLength = (contentLength: string | null | undefined): number | undefined => {
  if (contentLength === null || contentLength === undefined || !/^\d+$/.test(contentLength)) {
    return undefined
  }
  const parsed = Number(contentLength)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}
