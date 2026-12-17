/**
 * Bun implementation of the Effect HTTP platform service.
 *
 * This module provides one `layer` for `HttpPlatform`. It implements file
 * responses with `Bun.file`, supports sliced file responses for byte ranges,
 * and returns Web `File` values as raw HTTP server responses. The layer also
 * provides the Bun file-system layer and ETag generator required by
 * `HttpPlatform`.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as NodeHttpCompression from "@effect/platform-node-shared/NodeHttpCompression"
import type * as Effect from "effect/Effect"
import type { FileSystem } from "effect/FileSystem"
import * as Etag from "effect/http/Etag"
import * as Platform from "effect/http/HttpPlatform"
import * as Response from "effect/http/HttpServerResponse"
import * as Mime from "effect/http/Mime"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as BunFileSystem from "./BunFileSystem.ts"

// Bun's CompressionStream supports an extended format set covering brotli and
// zstd
const compression = NodeHttpCompression.make(Platform.makeCompressionWeb({
  algorithms: ["gzip", "deflate", "br", "zstd"],
  transform: (algorithm) => Platform.compressionTransformWeb(algorithm === "br" ? "brotli" : algorithm)
}))

const clampBytes = (value: number, max: number) => Math.min(max, Math.max(0, Math.trunc(value) || 0))

const sliceStream = (skip: number, remaining: number) =>
  new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const start = Math.min(skip, chunk.length)
      skip -= start
      const count = Math.min(remaining, chunk.length - start)
      if (count === 0) return
      controller.enqueue(chunk.subarray(start, start + count))
      remaining -= count
      if (remaining === 0) controller.terminate()
    }
  })

/**
 * @category constructors
 * @since 4.0.0
 */
const make: Effect.Effect<
  Platform.HttpPlatform["Service"],
  never,
  FileSystem | Etag.Generator
> = Platform.make({
  platform: "bun",
  compression,
  fileResponse(path, status, statusText, headers, start, end, contentLength) {
    let file = Bun.file(path)
    if (start > 0 || end !== undefined) {
      file = file.slice(start, end)
    }
    return Response.raw(file, {
      headers: { ...headers, "content-length": contentLength.toString() },
      status,
      statusText
    })
  },
  fileWebResponse(file, status, statusText, headers, options) {
    const offset = clampBytes(options?.offset ?? 0, file.size)
    const length = clampBytes(options?.bytesToRead ?? Infinity, file.size - offset)
    let body: Blob | ReadableStream<Uint8Array>
    if (file instanceof Blob) {
      body = length === file.size ? file : file.slice(offset, offset + length, file.type)
    } else if (length === 0) {
      body = new Blob([])
    } else {
      body = file.stream() as ReadableStream<Uint8Array>
      if (length < file.size) {
        body = body.pipeThrough(sliceStream(offset, length))
      }
    }
    return Response.raw(body, {
      headers: {
        ...headers,
        "content-length": length.toString(),
        "content-type": headers["content-type"] ??
          (file.type === "" ? Option.getOrElse(Mime.getType(file.name), () => "application/octet-stream") : file.type)
      },
      status,
      statusText
    })
  }
})

/**
 * Layer that provides the Bun `HttpPlatform`, including file responses backed by `Bun.file`.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layer = Layer.effect(Platform.HttpPlatform)(make).pipe(
  Layer.provide(BunFileSystem.layer),
  Layer.provide(Etag.layer)
)
