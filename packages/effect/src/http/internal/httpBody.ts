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

const WebStreamKey = "~effect/http/HttpBody/WebStream"

/**
 * Attaches the Web stream that backs a stream body, so Web adapters can pass
 * it through unchanged. Transformed bodies are new values without it.
 *
 * @internal
 */
export const withWebStream = (body: HttpBody.Stream, stream: ReadableStream<Uint8Array>): HttpBody.Stream =>
  Object.defineProperty(body, WebStreamKey, { value: stream })

/**
 * @internal
 */
export const getWebStream = (body: HttpBody.HttpBody): ReadableStream<Uint8Array> | undefined =>
  (body as any)[WebStreamKey]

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
