import { assert, describe, it } from "@effect/vitest"
import { assertExitFailure, assertFailure, assertTrue } from "@effect/vitest/utils"
import { Cause, Context, Data, Deferred, pipe, Ref } from "effect"
import * as Arr from "effect/Array"
import * as Channel from "effect/Channel"
import * as Chunk from "effect/Chunk"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Filter from "effect/Filter"
import { identity } from "effect/Function"
import * as Latch from "effect/Latch"
import * as PubSub from "effect/PubSub"
import type * as Pull from "effect/Pull"
import * as Queue from "effect/Queue"
import * as Result from "effect/Result"
import * as Schedule from "effect/Schedule"
import * as Scheduler from "effect/Scheduler"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"

describe("Channel", () => {
  it.effect("pipeToOrFail restores upstream failures when interrupted during downstream cleanup", () =>
    Effect.gen(function*() {
      const cleanupStarted = yield* Deferred.make<void>()
      const finishCleanup = yield* Deferred.make<void>()
      const downstream = Channel.fromTransform((upstream: Pull.Pull<never, never, never>) =>
        Effect.succeed(
          Effect.onError(upstream, () =>
            Deferred.succeed(cleanupStarted, void 0).pipe(Effect.andThen(Deferred.await(finishCleanup))))
        )
      )
      const fiber = yield* Channel.failCause(Cause.combine(Cause.fail("boom"), Cause.die("defect"))).pipe(
        Channel.pipeToOrFail(downstream),
        Channel.runDrain,
        Effect.forkChild
      )
      yield* Deferred.await(cleanupStarted)
      fiber.interruptUnsafe()
      yield* Deferred.succeed(finishCleanup, void 0)

      // As with `pipeTo`, the interruption skips handlers, dropping the typed
      // failure but keeping the defect.
      assertExitFailure(yield* Fiber.await(fiber), Cause.combine(Cause.die("defect"), Cause.interrupt()))
    }))

  describe("repetition", () => {
    const source = Channel.succeed(Arr.make(1))
    for (
      const [kind, channel] of Object.entries({
        repeat: Channel.repeat(source, Schedule.forever),
        forever: Channel.forever(source),
        retry: Channel.retry(Channel.concat(source, Channel.fail("boom")), Schedule.forever)
      })
    ) {
      it.effect(kind + " work per repetition does not grow", () =>
        Effect.gen(function*() {
          const stream = Stream.fromChannel(channel)
          const ops = (n: number) => countOps(stream.pipe(Stream.take(n), Stream.runDrain))
          const small = yield* ops(1_000)
          const large = yield* ops(2_000)
          assert.isBelow(large / small, 2.5)
        }))
    }

    it.effect("retry closes schedule resources with the channel", () =>
      Effect.gen(function*() {
        const events: Array<string> = []
        let attempts = 0
        const flaky = Channel.suspend(() => {
          if (attempts++ === 0) return Channel.fail("boom")
          events.push("second attempt")
          return Channel.succeed(1)
        })
        const schedule = Schedule.tap(
          Schedule.forever,
          () => Effect.addFinalizer(() => Effect.sync(() => events.push("schedule finalizer")))
        )
        const result = yield* Channel.runCollect(Channel.retry(flaky, schedule))
        events.push("run completed")
        assert.deepStrictEqual(result, [1])
        assert.deepStrictEqual(events, ["second attempt", "schedule finalizer", "run completed"])
      }))
  })

  describe("constructors", () => {
    it.live("fromAsyncIterable awaits idle iterator cleanup on early close", () =>
      Effect.gen(function*() {
        let finalized = false
        async function* source() {
          try {
            yield [1] as const
            yield [2] as const
          } finally {
            await new Promise((resolve) => setTimeout(resolve, 10))
            finalized = true
          }
        }
        yield* Channel.fromAsyncIterable(source(), (error) => error).pipe(
          Stream.fromChannel,
          Stream.take(1),
          Stream.runDrain
        )
        assert.strictEqual(finalized, true)
      }))

    for (
      const [name, constructor] of [["callback", Channel.callback], ["callbackArray", Channel.callbackArray]] as const
    ) {
      it.live(`${name} propagates registration effect failures`, () =>
        Effect.gen(function*() {
          const exit = yield* constructor(() => Effect.fail("setup failed")).pipe(
            Channel.runDrain,
            Effect.timeout("500 millis"),
            Effect.exit
          )
          assert.deepStrictEqual(exit, Exit.fail("setup failed"))
        }))
    }

    it.effect("empty", () =>
      Effect.gen(function*() {
        const result = yield* Channel.empty.pipe(
          Channel.runCollect
        )
        assert.deepStrictEqual(result, [])
      }))

    it.effect("succeed", () =>
      Effect.gen(function*() {
        const result = yield* Channel.succeed(1).pipe(
          Channel.runCollect
        )
        assert.deepStrictEqual(result, [1])
      }))

    it.effect("sync", () =>
      Effect.gen(function*() {
        const result = yield* Channel.sync(() => 1).pipe(
          Channel.runCollect
        )
        assert.deepStrictEqual(result, [1])
      }))

    it.effect("end", () =>
      Effect.gen(function*() {
        let result = 0
        yield* Channel.end(42).pipe(
          Channel.mapDone((n) => {
            result = n
          }),
          Channel.runDrain
        )
        assert.strictEqual(result, 42)
      }))

    it.effect("endSync", () =>
      Effect.gen(function*() {
        let result = 0
        yield* Channel.endSync(() => 42).pipe(
          Channel.mapDone((n) => {
            result = n
          }),
          Channel.runDrain
        )
        assert.strictEqual(result, 42)
      }))

    it.effect("fromArray", () =>
      Effect.gen(function*() {
        const array = [0, 1, 2, 3, 4]
        const result = yield* Channel.runCollect(Channel.fromArray(array))
        assert.deepStrictEqual(result, array)
      }))

    it.effect("fromChunk", () =>
      Effect.gen(function*() {
        const chunk = Chunk.fromArrayUnsafe([0, 1, 2, 3, 4])
        const result = yield* Channel.runCollect(Channel.fromChunk(chunk))
        assert.deepStrictEqual(result, Chunk.toArray(chunk))
      }))

    it.effect("fromIterator", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fromIterator(() => ({
          n: 0,
          next(this: { n: number }) {
            return this.n === 5
              ? { done: true, value: this.n }
              : { done: false, value: this.n++ }
          }
        })).pipe(Channel.runCollect)
        assert.deepStrictEqual(result, [0, 1, 2, 3, 4])
      }))

    it.effect("fromIteratorArray", () =>
      Effect.gen(function*() {
        function* fibonacci(): Generator<number, void, unknown> {
          let a = 0, b = 1
          for (let i = 0; i < 5; i++) {
            yield a
            ;[a, b] = [b, a + b]
          }
        }
        const result = yield* Channel.runCollect(
          Channel.fromIteratorArray(() => fibonacci(), 3)
        )
        assert.deepStrictEqual(result, [[0, 1, 1], [2, 3]])
      }))

    for (
      const [name, make] of [
        ["fromIterator", (iter: () => Iterator<number>): Channel.Channel<unknown> => Channel.fromIterator(iter)],
        [
          "fromIteratorArray",
          (iter: () => Iterator<number>): Channel.Channel<unknown> => Channel.fromIteratorArray(iter, 1)
        ]
      ] as const
    ) {
      it.effect(`${name} closes the source iterator only on early close`, () =>
        Effect.gen(function*() {
          let returns = 0
          let index = 0
          const iterator: Iterator<number> = {
            next: () => index < 2 ? { done: false, value: ++index } : { done: true, value: undefined },
            return: () => {
              returns++
              return { done: true, value: undefined }
            }
          }
          yield* Channel.runDrain(make(() => iterator))
          assert.strictEqual(returns, 0)

          iterator.next = () => {
            throw new Error("boom")
          }
          yield* Channel.runDrain(make(() => iterator)).pipe(Effect.exit)
          assert.strictEqual(returns, 0)

          const interrupted = yield* Channel.runDrain(make(() => {
            Fiber.getCurrent()!.interruptUnsafe()
            return iterator
          })).pipe(Effect.forkChild)
          yield* Fiber.await(interrupted)
          assert.strictEqual(returns, 1)
        }))

      it.effect(`${name} accesses the source iterator as for...of does`, () =>
        Effect.gen(function*() {
          const log: Array<string> = []
          const iterator: Iterator<number> = {
            next: () => ({
              get done() {
                log.push("done")
                return false
              },
              get value() {
                log.push("value")
                return 1
              }
            }),
            get return() {
              log.push("return")
              return () => ({ done: true as const, value: undefined })
            }
          }
          yield* Effect.scoped(Effect.flatten(Channel.toPull(make(() => iterator))))
          assert.deepStrictEqual(log, ["done", "value", "return"])
        }))
    }

    it.effect("fromIteratorArray - normalizes the chunk size", () =>
      Effect.gen(function*() {
        const results = yield* Effect.forEach([Number.NaN, -1, 0.5, 1.9], (chunkSize) =>
          Channel.fromIteratorArray(() =>
            [1, 2, 3][Symbol.iterator](), chunkSize).pipe(
              Channel.runCollect
            ))
        assert.deepStrictEqual(results, [
          [[1], [2], [3]],
          [[1], [2], [3]],
          [[1], [2], [3]],
          [[1], [2], [3]]
        ])
      }))

    it.effect("fromIterable", () =>
      Effect.gen(function*() {
        const set = new Set([1, 1, 2, 3])
        const result = yield* Channel.runCollect(Channel.fromIterable(set))
        assert.deepStrictEqual(result, [1, 2, 3])
      }))

    it.effect("fromIterableArray", () =>
      Effect.gen(function*() {
        const numbers = [1, 2, 3, 4, 5]
        const result = yield* Channel.runCollect(Channel.fromIterableArray(numbers))
        const resultChunked = yield* Channel.runCollect(Channel.fromIterableArray(numbers, 4))
        assert.deepStrictEqual(result, [[1, 2, 3, 4, 5]])
        assert.deepStrictEqual(resultChunked, [[1, 2, 3, 4], [5]])
      }))

    it.effect("fromIterableArray - normalizes the chunk size", () =>
      Effect.gen(function*() {
        const results = yield* Effect.forEach([Number.NaN, 0, 2.9], (chunkSize) =>
          Channel.runCollect(Channel.fromIterableArray([1, 2, 3], chunkSize)))
        assert.deepStrictEqual(results, [
          [[1], [2], [3]],
          [[1], [2], [3]],
          [[1, 2], [3]]
        ])
      }))

    it.effect("fromReadableStream", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fromReadableStream({
          evaluate: () =>
            new ReadableStream<number>({
              start(controller) {
                controller.enqueue(1)
                controller.enqueue(2)
                controller.close()
              }
            }),
          onError: (error) => error
        }).pipe(Channel.runCollect)

        assert.deepStrictEqual(result, [[1], [2]])
      }))

    it.effect("fromReadableStream - surfaces cancellation failures and releases the lock", () =>
      Effect.gen(function*() {
        const error = new Error("cancel failed")
        const readable = new ReadableStream<number>({
          start(controller) {
            controller.enqueue(1)
          },
          cancel() {
            return Promise.reject(error)
          }
        })
        const exit = yield* Channel.fromReadableStream({
          evaluate: () => readable,
          onError: (error) => error
        }).pipe(
          Channel.mapEffect(() => Effect.fail("downstream failed")),
          Channel.runDrain,
          Effect.exit
        )

        assertExitFailure(exit, Cause.combine(Cause.die("downstream failed"), Cause.die(error)))
        assert.isFalse(readable.locked)
      }))

    it.effect("fromTransformStream - surfaces write-side errors through the read side", () =>
      Effect.gen(function*() {
        const error = new Error("write failed")
        const channel = Channel.fromTransformStream<never, number, number, Error>({
          evaluate: () =>
            new TransformStream<number, number>({
              transform() {
                throw error
              }
            }),
          onError: (cause) => cause as Error
        })
        const exit = yield* Channel.fromArray([[1] as [number]]).pipe(
          Channel.pipeTo(channel),
          Channel.runDrain,
          Effect.exit
        )

        assertExitFailure(exit, Cause.fail(error))
      }))

    it.effect("fromTransformStream - preserves upstream errors while a read is pending", () =>
      Effect.gen(function*() {
        const channel = Channel.fromTransformStream<string, number, number, Error>({
          evaluate: () => new TransformStream<number, number>(),
          onError: () => new Error("transform failed")
        })
        const exit = yield* Channel.fail("upstream failed").pipe(
          Channel.pipeTo(channel),
          Channel.runDrain,
          Effect.exit
        )

        assertExitFailure(exit, Cause.fail("upstream failed"))
      }))

    it.effect("acquireRelease", () =>
      Effect.gen(function*() {
        const acquired = yield* Ref.make(false)
        const released = yield* Ref.make(false)
        yield* Channel.acquireRelease(
          Ref.set(acquired, true),
          () => Ref.set(released, true)
        ).pipe(Channel.runDrain)
        assert.isTrue(yield* Ref.get(acquired))
        assert.isTrue(yield* Ref.get(released))
      }))

    it.effect("acquireUseRelease releases resource when interrupted during acquisition", () =>
      Effect.gen(function*() {
        const started = yield* Deferred.make<void>()
        const gate = yield* Deferred.make<void>()
        const released: Array<number> = []
        const acquire = Effect.gen(function*() {
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(gate)
          return 1
        })
        const fiber = yield* Effect.forkChild(Channel.runDrain(Channel.acquireUseRelease(
          acquire,
          () => Channel.never,
          (resource) =>
            Effect.sync(() => {
              released.push(resource)
            })
        )))
        yield* Deferred.await(started)
        yield* Effect.forkChild(Fiber.interrupt(fiber), { startImmediately: true })
        yield* Deferred.succeed(gate, undefined)
        const exit = yield* Fiber.await(fiber)
        assert.isTrue(Exit.hasInterrupts(exit))
        assert.deepStrictEqual(released, [1])
      }))

    it.effect("acquireUseRelease combines usage and release failures", () =>
      Effect.gen(function*() {
        const result = yield* Channel.acquireUseRelease(
          Effect.void,
          () => Channel.fail("usage failure"),
          () => Effect.die("release failure")
        ).pipe(Channel.runDrain, Effect.exit)
        assert.deepStrictEqual(
          result,
          Exit.failCause(Cause.combine(Cause.die("usage failure"), Cause.die("release failure")))
        )
      }))

    it.effect("acquireUseRelease surfaces release failure after successful usage", () =>
      Effect.gen(function*() {
        const result = yield* Channel.acquireUseRelease(
          Effect.void,
          () => Channel.succeed(1),
          () => Effect.die("release failure")
        ).pipe(Channel.runDrain, Effect.exit)
        assert.deepStrictEqual(result, Exit.die("release failure"))
      }))

    it.effect("acquireUseRelease releases before Done under toPullScoped when ending on its own", () =>
      Effect.gen(function*() {
        const log: Array<string> = []
        const pull = yield* Channel.toPullScoped(
          Channel.acquireUseRelease(
            Effect.sync(() => {
              log.push("acquire")
              return 1
            }),
            (n) => Channel.succeed(n),
            () =>
              Effect.sync(() => {
                log.push("release")
              })
          ),
          yield* Effect.scope
        )
        assert.strictEqual(yield* pull, 1)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail(Cause.Done()))
        assert.deepStrictEqual(log, ["acquire", "release"])
      }))
  })

  describe("destructors", () => {
    it.effect("runDrain returns the done value after emitted elements", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fromArray([1]).pipe(
          Channel.concat(Channel.end("done")),
          Channel.runDrain
        )

        assert.strictEqual(result, "done")
      }))

    it.effect("mkUint8Array", () =>
      Effect.gen(function*() {
        const bytes = yield* Channel.fromArray(
          [
            [new Uint8Array([1, 2])],
            [new Uint8Array([3]), new Uint8Array([4, 5])]
          ] as const
        ).pipe(Channel.mkUint8Array)

        assert.deepStrictEqual(bytes, new Uint8Array([1, 2, 3, 4, 5]))
      }))
  })

  describe("mapping", () => {
    it.effect("map", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fromArray([1, 2, 3]).pipe(
          Channel.map((n) => n + 1),
          Channel.runCollect
        )
        assert.deepStrictEqual(result, [2, 3, 4])
      }))

    it.effect("mapEffect interrupts the running effect when the channel is interrupted", () =>
      Effect.gen(function*() {
        let interrupted = false
        const latch = yield* Latch.make(false)
        const fiber = yield* Channel.succeed(1).pipe(
          Channel.mapEffect(() =>
            latch.open.pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  interrupted = true
                })
              )
            ), { concurrency: 2 }),
          Channel.runDrain,
          Effect.forkChild
        )
        yield* Fiber.interrupt(fiber).pipe(latch.whenOpen)
        assert.isTrue(interrupted)
      }))

    it.effect("mapEffect - interrupts pending tasks on failure", () =>
      Effect.gen(function*() {
        let interrupts = 0
        const latch1 = yield* Latch.make(false)
        const latch2 = yield* Latch.make(false)
        const result = yield* Channel.fromArray([1, 2, 3]).pipe(
          Channel.mapEffect((n) => {
            if (n === 1) {
              return latch1.open.pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    interrupts++
                  })
                )
              )
            }
            if (n === 2) {
              return latch2.open.pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    interrupts++
                  })
                )
              )
            }
            return Effect.fail("boom").pipe(
              latch1.whenOpen,
              latch2.whenOpen
            )
          }, { concurrency: 3 }),
          Channel.runDrain,
          Effect.exit
        )
        assert.strictEqual(interrupts, 2)
        assert.deepStrictEqual(result, Exit.fail("boom"))
      }))
  })

  describe("filtering", () => {
    it.effect("filterMap with Filter", () =>
      Effect.gen(function*() {
        const filter = Filter.make((n: number) => n % 2 === 0 ? Result.succeed(n * 2) : Result.fail(n))
        const result = yield* Channel.fromArray([1, 2, 3, 4]).pipe(
          Channel.filterMap(filter),
          Channel.runCollect
        )
        assert.deepStrictEqual(result, [4, 8])
      }))

    it.effect("filterMapEffect with FilterEffect", () =>
      Effect.gen(function*() {
        const filter = Filter.makeEffect((n: number) => Effect.succeed(n > 2 ? Result.succeed(n + 1) : Result.fail(n)))
        const result = yield* Channel.fromArray([1, 2, 3, 4]).pipe(
          Channel.filterMapEffect(filter),
          Channel.runCollect
        )
        assert.deepStrictEqual(result, [4, 5])
      }))
  })

  describe("encoding", () => {
    it.effect("decodeText handles multi-byte characters split across Uint8Array boundaries", () =>
      Effect.gen(function*() {
        const bytes = new TextEncoder().encode("a🌍b")
        const chunks: ReadonlyArray<readonly [Uint8Array, ...ReadonlyArray<Uint8Array>]> = [
          [bytes.slice(0, 2)],
          [bytes.slice(2, 4), bytes.slice(4)]
        ]
        const result = yield* Channel.fromArray(chunks).pipe(
          Channel.pipeTo(Channel.decodeText()),
          Channel.runCollect
        )
        assert.strictEqual(result.flat().join(""), "a🌍b")
      }))

    it.effect("decodeText decodes a truncated character at the end of the input", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fromArray([[Uint8Array.of(0xC3)]] as const).pipe(
          Channel.pipeTo(Channel.decodeText()),
          Channel.runCollect
        )
        assert.strictEqual(result.flat().join(""), "\uFFFD")
      }))

    it.effect("decodeText dies on a truncated final character with fatal enabled", () =>
      Effect.gen(function*() {
        const exit = yield* Channel.fromArray([[Uint8Array.of(0xC3)]] as const).pipe(
          Channel.pipeTo(Channel.decodeText(undefined, { fatal: true })),
          Channel.runCollect,
          Effect.exit
        )
        assert.isTrue(Exit.hasDies(exit))
      }))
  })

  describe("merging", () => {
    for (const kind of ["mergeAll", "concurrent flatMap"] as const) {
      const flatten = <E>(inner: Channel.Channel<number, E>) =>
        kind === "mergeAll"
          ? Channel.succeed(inner).pipe(Channel.mergeAll({ concurrency: 1 }))
          : Channel.succeed(1).pipe(Channel.flatMap(() => inner, { concurrency: 2 }))

      it.effect(`${kind} surfaces inner release failure after successful usage`, () =>
        Effect.gen(function*() {
          const inner = Channel.acquireRelease(Effect.succeed(1), () => Effect.die("release failure"))
          const result = yield* flatten(inner).pipe(Channel.runCollect, Effect.exit)
          assert.deepStrictEqual(result, Exit.die("release failure"))
        }))

      it.effect(`${kind} combines inner usage and release failures`, () =>
        Effect.gen(function*() {
          const inner = Channel.acquireRelease(Effect.succeed(1), () => Effect.die("release failure")).pipe(
            Channel.mapEffect(() => Effect.fail("usage failure"))
          )
          const result = yield* flatten(inner).pipe(Channel.runCollect, Effect.exit)
          assert.deepStrictEqual(
            result,
            Exit.failCause(Cause.combine(Cause.fail("usage failure"), Cause.die("release failure")))
          )
        }))
    }

    it.effect("merge - interrupts left side if halt strategy is set to 'right'", () =>
      Effect.gen(function*() {
        const latch = yield* Latch.make(false)
        const leftQueue = yield* Queue.make<number, Cause.Done>()
        const rightQueue = yield* Queue.make<number>()
        const left = Channel.fromQueue(rightQueue)
        const right = Channel.fromQueue(leftQueue).pipe(
          Channel.ensuring(latch.open)
        )
        const fiber = yield* Channel.merge(left, right, {
          haltStrategy: "right"
        }).pipe(Channel.runCollect, Effect.forkChild)
        yield* Queue.offerAll(leftQueue, [1, 2])
        yield* Queue.end(leftQueue)
        yield* latch.await
        yield* Queue.offerAll(rightQueue, [3, 4])
        const result = yield* Fiber.join(fiber)
        assert.deepStrictEqual(result, [1, 2])
      }))

    it.effect("merge - interrupts right side if halt strategy is set to 'left'", () =>
      Effect.gen(function*() {
        const latch = yield* Latch.make(false)
        const leftQueue = yield* Queue.make<number, Cause.Done>()
        const rightQueue = yield* Queue.make<number>()
        const left = Channel.fromQueue(leftQueue).pipe(
          Channel.ensuring(latch.open)
        )
        const right = Channel.fromQueue(rightQueue)
        const fiber = yield* Channel.merge(left, right, {
          haltStrategy: "left"
        }).pipe(Channel.runCollect, Effect.forkChild)
        yield* Queue.offerAll(leftQueue, [1, 2])
        yield* Queue.end(leftQueue)
        yield* latch.await
        yield* Queue.offerAll(rightQueue, [3, 4])
        const result = yield* Fiber.join(fiber)
        assert.deepStrictEqual(result, [1, 2])
      }))

    it.effect("merge - interrupts losing side if halt strategy is set to 'either'", () =>
      Effect.gen(function*() {
        const left = Channel.fromEffect(Effect.never)
        const right = Channel.succeed(1)
        const result = yield* Channel.merge(left, right, {
          haltStrategy: "either"
        }).pipe(Channel.runCollect)
        assert.deepStrictEqual(result, [1])
      }))

    it.effect("merge - waits for both sides if halt strategy is set to 'both'", () =>
      Effect.gen(function*() {
        const left = Channel.succeed(1)
        const right = Channel.succeed(2)
        const result = yield* Channel.merge(left, right, {
          haltStrategy: "both"
        }).pipe(Channel.runCollect)
        assert.deepStrictEqual(result, [1, 2])
      }))

    it.live("merge - propagates a finalizer defect after the other side completes", () =>
      Effect.gen(function*() {
        const left = Channel.acquireRelease(Effect.succeed(1), () => Effect.die("release defect"))
        const result = yield* Channel.merge(left, Channel.empty).pipe(
          Channel.runCollect,
          Effect.timeout("500 millis"),
          Effect.exit
        )
        assert.deepStrictEqual(result, Exit.die("release defect"))
      }))

    it.effect("merge - prioritizes failure", () =>
      Effect.gen(function*() {
        const left = Channel.fromEffect(Effect.fail("boom"))
        const right = Channel.fromEffect(Effect.never)
        const result = yield* Channel.merge(left, right).pipe(
          Channel.runCollect,
          Effect.exit
        )
        assert.deepStrictEqual(result, Exit.fail("boom"))
      }))
  })

  describe("stops pulling when its output queue is closed", () => {
    // Emits 1, 2, 3, ... every 10 millis and never ends.
    const makeSource = () => {
      const state = { pulled: 0, finalized: false }
      const channel = Channel.fromPull(Effect.succeed(
        Effect.map(Effect.sleep("10 millis"), () => ++state.pulled)
      )).pipe(
        Channel.ensuring(Effect.sync(() => {
          state.finalized = true
        }))
      )
      return { state, channel }
    }

    // Pulls the first element, then leaves the channel alone for a second.
    const pullOnce = Effect.fnUntraced(function*<E>(channel: Channel.Channel<number, E>) {
      const pull = yield* Channel.toPullScoped(channel, yield* Effect.scope)
      const fiber = yield* Effect.forkChild(pull)
      yield* TestClock.adjust("10 millis")
      assert.strictEqual(yield* Fiber.join(fiber), 1)
      yield* TestClock.adjust("1 second")
      return pull
    })

    it.effect("merge - stops pulling and finalizes source when ended", () =>
      Effect.gen(function*() {
        const { channel, state } = makeSource()
        const pull = yield* pullOnce(Channel.interruptWhen(channel, Effect.sleep("15 millis")))
        // The pull in progress is interrupted.
        assert.strictEqual(state.pulled, 1)
        assert.isTrue(state.finalized)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail(Cause.Done()))
      }))

    it.effect("merge - delivers already offered element and stops pulling source", () =>
      Effect.gen(function*() {
        const messages = yield* Queue.unbounded<number>()
        yield* Queue.offerAll(messages, [1, 2])
        const channel = Channel.fromPull(Effect.succeed(Queue.take(messages)))
        const pull = yield* Channel.toPullScoped(
          Channel.interruptWhen(channel, Effect.sleep("15 millis")),
          yield* Effect.scope
        )
        assert.strictEqual(yield* pull, 1)
        // 2 is offered before the channel ends.
        yield* TestClock.adjust("1 second")
        assert.strictEqual(yield* pull, 2)
        yield* TestClock.adjust("1 second")
        yield* Queue.offer(messages, 3)
        yield* TestClock.adjust("1 second")
        assert.strictEqual(yield* Queue.size(messages), 1)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail(Cause.Done()))
      }))

    it.effect("merge - interrupts a pull that follows a waiting offer", () =>
      Effect.gen(function*() {
        const { channel, state } = makeSource()
        const pull = yield* pullOnce(Channel.interruptWhen(channel, Effect.sleep("1015 millis")))
        assert.strictEqual(yield* pull, 2)
        yield* TestClock.adjust("1 second")
        assert.strictEqual(state.pulled, 2)
        assert.isTrue(state.finalized)
      }))

    it.effect("mapEffect unordered - stops pulling after an element fails", () =>
      Effect.gen(function*() {
        const { channel, state } = makeSource()
        const pull = yield* pullOnce(
          Channel.mapEffect(
            channel,
            (n) => n === 3 ? Effect.fail("boom") : Effect.succeed(n),
            { concurrency: 2, unordered: true }
          )
        )
        assert.isAtMost(state.pulled, 3)
        // An element offered before the failure is still emitted.
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
      }))

    it.effect("mergeAll - stops inner channels and outer source after a failure", () =>
      Effect.gen(function*() {
        const { channel, state } = makeSource()
        let started = 0
        const failing = Channel.fromEffect(Effect.andThen(Effect.sleep("25 millis"), Effect.fail("boom")))
        const next = Channel.fromEffect(Effect.sync(() => ++started))
        const pull = yield* pullOnce(
          Channel.fromIterable([channel, failing, next, next]).pipe(Channel.mergeAll({ concurrency: 2 }))
        )
        assert.strictEqual(state.pulled, 2)
        assert.isTrue(state.finalized)
        assert.strictEqual(started, 0)
        // An element offered before the failure is still emitted.
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
      }))

    it.effect("mergeAll - delivers waiting offers after the outer source fails", () =>
      Effect.gen(function*() {
        const { channel, state } = makeSource()
        const outer = Channel.concat(
          Channel.succeed(channel),
          Channel.fromEffect(Effect.andThen(Effect.sleep("25 millis"), Effect.fail("boom")))
        )
        const pull = yield* pullOnce(Channel.mergeAll(outer, { concurrency: 2, bufferSize: 0 }))
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
        assert.strictEqual(state.pulled, 2)
      }))

    it.effect("mergeAll - delivers waiting offers after an inner channel fails during an outer pull", () =>
      Effect.gen(function*() {
        const { channel, state } = makeSource()
        const failing = Channel.fromEffect(Effect.andThen(Effect.sleep("25 millis"), Effect.fail("boom")))
        const outer = Channel.concat(Channel.fromIterable([channel, failing]), Channel.fromEffect(Effect.never))
        const pull = yield* pullOnce(Channel.mergeAll(outer, { concurrency: "unbounded", bufferSize: 0 }))
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
        assert.strictEqual(state.pulled, 2)
      }))

    it.effect("mergeAll - finalizes many suspended inner channels after a failure", () =>
      Effect.gen(function*() {
        const count = 2000
        let finalized = 0
        const suspended = Channel.fromEffect(Effect.never).pipe(
          Channel.ensuring(Effect.sync(() => finalized++))
        )
        const exit = yield* Channel.fromIterable(
          [...Array.from({ length: count }, () => suspended), Channel.fail("boom")]
        ).pipe(
          Channel.mergeAll({ concurrency: "unbounded" }),
          Channel.runDrain,
          Effect.exit
        )
        assert.deepStrictEqual(exit, Exit.fail("boom"))
        assert.strictEqual(finalized, count)
      }))

    it.effect("mergeAll - finalizes outer source while it waits for a permit", () =>
      Effect.gen(function*() {
        const { channel } = makeSource()
        let finalized = false
        const failing = Channel.fromEffect(Effect.andThen(Effect.sleep("25 millis"), Effect.fail("boom")))
        const outer = Channel.fromIterable([channel, failing, channel]).pipe(
          Channel.ensuring(Effect.sync(() => {
            finalized = true
          }))
        )
        const pull = yield* pullOnce(Channel.mergeAll(outer, { concurrency: 2, bufferSize: 0 }))
        assert.isTrue(finalized)
        // An element offered before the failure is still emitted.
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
      }))

    it.effect("mergeAll - interrupts and finalizes an inner channel that is still starting", () =>
      Effect.gen(function*() {
        const { channel } = makeSource()
        const messages = yield* Queue.unbounded<number>()
        let finalized: Exit.Exit<unknown, unknown> | undefined
        const failing = Channel.fromEffect(Effect.andThen(Effect.sleep("25 millis"), Effect.fail("boom")))
        const starting = Channel.fromTransform((_, scope) =>
          Scope.addFinalizerExit(scope, (exit) =>
            Effect.sync(() => {
              finalized = exit
            })).pipe(
              Effect.andThen(Queue.take(messages)),
              Effect.map(Effect.succeed)
            )
        )
        const pull = yield* pullOnce(
          Channel.mergeAll(Channel.fromIterable([channel, failing, starting]), { concurrency: 3 })
        )
        yield* Queue.offer(messages, 1)
        yield* TestClock.adjust("1 second")
        assert.strictEqual(yield* Queue.size(messages), 1)
        assert.isTrue(finalized !== undefined && Exit.hasInterrupts(finalized))
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
      }))

    it.effect("mapEffect unordered - finalizes source while it waits for a permit", () =>
      Effect.gen(function*() {
        const { channel, state } = makeSource()
        const pull = yield* pullOnce(
          Channel.mapEffect(
            channel,
            (n) =>
              n === 1 ? Effect.succeed(n) : n === 2 ? Effect.never : Effect.fail("boom").pipe(Effect.delay("5 millis")),
            { concurrency: 2, unordered: true }
          )
        )
        assert.strictEqual(state.pulled, 3)
        assert.isTrue(state.finalized)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
      }))

    // `buffer` keeps pulling its source in the background until its scope closes.
    const makeBuffered = Effect.fnUntraced(function*() {
      const input = yield* Queue.unbounded<number>()
      const state = { finalized: false }
      const channel = Channel.fromPull(Effect.succeed(Queue.take(input))).pipe(
        Channel.ensuring(Effect.sync(() => {
          state.finalized = true
        })),
        Channel.buffer({ capacity: 16 })
      )
      const offer = Effect.fnUntraced(function*(...values: Array<number>) {
        yield* Queue.offerAll(input, values)
        yield* TestClock.adjust(0)
      })
      const assertStopped = Effect.gen(function*() {
        yield* offer(7, 8, 9)
        assert.strictEqual(yield* Queue.size(input), 3)
        assert.isTrue(state.finalized)
      })
      return { channel, offer, assertStopped, state }
    })

    it.effect("merge - stops a buffered source while an offer waits", () =>
      Effect.gen(function*() {
        const { assertStopped, channel, offer } = yield* makeBuffered()
        const pull = yield* Channel.toPullScoped(
          Channel.interruptWhen(channel, Effect.sleep("15 millis")),
          yield* Effect.scope
        )
        yield* offer(1, 2)
        assert.strictEqual(yield* pull, 1)
        yield* TestClock.adjust("15 millis")
        yield* assertStopped
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail(Cause.Done()))
      }))

    it.effect("mapEffect unordered - stops a failed buffered source once no element uses it", () =>
      Effect.gen(function*() {
        const { assertStopped, channel, offer, state } = yield* makeBuffered()
        const pull = yield* Channel.toPullScoped(
          channel.pipe(
            Channel.mapEffect((n) => n === 0 ? Effect.fail("boom") : Effect.succeed(n)),
            Channel.mapEffect((n) => n === 1 ? Effect.succeed(n) : Effect.delay(Effect.succeed(n), "10 millis"), {
              concurrency: 3,
              unordered: true
            })
          ),
          yield* Effect.scope
        )
        yield* offer(1, 2, 0)
        assert.strictEqual(yield* pull, 1)
        yield* TestClock.adjust("5 millis")
        assert.isFalse(state.finalized)
        yield* TestClock.adjust("5 millis")
        // 2 is mapped, but still waits to be taken.
        yield* assertStopped
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
      }))

    for (const outer of ["fails", "has ended"] as const) {
      it.effect(`mergeAll - stops a buffered outer source that ${outer} when it fails`, () =>
        Effect.gen(function*() {
          const { assertStopped, channel, offer } = yield* makeBuffered()
          const pull = yield* Channel.toPullScoped(
            (outer === "fails"
              ? Channel.mapEffect(channel, (n) => n === 0 ? Effect.fail("boom") : Effect.succeed(n))
              : Channel.fromTransform((upstream, scope) => {
                let ended = false
                return Effect.map(Channel.toTransform(channel)(upstream, scope), (pull) =>
                  Effect.suspend(() =>
                    ended ? Cause.done() : Effect.tap(pull, (n) =>
                      Effect.sync(() => {
                        ended = n === 0
                      }))
                  ))
              })).pipe(
                Channel.map((n) =>
                  n === 0 ? Channel.fail("boom") : Channel.succeed(n)
                ),
                Channel.mergeAll({ concurrency: 2 })
              ),
            yield* Effect.scope
          )
          yield* offer(1)
          assert.strictEqual(yield* pull, 1)
          yield* offer(0)
          yield* assertStopped
          assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
        }))
    }

    // A source whose elements use a resource that it releases when it closes.
    const makeResource = () => {
      const events: Array<string> = []
      const source = <A>(elements: Array<A>) =>
        Channel.unwrap(Effect.as(
          Effect.acquireRelease(Effect.void, () => Effect.sync(() => events.push("release"))),
          Channel.fromIterable(elements)
        ))
      const use = Effect.never.pipe(
        Effect.onInterrupt(() => Effect.delay(Effect.sync(() => events.push("cleanup")), "5 millis"))
      )
      return { events, source, use }
    }

    it.effect("mapEffect unordered - interrupts mappers before it releases an ended source", () =>
      Effect.gen(function*() {
        const { events, source, use } = makeResource()
        const pull = yield* pullOnce(
          Channel.mapEffect(
            source([1, 2, 3, 4]),
            (n) =>
              n === 3
                ? use
                : n === 4
                ? Effect.delay(Effect.fail("boom"), "20 millis")
                : Effect.delay(Effect.succeed(n), `${n * 5} millis`),
            { concurrency: 5, unordered: true }
          )
        )
        assert.deepStrictEqual(events, ["cleanup", "release"])
        // An element offered before the failure is still emitted.
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
      }))

    it.effect("mergeAll - finalizes inner channels before it releases an ended outer source", () =>
      Effect.gen(function*() {
        const { events, source, use } = makeResource()
        const pull = yield* pullOnce(
          Channel.mergeAll(
            source<Channel.Channel<number, string>>([
              Channel.succeed(1),
              Channel.fromEffect(use),
              Channel.fromEffect(Effect.delay(Effect.fail("boom"), "20 millis"))
            ]),
            { concurrency: 4 }
          )
        )
        assert.deepStrictEqual(events, ["cleanup", "release"])
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
      }))

    // The child starts right away, so that it is interrupted in `use`.
    const withChild = <A, E>(child: Effect.Effect<unknown>, effect: Effect.Effect<A, E>) =>
      Effect.andThen(Effect.forkChild(child, { startImmediately: true }), effect)
    const failLater = Effect.delay(Effect.fail("boom"), "20 millis")

    for (
      const [name, makeChannel] of [
        ["mapEffect unordered - children of an interrupted mapper", ({ source, use }) =>
          Channel.mapEffect(
            source([1, 2, 3]),
            (n) => n === 1 ? Effect.succeed(n) : n === 2 ? withChild(use, Effect.never) : failLater,
            { concurrency: 4, unordered: true }
          )],
        ["mapEffect unordered - children of a failed mapper", ({ source, use }) =>
          Channel.mapEffect(
            source([1, 2]),
            (n) => n === 1 ? Effect.succeed(n) : withChild(use, failLater),
            { concurrency: 3, unordered: true }
          )],
        ["mergeAll - children of an interrupted inner channel", ({ source, use }) =>
          Channel.mergeAll(
            source<Channel.Channel<number, string>>([
              Channel.succeed(1),
              Channel.fromEffect(withChild(use, Effect.never)),
              Channel.fromEffect(failLater)
            ]),
            { concurrency: 4 }
          )],
        ["mergeAll - children of a failed inner channel", ({ source, use }) =>
          Channel.mergeAll(
            source<Channel.Channel<number, string>>([
              Channel.succeed(1),
              Channel.fromEffect(withChild(use, failLater))
            ]),
            { concurrency: 3 }
          )],
        ["mergeAll - children of a failed outer source", ({ source, use }) =>
          Channel.mergeAll(
            source([1, 2]).pipe(
              Channel.mapEffect((n) => n === 1 ? Effect.succeed(Channel.succeed(n)) : withChild(use, failLater))
            ),
            { concurrency: 3 }
          )]
      ] as ReadonlyArray<
        readonly [string, (resource: ReturnType<typeof makeResource>) => Channel.Channel<number, string>]
      >
    ) {
      it.effect(`${name} exit before the source is released`, () =>
        Effect.gen(function*() {
          const resource = makeResource()
          const pull = yield* pullOnce(makeChannel(resource))
          assert.deepStrictEqual(resource.events, ["cleanup", "release"])
          assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
        }))
    }

    it.effect("mergeAll - children of a waiting inner channel exit before the source is released", () =>
      Effect.gen(function*() {
        const { events, source, use } = makeResource()
        let n = 0
        const pull = yield* pullOnce(
          Channel.mergeAll(
            source<Channel.Channel<number, string>>([
              Channel.fromPull(
                Effect.succeed(Effect.suspend(() => ++n === 2 ? withChild(use, Effect.succeed(n)) : Effect.succeed(n)))
              ),
              Channel.fromEffect(failLater)
            ]),
            { concurrency: 3, bufferSize: 0 }
          )
        )
        assert.deepStrictEqual(events, ["cleanup", "release"])
        // The waiting offer is still emitted.
        assert.strictEqual(yield* pull, 2)
        assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
      }))

    it.effect("mergeAll - interrupts inner channels at once when its scope closes", () =>
      Effect.gen(function*() {
        const { events, use } = makeResource()
        const scope = yield* Scope.make()
        const pull = yield* Channel.toPullScoped(
          Channel.mergeAll(Channel.fromIterable([1, 2, 3].map(() => Channel.fromEffect(use))), { concurrency: 3 }),
          scope
        )
        yield* Effect.forkChild(pull)
        yield* TestClock.adjust("1 milli")
        const fiber = yield* Effect.forkChild(Scope.close(scope, Exit.void))
        yield* TestClock.adjust("5 millis")
        assert.deepStrictEqual(events, ["cleanup", "cleanup", "cleanup"])
        assert.deepStrictEqual(fiber.pollUnsafe(), Exit.void)
      }))

    for (const name of ["mapEffect unordered", "mergeAll"] as const) {
      const apply = <E>(source: Channel.Channel<number>, f: (n: number) => Effect.Effect<number, E>) =>
        name === "mergeAll"
          ? Channel.mergeAll(Channel.map(source, (n) => Channel.fromEffect(f(n))), { concurrency: 4 })
          : Channel.mapEffect(source, f, { concurrency: 4, unordered: true })

      it.effect(`${name} - interrupts siblings while children of the failed one clean up`, () =>
        Effect.gen(function*() {
          const stopped = yield* Deferred.make<void>()
          const child = Effect.onInterrupt(Effect.never, () => Deferred.await(stopped))
          const pull = yield* pullOnce(
            apply(Channel.fromIterable([1, 2, 3]), (n) =>
              n === 1
                ? Effect.succeed(n)
                : n === 2
                ? withChild(child, failLater)
                : Effect.onInterrupt(Effect.never, () => Deferred.succeed(stopped, undefined)))
          )
          assert.isTrue(yield* Deferred.isDone(stopped))
          assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
        }))

      it.effect(`${name} - children forked while the source starts exit before it is released`, () =>
        Effect.gen(function*() {
          const { events, source, use } = makeResource()
          const starting = Channel.fromTransform((upstream, scope) =>
            Effect.tap(
              Channel.toTransform(source([1, 2]))(upstream, scope),
              () => Effect.forkChild(use, { startImmediately: true })
            )
          )
          const pull = yield* pullOnce(apply(starting, (n) => n === 1 ? Effect.succeed(n) : failLater))
          assert.deepStrictEqual(events, ["cleanup", "release"])
          assert.deepStrictEqual(yield* Effect.exit(pull), Exit.fail("boom"))
        }))

      for (
        const [how, strategy, wrap] of [
          ["closes its scope", "sequential", identity],
          ["closes its parallel scope", "parallel", identity],
          ["closes its scope in a race", "sequential", Effect.race(Effect.never)],
          ["closes its scope with a timeout", "sequential", Effect.timeoutOption("1 minute")],
          [
            "closes its scope in a concurrent loop",
            "sequential",
            (close: Effect.Effect<void>) => Effect.all([close, Effect.void], { concurrency: 2 })
          ]
        ] as ReadonlyArray<
          [string, "sequential" | "parallel", (close: Effect.Effect<void>) => Effect.Effect<unknown>]
        >
      ) {
        it.effect(`${name} - ends when an element ${how}`, () =>
          Effect.gen(function*() {
            const scope = yield* Scope.make(strategy)
            // A parallel scope only forks its finalizers if it has several
            yield* Scope.addFinalizer(scope, Effect.void)
            const pull = yield* Channel.toPullScoped(
              apply(Channel.succeed(1), (n) => Effect.as(wrap(Scope.close(scope, Exit.void)), n)),
              scope
            )
            const fiber = yield* Effect.forkChild(pull)
            yield* TestClock.adjust("1 second")
            const exit = fiber.pollUnsafe()
            assert.isTrue(exit !== undefined && Exit.hasInterrupts(exit))
          }))
      }

      for (const failed of [true, false]) {
        it.effect(`${name} - releases the source last when its scope closes ${failed ? "after" : "before"} a failure`, () =>
          Effect.gen(function*() {
            const { events, source, use } = makeResource()
            const scope = yield* Scope.make()
            const pull = yield* Channel.toPullScoped(
              apply(source([1, 2, 3]), (n) => n === 1 ? Effect.succeed(n) : n === 2 ? use : failLater),
              scope
            )
            assert.strictEqual(yield* pull, 1)
            // The cleanup of the sibling takes until 25 millis
            yield* TestClock.adjust(failed ? "22 millis" : "10 millis")
            const fiber = yield* Effect.forkChild(Scope.close(scope, Exit.void))
            yield* TestClock.adjust("1 second")
            assert.deepStrictEqual(events, ["cleanup", "release"])
            assert.deepStrictEqual(fiber.pollUnsafe(), Exit.void)
          }))
      }
    }

    const withReleaseDefect = <A, E>(channel: Channel.Channel<A, E>) =>
      Channel.unwrap(Effect.as(
        Effect.acquireRelease(Effect.void, () => Effect.andThen(Effect.yieldNow, Effect.die("release defect"))),
        channel
      ))

    for (
      const [name, channel] of [
        [
          "mapEffect unordered - source fails",
          Channel.mapEffect(withReleaseDefect(Channel.fail("boom")), Effect.succeed, {
            concurrency: 2,
            unordered: true
          })
        ],
        [
          "mapEffect unordered - mapper fails",
          Channel.mapEffect(withReleaseDefect(Channel.succeed(1)), () => Effect.fail("boom"), {
            concurrency: 2,
            unordered: true
          })
        ],
        [
          "mergeAll - inner channel fails",
          Channel.mergeAll(withReleaseDefect(Channel.succeed(Channel.fail("boom"))), { concurrency: 2 })
        ]
      ] as const
    ) {
      it.effect(`${name} - reports a defect of the source finalizer`, () =>
        Effect.gen(function*() {
          const cause = yield* Effect.flip(
            Effect.sandbox(Channel.runDrain(channel as Channel.Channel<unknown, string>))
          )
          assert.include(Cause.pretty(cause), "boom")
          assert.include(Cause.pretty(cause), "release defect")
        }))
    }

    it.effect("runIntoQueue - stops pulling and finalizes after the queue ends", () =>
      Effect.gen(function*() {
        const { channel, state } = makeSource()
        let exit: Exit.Exit<unknown> | undefined
        const queue = yield* Queue.bounded<number, Cause.Done>(1)
        const fiber = yield* channel.pipe(
          Channel.onExit((_) =>
            Effect.sync(() => {
              exit = _
            })
          ),
          Channel.runIntoQueue(queue),
          Effect.forkChild
        )
        yield* TestClock.adjust("20 millis")
        assert.strictEqual(state.pulled, 2)
        yield* Queue.end(queue)
        assert.deepStrictEqual(yield* Queue.takeAll(queue), [1])
        assert.deepStrictEqual(yield* Queue.takeAll(queue), [2])
        yield* TestClock.adjust("1 second")
        assert.isAtMost(state.pulled, 2)
        assert.isTrue(state.finalized)
        // The channel has no done value to report.
        assert.isTrue(exit !== undefined && Exit.hasInterrupts(exit))
        assert.deepStrictEqual(fiber.pollUnsafe(), Exit.void)
      }))
  })

  describe("switchMap", () => {
    it.effect("interrupts previous channels and runs their finalizers", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fromIterable([1, 2, 3]).pipe(
          Channel.switchMap((n) => n === 3 ? Channel.empty : Channel.never),
          Channel.runDrain
        )
        assert.isUndefined(result)
      }))
  })

  describe("interruptWhen", () => {
    it.effect("interrupts the current element", () =>
      Effect.gen(function*() {
        const interrupted = yield* Ref.make(false)
        const latch = yield* Deferred.make<void>()
        const halt = yield* Deferred.make<void>()
        const started = yield* Deferred.make<void>()
        const channel = Deferred.succeed(started, void 0).pipe(
          Effect.andThen(Deferred.await(latch)),
          Effect.onInterrupt(() => Ref.set(interrupted, true)),
          Channel.fromEffect,
          Channel.interruptWhen(Deferred.await(halt))
        )
        const fiber = yield* Effect.forkChild(Channel.runDrain(channel))
        yield* pipe(
          Deferred.await(started),
          Effect.andThen(Deferred.succeed(halt, void 0))
        )
        yield* Fiber.await(fiber)
        const result = yield* Ref.get(interrupted)
        assertTrue(result)
      }))

    it.effect("interruptWhen - propagates errors", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<never, string>()
        const channel = Channel.fromEffect(Effect.never).pipe(
          Channel.interruptWhen(Deferred.await(deferred))
        )
        yield* Deferred.fail(deferred, "fail")
        const result = yield* Effect.result(Channel.runDrain(channel))
        assertFailure(result, "fail")
      }))
  })

  describe("conditional catch", () => {
    class HttpError extends Data.TaggedError("HttpError")<{
      readonly message: string
    }> {}

    class ValidationError extends Data.TaggedError("ValidationError")<{
      readonly field: string
    }> {}

    class RateLimitError extends Data.TaggedError("RateLimitError")<{
      readonly retryAfter: number
    }> {}

    class QuotaExceededError extends Data.TaggedError("QuotaExceededError")<{
      readonly limit: number
    }> {}

    class AiError extends Data.TaggedError("AiError")<{
      readonly reason: RateLimitError | QuotaExceededError
    }> {}

    class OtherError extends Data.TaggedError("OtherError")<{
      readonly message: string
    }> {}

    it.effect("catchDefect", () =>
      Effect.gen(function*() {
        const defect = new Error("boom")
        const recovered = yield* Channel.fromEffect(Effect.die(defect)).pipe(
          Channel.catchDefect((caught) => Channel.succeed(caught)),
          Channel.runCollect
        )
        const failed = yield* Channel.fail("failure").pipe(
          Channel.catchDefect(() => Channel.succeed("recovered")),
          Channel.runCollect,
          Effect.exit
        )
        assert.deepStrictEqual(recovered, [defect])
        assertExitFailure(failed, Cause.fail("failure"))
      }))

    it.effect("catchIf with refinement", () =>
      Effect.gen(function*() {
        const exit = yield* (Channel.fail(new ValidationError({ field: "email" })) as Channel.Channel<
          never,
          HttpError | ValidationError,
          never
        >).pipe(
          Channel.catchIf(
            (error): error is HttpError => error._tag === "HttpError",
            () => Channel.succeed("http")
          ),
          Channel.runCollect,
          Effect.exit
        )
        assertExitFailure(exit, Cause.fail(new ValidationError({ field: "email" })))
      }))

    it.effect("catchIf with predicate", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fail("boom").pipe(
          Channel.catchIf((error) => error === "boom", (error) => Channel.succeed(`recovered: ${error}`)),
          Channel.runCollect
        )
        assert.deepStrictEqual(result, ["recovered: boom"])
      }))

    it.effect("catchFilter with Filter", () =>
      Effect.gen(function*() {
        const filter = Filter.make((error: string) =>
          error === "boom"
            ? Result.succeed(error)
            : Result.fail(error)
        )
        const result = yield* Channel.fail("boom").pipe(
          Channel.catchFilter(filter, (error) => Channel.succeed(`recovered: ${error}`)),
          Channel.runCollect
        )
        assert.deepStrictEqual(result, ["recovered: boom"])
      }))

    it.effect("catchCauseFilter with Filter", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fail("boom").pipe(
          Channel.catchCauseFilter(
            Cause.findError as any,
            (error) => Channel.succeed(`recovered: ${error}`)
          ),
          Channel.runCollect
        )
        assert.deepStrictEqual(result, ["recovered: boom"])
      }))

    it.effect("catchTag orElse", () =>
      Effect.gen(function*() {
        const result = yield* Channel.catchTag(
          Channel.fail(new ValidationError({ field: "email" })) as Channel.Channel<
            never,
            HttpError | ValidationError,
            never
          >,
          "HttpError",
          () => Channel.succeed("http"),
          () => Channel.succeed("fallback")
        )
          .pipe(Channel.runCollect)
        assert.deepStrictEqual(result, ["fallback"])
      }))

    it.effect("catchReason orElse", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fail(
          new AiError({ reason: new QuotaExceededError({ limit: 100 }) })
        ).pipe(
          Channel.catchReason(
            "AiError",
            "RateLimitError",
            (reason) => Channel.succeed(`retry: ${reason.retryAfter}`),
            (reason) => Channel.succeed(`quota: ${reason.limit}`)
          ),
          Channel.runCollect
        )
        assert.deepStrictEqual(result, ["quota: 100"])
      }))

    it.effect("catchReason ignores non-matching parent tag", () =>
      Effect.gen(function*() {
        const error = new OtherError({ message: "test" })
        const exit = yield* (Channel.fail(error) as Channel.Channel<never, AiError | OtherError, never>).pipe(
          Channel.catchReason(
            "AiError",
            "RateLimitError",
            () => Channel.succeed("no"),
            () => Channel.succeed("orElse")
          ),
          Channel.runCollect,
          Effect.exit
        )
        assertExitFailure(exit, Cause.fail(error))
      }))

    it.effect("catchReasons orElse", () =>
      Effect.gen(function*() {
        const result = yield* Channel.fail(
          new AiError({ reason: new RateLimitError({ retryAfter: 60 }) })
        ).pipe(
          Channel.catchReasons(
            "AiError",
            {
              QuotaExceededError: (reason) => Channel.succeed(`quota: ${reason.limit}`)
            },
            (reason) => Channel.succeed(`fallback: ${reason._tag}`)
          ),
          Channel.runCollect
        )
        assert.deepStrictEqual(result, ["fallback: RateLimitError"])
      }))
  })

  describe("finalizer defect at channel end", () => {
    const channel: Channel.Channel<readonly [number], string> = Channel.succeed([1] as const).pipe(
      Channel.ensuring(Effect.die("finalizer"))
    )

    it.effect("catchCause observes the defect", () =>
      Effect.gen(function*() {
        let caught: Cause.Cause<string> | undefined
        const result = yield* channel.pipe(
          Channel.catchCause((cause) => {
            caught = cause
            return Channel.succeed("recovered")
          }),
          Channel.runCollect
        )
        assert.deepStrictEqual(result, [[1], "recovered"])
        assert.deepStrictEqual(caught, Cause.die("finalizer"))
      }))

    it.effect("fromWritableStream aborts when closeOnDone is false", () =>
      Effect.gen(function*() {
        let abortReason: unknown = undefined
        const exit = yield* channel.pipe(
          Channel.pipeToOrFail(Channel.fromWritableStream<never, string, number>({
            evaluate: () =>
              new WritableStream({
                abort(reason) {
                  abortReason = reason
                }
              }),
            onError: String,
            closeOnDone: false
          })),
          Channel.runDrain,
          Effect.exit
        )
        assertExitFailure(exit, Cause.die("finalizer"))
        assert.deepStrictEqual(abortReason, Cause.die("finalizer"))
      }))

    it.live("fromTransformStream fails when closeOnDone is false", () =>
      Effect.gen(function*() {
        const exit = yield* channel.pipe(
          Channel.pipeToOrFail(
            Channel.fromTransformStream<never, number, number, string>({
              evaluate: () => new TransformStream(),
              onError: String,
              closeOnDone: false
            }).pipe(Channel.catchCause(() => Channel.succeed("recovered")))
          ),
          Channel.runDrain,
          Effect.timeout("1 second"),
          Effect.exit
        )
        assertExitFailure(exit, Cause.die("finalizer"))
      }))
  })

  describe("typed recovery with mixed causes", () => {
    class MixedError extends Data.TaggedError("MixedError") {}
    const error = new MixedError()
    const defect = new Error("boom")
    const recovered = Channel.succeed("recovered")
    const failOnce = (self: Channel.Channel<never, MixedError, never>) => {
      let attempts = 0
      return Channel.suspend(() => attempts++ === 0 ? self : Channel.succeed("retried"))
    }
    const recoveries: Record<
      string,
      (self: Channel.Channel<never, MixedError, never>) => Channel.Channel<unknown, unknown, unknown>
    > = {
      catch: (self) => Channel.catch(self, () => recovered),
      catchTag: (self) => Channel.catchTag(self, "MixedError", () => recovered),
      catchIf: (self) => Channel.catchIf(self, () => true, () => recovered),
      catchFilter: (self) => Channel.catchFilter(self, Result.succeed, () => recovered),
      ignore: (self) => Channel.ignore(self),
      retry: (self) => Channel.retry(failOnce(self), Schedule.recurs(1))
    }
    const failWith = (...reasons: Array<Cause.Reason<MixedError>>) => Channel.failCause(Cause.fromReasons(reasons))
    const reasonsOf = (exit: Exit.Exit<unknown, unknown>) =>
      Exit.isSuccess(exit) ? exit : exit.cause.reasons.map((reason) =>
        reason._tag === "Fail"
          ? ["Fail", reason.error]
          : reason._tag === "Die"
          ? ["Die", reason.defect]
          : ["Interrupt", reason.fiberId]
      )

    it.effect("defects take precedence over typed errors", () =>
      Effect.gen(function*() {
        for (const [name, recover] of Object.entries({ ...recoveries, orDie: Channel.orDie })) {
          const failAndDie = yield* recover(failWith(Cause.makeFailReason(error), Cause.makeDieReason(defect))).pipe(
            Channel.runDrain,
            Effect.exit
          )
          assert.deepStrictEqual(reasonsOf(failAndDie), [["Die", error], ["Die", defect]], name)

          const failInterruptAndDie = yield* recover(failWith(
            Cause.makeFailReason(error),
            Cause.makeInterruptReason(1),
            Cause.makeDieReason(defect)
          )).pipe(Channel.runDrain, Effect.exit)
          assert.deepStrictEqual(
            reasonsOf(failInterruptAndDie),
            [["Die", error], ["Interrupt", 1], ["Die", defect]],
            name
          )
        }
      }))

    it.effect("interrupts beside a typed error do not block recovery", () =>
      Effect.gen(function*() {
        for (const [name, recover] of Object.entries(recoveries)) {
          const exit = yield* recover(failWith(Cause.makeFailReason(error), Cause.makeInterruptReason(1))).pipe(
            Channel.runDrain,
            Effect.exit
          )
          assert.isTrue(Exit.isSuccess(exit), name)
        }
      }))

    it.effect("unmatched handlers keep the original cause", () =>
      Effect.gen(function*() {
        class ReasonError extends Data.TaggedError("ReasonError")<{
          readonly reason: MixedError | { readonly _tag: "Other" }
        }> {}
        const cause = Cause.fromReasons([
          Cause.makeFailReason(new ReasonError({ reason: error })),
          Cause.makeInterruptReason(1)
        ]).pipe(Cause.annotate(
          Context.make(Cause.StackTrace, { name: "query", stack: () => undefined, parent: undefined })
        ))
        const self = Channel.failCause(cause)
        const unmatched: Record<string, Channel.Channel<unknown, unknown, unknown>> = {
          catchIf: Channel.catchIf(self, () => false, () => recovered),
          catchFilter: Channel.catchFilter(self, Result.fail, () => recovered),
          catchReason: Channel.catchReason(self, "ReasonError", "Other", () => recovered),
          catchReasons: Channel.catchReasons(self, "ReasonError", { Other: () => recovered })
        }
        for (const [name, channel] of Object.entries(unmatched)) {
          assert.deepStrictEqual(yield* Effect.exit(Channel.runDrain(channel)), Exit.failCause(cause), name)
        }
      }))

    it.effect("error mapping keeps defects and interrupts", () =>
      Effect.gen(function*() {
        const exit = yield* failWith(
          Cause.makeFailReason(error),
          Cause.makeInterruptReason(1),
          Cause.makeDieReason(defect)
        ).pipe(Channel.mapError(() => "mapped"), Channel.runDrain, Effect.exit)
        assert.deepStrictEqual(reasonsOf(exit), [["Fail", "mapped"], ["Interrupt", 1], ["Die", defect]])
      }))
  })

  describe("unwrapReason", () => {
    class RateLimitError extends Data.TaggedError("RateLimitError")<{
      readonly retryAfter: number
    }> {}

    class QuotaExceededError extends Data.TaggedError("QuotaExceededError")<{
      readonly limit: number
    }> {}

    class AiError extends Data.TaggedError("AiError")<{
      readonly reason: RateLimitError | QuotaExceededError
    }> {}

    class OtherError extends Data.TaggedError("OtherError")<{
      readonly message: string
    }> {}

    it.effect("extracts reason into error channel", () =>
      Effect.gen(function*() {
        const reason = new RateLimitError({ retryAfter: 60 })
        const exit = yield* Channel.fail(new AiError({ reason })).pipe(
          Channel.unwrapReason("AiError"),
          Channel.runDrain,
          Effect.exit
        )
        assertExitFailure(exit, Cause.fail(reason))
      }))

    it.effect("extracts second reason type", () =>
      Effect.gen(function*() {
        const reason = new QuotaExceededError({ limit: 100 })
        const exit = yield* Channel.fail(new AiError({ reason })).pipe(
          Channel.unwrapReason("AiError"),
          Channel.runDrain,
          Effect.exit
        )
        assertExitFailure(exit, Cause.fail(reason))
      }))

    it.effect("preserves other errors", () =>
      Effect.gen(function*() {
        const error = new OtherError({ message: "test" })
        const exit = yield* (Channel.fail(error) as Channel.Channel<never, AiError | OtherError, never>).pipe(
          Channel.unwrapReason("AiError"),
          Channel.runDrain,
          Effect.exit
        )
        assertExitFailure(exit, Cause.fail(error))
      }))

    it.effect("keeps the other errors in the cause", () =>
      Effect.gen(function*() {
        const reason = new RateLimitError({ retryAfter: 60 })
        const other = Cause.makeFailReason(new OtherError({ message: "test" }))
        const exit = yield* Channel.failCause(
          Cause.fromReasons<AiError | OtherError>([Cause.makeFailReason(new AiError({ reason })), other])
        ).pipe(
          Channel.unwrapReason("AiError"),
          Channel.runDrain,
          Effect.exit
        )
        assertExitFailure(exit, Cause.fromReasons<RateLimitError | OtherError>([Cause.makeFailReason(reason), other]))
      }))
  })

  describe("runIntoPubSubArray", () => {
    it.effect("stops pulling and finalizes when the PubSub is shut down", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        let pulled = 0
        let finalized = false
        const result = yield* Channel.fromIterableArray([1, 2, 3], 1).pipe(
          Channel.concat(Channel.end("done")),
          Channel.mapEffect((chunk) => {
            pulled++
            return chunk[0] === 1 ? Effect.as(PubSub.shutdown(pubsub), chunk) : Effect.succeed(chunk)
          }),
          Channel.ensuring(Effect.sync(() => {
            finalized = true
          })),
          Channel.runIntoPubSubArray(pubsub)
        )
        assert.strictEqual(pulled, 1)
        assert.strictEqual(finalized, true)
        assert.isUndefined(result)
      }))

    it.effect("stops pulling and preserves buffered messages when the PubSub is ended", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const subscription = yield* PubSub.subscribe(pubsub)
        let pulled = 0
        let finalized = false
        const result = yield* Channel.fromIterableArray([1, 2, 3], 1).pipe(
          Channel.concat(Channel.end("done")),
          Channel.mapEffect((chunk) => {
            pulled++
            return chunk[0] === 2 ? Effect.as(PubSub.end(pubsub, 0), chunk) : Effect.succeed(chunk)
          }),
          Channel.ensuring(Effect.sync(() => {
            finalized = true
          })),
          Channel.runIntoPubSubArray(pubsub, { shutdownOnEnd: true })
        )
        assert.strictEqual(pulled, 2)
        assert.strictEqual(finalized, true)
        assert.isUndefined(result)
        assert.strictEqual(yield* PubSub.take(subscription), 1)
        assert.strictEqual(yield* PubSub.take(subscription), 0)
      }))

    it.effect("discards the done value when the channel completes", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const subscription = yield* PubSub.subscribe(pubsub)
        const result = yield* Channel.fromIterableArray([1, 2], 2).pipe(
          Channel.concat(Channel.end("done")),
          Channel.runIntoPubSubArray(pubsub)
        )
        assert.isUndefined(result)
        assert.deepStrictEqual(yield* PubSub.takeAll(subscription), [1, 2])
      }))
  })
})

// The scheduler is asked whether to yield once for each fiber run-loop operation.
const countOps = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<number, E> =>
  Effect.suspend(() => {
    let ops = 0
    const scheduler: Scheduler.Scheduler = {
      executionMode: "sync",
      makeDispatcher: () => new Scheduler.MixedScheduler("sync").makeDispatcher(),
      shouldYield: () => {
        ops++
        return false
      }
    }
    return Effect.map(Effect.provideService(effect, Scheduler.Scheduler, scheduler), () => ops)
  })
