/**
 * A `MotionDriver` for tests that records each animation instead of running
 * it.
 *
 * **Example** (Checking an animation)
 *
 * ```ts
 * import { TestMotion } from "@effect/ui-nativescript/testing"
 *
 * const motion = TestMotion.make()
 * // Provide `motion.layer` to the app, then read `motion.recorded`.
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { MotionDriver, type MotionSpec } from "../NativeScriptMotion.ts"

/**
 * An animation the driver was asked to run: the node and its spec.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface RecordedMotion {
  readonly node: unknown
  readonly spec: MotionSpec
}

/**
 * A test driver and the animations it has recorded, oldest first.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TestMotion {
  readonly layer: Layer.Layer<never>
  readonly recorded: ReadonlyArray<RecordedMotion>
}

/**
 * Makes a test driver, with the `test` backend.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const make = (): TestMotion => {
  const recorded: Array<RecordedMotion> = []
  const layer = Layer.succeed(MotionDriver, {
    backend: "test",
    animate: (node, spec) => Effect.sync(() => recorded.push({ node, spec }))
  })
  return { layer, recorded }
}
