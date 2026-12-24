import { assert, describe, it } from "@effect/vitest"
import {
  assertExitFailure,
  assertExitSuccess,
  assertNone,
  assertSome,
  deepStrictEqual,
  strictEqual
} from "@effect/vitest/utils"
import {
  Array,
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  PubSub,
  Queue,
  Ref,
  Result,
  Sink,
  Stream
} from "effect"
import { constTrue, pipe } from "effect/Function"
import { TestClock } from "effect/testing"

describe("Sink", () => {
  describe("constructors", () => {
    it.effect("make uses the pipeline success value as the sink result", () =>
      Effect.gen(function*() {
        const sink = Sink.make<number>()(Stream.runSum)
        const exit = yield* Effect.exit(Stream.run(Stream.make(1, 2, 3), sink))
        assertExitSuccess(exit, 6)
      }))

    it.effect("fromWritableStream - aborts instead of closing on upstream failure", () =>
      Effect.gen(function*() {
        const error = new Error("upstream failed")
        let abortReason: unknown = undefined
        let closes = 0
        const writable = new WritableStream<number>({
          close() {
            closes++
          },
          abort(reason) {
            abortReason = reason
          }
        })
        const exit = yield* Stream.make(1).pipe(
          Stream.concat(Stream.fail(error)),
          Stream.run(Sink.fromWritableStream({
            evaluate: () => writable,
            onError: (cause) => cause
          })),
          Effect.exit
        )

        assertExitFailure(exit, Cause.fail(error))
        strictEqual(closes, 0)
        deepStrictEqual(Cause.squash(abortReason as Cause.Cause<Error>), error)
      }))

    it.effect("fromWritableStream - pipeThrough aborts with the upstream failure", () =>
      Effect.gen(function*() {
        const error = new Error("upstream failed")
        let abortReason: unknown = undefined
        let closes = 0
        const writable = new WritableStream<number>({
          close() {
            closes++
          },
          abort(reason) {
            abortReason = reason
          }
        })
        const exit = yield* Stream.make(1).pipe(
          Stream.concat(Stream.fail(error)),
          Stream.pipeThrough(Sink.fromWritableStream({
            evaluate: () => writable,
            onError: (cause) => cause
          })),
          Stream.runDrain,
          Effect.exit
        )

        assertExitFailure(exit, Cause.fail(error))
        strictEqual(closes, 0)
        deepStrictEqual(abortReason, Cause.fail(error))
      }))

    it.effect("fromWritableStream - aborts instead of closing on interruption", () =>
      Effect.gen(function*() {
        const started = yield* Deferred.make<void>()
        let abortReason: unknown = undefined
        let closes = 0
        const writable = new WritableStream<number>({
          close() {
            closes++
          },
          abort(reason) {
            abortReason = reason
          }
        })
        const sink = Sink.fromWritableStream({
          evaluate: () => writable,
          onError: (cause) => cause
        })
        const fiber = yield* Stream.fromEffect(
          Deferred.succeed(started, void 0).pipe(Effect.andThen(Effect.never))
        ).pipe(
          Stream.run(sink),
          Effect.forkChild
        )

        yield* Deferred.await(started)
        yield* Fiber.interrupt(fiber)

        strictEqual(closes, 0)
        strictEqual(abortReason === undefined, false)
      }))

    it.effect("fromWritableStream - fails when the destination errors during an upstream read", () =>
      Effect.gen(function*() {
        const error = new Error("destination failed")
        const pending = yield* Deferred.make<void>()
        let controller!: WritableStreamDefaultController
        let cancels = 0
        const readable = new ReadableStream<string>({
          pull() {
            Deferred.doneUnsafe(pending, Effect.void)
          },
          cancel() {
            cancels++
          }
        }, { highWaterMark: 0 })
        const writable = new WritableStream<string>({
          start(c) {
            controller = c
          }
        })
        const fiber = yield* Stream.fromReadableStream({ evaluate: () => readable, onError: (cause) => cause }).pipe(
          Stream.run(Sink.fromWritableStream({ evaluate: () => writable, onError: (cause) => ({ cause }) })),
          Effect.forkChild
        )

        yield* Deferred.await(pending)
        controller.error(error)
        const exit = yield* Fiber.await(fiber)

        assertExitFailure(exit, Cause.fail({ cause: error }))
        strictEqual(cancels, 1)
        strictEqual(readable.locked, false)
        strictEqual(writable.locked, false)
      }))

    const assertStopsOnClose = Effect.fnUntraced(function*(
      sink: Sink.Sink<void, number>,
      close: Effect.Effect<unknown>
    ) {
      let pulled = 0
      let finalized = false
      const fiber = yield* Stream.fromEffectRepeat(Effect.map(Effect.sleep("10 millis"), () => ++pulled)).pipe(
        Stream.ensuring(Effect.sync(() => {
          finalized = true
        })),
        Stream.run(sink),
        Effect.forkChild
      )
      yield* TestClock.adjust("15 millis")
      strictEqual(pulled, 1)
      yield* close
      yield* TestClock.adjust("1 second")
      assert.isAtMost(pulled, 2)
      strictEqual(finalized, true)
      deepStrictEqual(fiber.pollUnsafe(), Exit.void)
    })

    it.effect("fromQueue - stops pulling when the queue is ended or shut down", () =>
      Effect.gen(function*() {
        const ended = yield* Queue.unbounded<number, Cause.Done>()
        yield* assertStopsOnClose(Sink.fromQueue(ended), Queue.end(ended))

        const shutDown = yield* Queue.unbounded<number, Cause.Done>()
        yield* assertStopsOnClose(Sink.fromQueue(shutDown), Queue.shutdown(shutDown))
      }))

    it.effect("fromQueue - transduce ends when the queue is closed", () =>
      Effect.gen(function*() {
        const queue = yield* Queue.unbounded<number, Cause.Done>()
        yield* Queue.shutdown(queue)
        const result = yield* Stream.make(1, 2).pipe(
          Stream.rechunk(1),
          Stream.transduce(Sink.fromQueue(queue)),
          Stream.take(10),
          Stream.runCollect
        )
        strictEqual(result.length, 3)
      }))

    it.effect("fromPubSub - stops pulling when the PubSub is ended or shut down", () =>
      Effect.gen(function*() {
        const ended = yield* PubSub.unbounded<number>()
        yield* assertStopsOnClose(Sink.fromPubSub(ended), PubSub.end(ended, 0))

        const shutDown = yield* PubSub.unbounded<number>()
        yield* assertStopsOnClose(Sink.fromPubSub(shutDown), PubSub.shutdown(shutDown))
      }))

    it.effect("fromQueue and fromPubSub - keep pulling when a dropping target is full", () =>
      Effect.gen(function*() {
        let queuePulled = 0
        const queue = yield* Queue.dropping<number, Cause.Done>(1)
        yield* Stream.range(1, 3).pipe(
          Stream.rechunk(1),
          Stream.tap(() => Effect.sync(() => queuePulled++)),
          Stream.run(Sink.fromQueue(queue))
        )
        strictEqual(queuePulled, 3)
        deepStrictEqual(yield* Queue.collect(queue), [1])

        let pubsubPulled = 0
        const pubsub = yield* PubSub.dropping<number>(1)
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* Stream.range(1, 3).pipe(
          Stream.rechunk(1),
          Stream.tap(() => Effect.sync(() => pubsubPulled++)),
          Stream.run(Sink.fromPubSub(pubsub))
        )
        strictEqual(pubsubPulled, 3)
        deepStrictEqual(yield* PubSub.takeAll(subscription), [1])
      }))
  })

  describe("reduceWhile", () => {
    it.effect("empty", () =>
      Effect.gen(function*() {
        const result = yield* Stream.empty.pipe(
          Stream.transduce(Sink.reduceWhile<number, number>(() => 0, constTrue, (x, y) => x + y)),
          Stream.runCollect
        )
        deepStrictEqual(result, [0])
      }))

    it.effect("termination in the middle", () =>
      Effect.gen(function*() {
        const result = yield* Stream.range(1, 9).pipe(
          Stream.run(Sink.reduceWhile<number, number>(() => 0, (n) => n <= 5, (x, y) => x + y))
        )
        strictEqual(result, 6)
      }))

    it.effect("immediate termination", () =>
      Effect.gen(function*() {
        const result = yield* Stream.range(1, 9).pipe(
          Stream.run(Sink.reduceWhile<number, number>(() => 0, (n) => n <= -1, (x, y) => x + y))
        )
        strictEqual(result, 0)
      }))

    it.effect("no termination", () =>
      Effect.gen(function*() {
        const result = yield* Stream.range(1, 9).pipe(
          Stream.run(Sink.reduceWhile<number, number>(() => 0, (n) => n <= 500, (x, y) => x + y))
        )
        strictEqual(result, 45)
      }))
  })

  describe("reduceWhileArray", () => {
    it.effect("applies the reducer once per non-empty input array", () =>
      Effect.gen(function*() {
        const result = yield* Stream.fromArrays([1, 2, 3]).pipe(
          Stream.run(Sink.reduceWhileArray(() => 0, constTrue, (count) => count + 1))
        )

        strictEqual(result, 1, "the reducer must run once for each input array")
      }))
  })

  describe("reduceWhileEffect", () => {
    it.effect("short circuits", () =>
      Effect.gen(function*() {
        const empty: Stream.Stream<number> = Stream.empty
        const single = Stream.make(1)
        const double = Stream.make(1, 2)
        const failed = Stream.fail("Ouch")
        const run = <E>(stream: Stream.Stream<number, E>) =>
          Ref.make(Array.empty<number>()).pipe(
            Effect.flatMap((ref) =>
              stream.pipe(
                Stream.transduce(Sink.reduceWhileEffect(
                  () => 0,
                  constTrue,
                  (_, y: number) => Effect.as(Ref.update(ref, Array.append(y)), 30)
                )),
                Stream.runCollect,
                Effect.flatMap((exit) =>
                  Ref.get(ref).pipe(
                    Effect.map((result) => [exit, result])
                  )
                )
              )
            ),
            Effect.exit
          )
        const result1 = yield* run(empty)
        const result2 = yield* run(single)
        const result3 = yield* run(double)
        const result4 = yield* run(failed)
        assertExitSuccess(result1, [[0], []])
        assertExitSuccess(result2, [[30], [1]])
        assertExitSuccess(result3, [[30], [1, 2]])
        assertExitFailure(result4, Cause.fail("Ouch"))
      }))
  })

  describe("reduce", () => {
    it.effect("equivalence with Array.reduce", () =>
      Effect.gen(function*() {
        const stream = Stream.range(1, 9)
        const result1 = yield* stream.pipe(Stream.run(Sink.reduce(() => "", (s, n) => s + `${n}`)))
        const result2 = yield* stream.pipe(
          Stream.runCollect,
          Effect.map(Array.reduce("", (s, n) => s + `${n}`))
        )
        strictEqual(result1, result2)
      }))
  })

  describe("foldUntil", () => {
    it.effect("normalizes the maximum element count", () =>
      Effect.gen(function*() {
        const results = yield* Effect.forEach([Number.NaN, -1, 0, 0.5, 1.9, 2.9], (max) =>
          Stream.make(1, 2, 3).pipe(
            Stream.run(Sink.foldUntil(() => 0, max, (count) => Effect.succeed(count + 1)))
          ))
        deepStrictEqual(results, [0, 0, 0, 0, 1, 2])
      }))

    it.effect("zero normalized counts do not evaluate the upstream", () =>
      Effect.gen(function*() {
        let initializations = 0
        const sink = Sink.foldUntil(
          () => {
            initializations++
            return 42
          },
          Number.NaN,
          (state: number) => Effect.succeed(state + 1)
        )

        strictEqual(initializations, 0)
        const result = yield* Stream.fromEffect(Effect.die("upstream evaluated")).pipe(Stream.run(sink))
        strictEqual(result, 42)
        strictEqual(initializations, 1)
      }))
  })

  describe("collect", () => {
    it.effect("collects a large input chunk", () =>
      Effect.gen(function*() {
        const values = Array.makeBy(200000, (i) => i)
        const result = yield* Stream.fromArray(values).pipe(Stream.run(Sink.collect<number>()))
        deepStrictEqual(result, values)
      }))
  })

  describe("take", () => {
    it.effect("collects a large input chunk", () =>
      Effect.gen(function*() {
        const values = Array.makeBy(200000, (i) => i)
        const result = yield* Stream.fromArray(values).pipe(Stream.run(Sink.take<number>(values.length)))
        deepStrictEqual(result, values)
      }))

    it.effect("normalizes the element count", () =>
      Effect.gen(function*() {
        const results = yield* Effect.all([
          Stream.make(1, 2, 3).pipe(Stream.run(Sink.take(Number.NaN))),
          Stream.make(1, 2, 3).pipe(Stream.run(Sink.take(-1))),
          Stream.make(1, 2, 3).pipe(Stream.run(Sink.take(1.9)))
        ])
        deepStrictEqual(results, [[], [], [1]])
      }))

    it.effect("respects the given limit", () =>
      Effect.gen(function*() {
        const stream = Stream.make(1, 2, 3, 4).pipe(
          Stream.transduce(Sink.take<number>(3))
        )
        const result = yield* Stream.runCollect(stream)
        deepStrictEqual(
          result,
          [[1, 2, 3], [4]]
        )
      }))

    it.effect("produces empty trailing chunks", () =>
      Effect.gen(function*() {
        const stream = Stream.make(1, 2, 3, 4).pipe(
          Stream.transduce(Sink.take<number>(4))
        )
        const result = yield* Stream.runCollect(stream)
        deepStrictEqual(
          result,
          [[1, 2, 3, 4], []]
        )
      }))

    it.effect("produces an empty chunk for empty input", () =>
      Effect.gen(function*() {
        const stream = Stream.empty.pipe(
          Stream.transduce(Sink.take<number>(3))
        )
        const result = yield* Stream.runCollect(stream)
        deepStrictEqual(result, [[]])
      }))
  })

  describe("takeWhile", () => {
    it.effect("takeWhile", () =>
      Effect.gen(function*() {
        const result = yield* Stream.make(1, 2, 3, 4).pipe(
          Stream.run(Sink.takeWhile((n) => n < 3))
        )
        deepStrictEqual(result, [1, 2])
      }))

    it.effect("takeWhileFilter", () =>
      Effect.gen(function*() {
        const result = yield* Stream.make(1, 2, 3, 4).pipe(
          Stream.run(Sink.takeWhileFilter((n) => n < 3 ? Result.succeed(n * 2) : Result.failVoid))
        )
        deepStrictEqual(result, [2, 4])
      }))

    it.effect("takeWhileFilter consumes the first failing input", () =>
      Effect.gen(function*() {
        const result = yield* Stream.make(1, 2, 3, 4).pipe(
          Stream.transduce(Sink.takeWhileFilter((n) => n < 3 ? Result.succeed(n) : Result.failVoid)),
          Stream.runCollect
        )
        deepStrictEqual(result, [[1, 2], [], []])
      }))

    it.effect("takeWhileEffect", () =>
      Effect.gen(function*() {
        const result = yield* Stream.make(1, 2, 3, 4).pipe(
          Stream.run(Sink.takeWhileEffect((n) => Effect.succeed(n < 3)))
        )
        deepStrictEqual(result, [1, 2])
      }))

    it.effect("takeWhileFilterEffect", () =>
      Effect.gen(function*() {
        const result = yield* Stream.make(1, 2, 3, 4).pipe(
          Stream.run(Sink.takeWhileFilterEffect((n) => Effect.succeed(n < 3 ? Result.succeed(n + 1) : Result.failVoid)))
        )
        deepStrictEqual(result, [2, 3])
      }))

    it.effect("takeWhileFilterEffect consumes the first failing input", () =>
      Effect.gen(function*() {
        const result = yield* Stream.make(1, 2, 3, 4).pipe(
          Stream.transduce(
            Sink.takeWhileFilterEffect((n) => Effect.succeed(n < 3 ? Result.succeed(n) : Result.failVoid))
          ),
          Stream.runCollect
        )
        deepStrictEqual(result, [[1, 2], [], []])
      }))
  })

  describe("takeUntil", () => {
    it.effect("takeUntil preserves leftovers and stops at the match", () =>
      Effect.gen(function*() {
        const result = yield* Stream.make(1, 2, 3, 4).pipe(
          Stream.concat(Stream.fail("pulled past the match")),
          Stream.transduce(Sink.takeUntil((n) => n % 2 === 0)),
          Stream.take(2),
          Stream.runCollect
        )
        deepStrictEqual(result, [[1, 2], [3, 4]])
      }))

    it.effect("takeUntilEffect preserves leftovers and stops at the match", () =>
      Effect.gen(function*() {
        for (const chunkSize of [1, 4]) {
          const inputs: Array<number> = []
          const result = yield* Stream.make(1, 2, 3, 4).pipe(
            Stream.rechunk(chunkSize),
            Stream.concat(Stream.fail("pulled past the match")),
            Stream.transduce(Sink.takeUntilEffect((n) =>
              Effect.sync(() => {
                inputs.push(n)
                return n % 2 === 0
              })
            )),
            Stream.take(2),
            Stream.runCollect
          )
          deepStrictEqual(result, [[1, 2], [3, 4]])
          deepStrictEqual(inputs, [1, 2, 3, 4])
        }
      }))
  })

  describe("withDuration", () => {
    it.effect("uses monotonic time when wall time moves backward", () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(1_000)
        const [, duration] = yield* Stream.empty.pipe(
          Stream.run(
            Sink.fromEffect(Effect.gen(function*() {
              yield* TestClock.adjust("100 millis")
              yield* TestClock.setTime(0)
            })).pipe(Sink.withDuration)
          )
        )

        strictEqual(Duration.toMillis(duration), 100)
      }))
  })

  describe("flatMap", () => {
    it.effect("preserves leftovers when the next sink consumes no input", () =>
      Effect.gen(function*() {
        const sink = Sink.take<number>(1).pipe(
          Sink.flatMap(() => Sink.take<number>(0)),
          Sink.flatMap(() => Sink.collect<number>())
        )
        const result = yield* Stream.fromArrays([1, 2, 3], [4, 5]).pipe(Stream.run(sink))
        deepStrictEqual(result, [2, 3, 4, 5], "pending leftovers should be preserved")
      }))

    it.effect("flatMap - empty input", () =>
      Effect.gen(function*() {
        const sink = pipe(Sink.head<number>(), Sink.flatMap(Sink.succeed))
        const result = yield* pipe(Stream.empty, Stream.run(sink))
        assertNone(result)
      }))

    it.effect("flatMap - non-empty input", () =>
      Effect.gen(function*() {
        const sink = pipe(Sink.head<number>(), Sink.flatMap(Sink.succeed))
        const result = yield* pipe(Stream.make(1, 2, 3), Stream.run(sink))
        assertSome(result, 1)
      }))

    it.effect("flatMap - with leftovers", () =>
      Effect.gen(function*() {
        const chunks = Array.make(
          Array.make(1, 2),
          Array.make(3, 4, 5),
          Array.empty<number>(),
          Array.make(7, 8, 9, 10)
        )
        const sink = pipe(
          Sink.head<number>(),
          Sink.flatMap((head) =>
            pipe(
              Sink.count,
              Sink.map((count) => [head, count] as const)
            )
          )
        )
        const [option, count] = yield* pipe(Stream.fromArrays(...chunks), Stream.run(sink))
        deepStrictEqual(option, Array.head(Array.flatten(chunks)))
        strictEqual(
          count + Option.match(option, {
            onNone: () => 0,
            onSome: () => 1
          }),
          chunks.flat().length
        )
      }))
  })
})
