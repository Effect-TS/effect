/**
 * Path service layers backed by the Deno Standard Library.
 *
 * **Example** (Using Deno path operations)
 *
 * ```ts import.meta.vitest
 * import { Effect, Path } from "effect"
 * import { DenoPath } from "@effect/platform-deno"
 *
 * const program = Effect.gen(function*() {
 *   const path = yield* Path.Path
 *   return path.extname("file.txt")
 * }).pipe(Effect.provide(DenoPath.layer))
 *
 * Effect.runSync(program) // => ".txt"
 * ```
 *
 * @stability unstable
 * @since 4.0.0
 */

import * as DenoPath from "@std/path"
import * as DenoPathPosix from "@std/path/posix"
import * as DenoPathWin from "@std/path/windows"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as PlatformError from "effect/PlatformError"

const fileUrlOps = (impl: {
  readonly fromFileUrl: typeof DenoPath.fromFileUrl
  readonly toFileUrl: typeof DenoPath.toFileUrl
  readonly resolve: typeof DenoPath.resolve
  readonly SEPARATOR: string
  readonly SEPARATOR_PATTERN: RegExp
}) => ({
  fromFileUrl: (url: URL): Effect.Effect<string, PlatformError.BadArgument> =>
    Effect.try({
      try: () => impl.fromFileUrl(url),
      catch: (cause) =>
        new PlatformError.BadArgument({
          module: "Path",
          method: "fromFileUrl",
          cause
        })
    }),
  toFileUrl: (path: string): Effect.Effect<URL, PlatformError.BadArgument> =>
    Effect.try({
      try: (): URL => {
        // `@std/path` only converts absolute paths
        let resolved = impl.resolve(path)
        // `resolve` strips trailing separators so we must add them back
        if (impl.SEPARATOR_PATTERN.test(path.slice(-1)) && !resolved.endsWith(impl.SEPARATOR)) {
          resolved += impl.SEPARATOR
        }
        return impl.toFileUrl(resolved)
      },
      catch: (cause): PlatformError.BadArgument =>
        new PlatformError.BadArgument({
          module: "Path",
          method: "toFileUrl",
          cause
        })
    })
})

// On Windows, `@std/path/posix` does not recognize the working directory as an
// absolute path. Match Node by using forward slashes and dropping the drive.
const resolvePosix: typeof DenoPathPosix.resolve = (...segments) => {
  const resolved = DenoPathPosix.resolve(...segments)
  if (DenoPathPosix.isAbsolute(resolved)) {
    return resolved
  }
  const cwd = DenoPathPosix.resolve().replaceAll("\\", "/").replace(/^[a-z]:/i, "")
  return DenoPathPosix.resolve(cwd, ...segments)
}

/**
 * A {@linkplain Layer.Layer | layer} that provides POSIX path operations.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerPosix: Layer.Layer<Path.Path> = Layer.succeed(Path.Path)(
  Path.make({
    ...DenoPathPosix,
    resolve: resolvePosix,
    sep: DenoPathPosix.SEPARATOR,
    ...fileUrlOps({ ...DenoPathPosix, resolve: resolvePosix })
  })
)

/**
 * A {@linkplain Layer.Layer | layer} that provides Windows path operations.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerWin32: Layer.Layer<Path.Path> = Layer.succeed(
  Path.Path
)(
  Path.make({
    ...DenoPathWin,
    sep: DenoPathWin.SEPARATOR,
    ...fileUrlOps(DenoPathWin)
  })
)

/**
 * A {@linkplain Layer.Layer | layer} that provides OS-agnostic path operations.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layer: Layer.Layer<Path.Path> = Layer.succeed(
  Path.Path
)(
  Path.make({
    ...DenoPath,
    sep: DenoPath.SEPARATOR,
    ...fileUrlOps(DenoPath)
  })
)
