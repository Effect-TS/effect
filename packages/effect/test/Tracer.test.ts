import { describe, it } from "@effect/vitest"
import { Cause, Context, Duration, Effect, Exit, Fiber, Layer, Logger, References, Scheduler, Tracer } from "effect"
import { HttpBody, HttpClient, HttpClientResponse } from "effect/http"
import { OtlpSerialization, OtlpTracer } from "effect/observability"
import { Assert, TestClock } from "effect/testing"
import type { Span } from "effect/Tracer"
import { collectGarbage } from "./utils/gc.ts"

const getParent = (span: Tracer.Span): Tracer.AnySpan => {
  if (span.parent._tag === "None") {
    throw new Error("Expected parent span")
  }
  return span.parent.value
}

const makeOtlpTracerLayer = (serialization: Layer.Layer<OtlpSerialization.OtlpSerialization>) =>
  OtlpTracer.layer({
    url: "http://localhost:4318/v1/traces",
    resource: {
      serviceName: "test-service"
    }
  }).pipe(
    Layer.provide(serialization),
    Layer.provide(Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => Effect.succeed(HttpClientResponse.fromWeb(request, new Response())))
    ))
  )

const otlpTracerLayer = makeOtlpTracerLayer(OtlpSerialization.layerJson)

const makeRootAndChildSpans = Effect.gen(function*() {
  const root = yield* Effect.withSpan(Effect.currentSpan, "root")
  const child = yield* Effect.withSpan(Effect.currentSpan, "child", { parent: root })
  return [root, child] as const
})

const assertSpanIdentifiers = (root: Tracer.Span, child: Tracer.Span) => {
  Assert.match(root.traceId, /^[0-9a-f]{32}$/)
  Assert.match(root.spanId, /^[0-9a-f]{16}$/)
  Assert.strictEquals(child.traceId, root.traceId)
  Assert.match(child.spanId, /^[0-9a-f]{16}$/)
}

describe("Tracer", () => {
  describe("span identifiers", () => {
    it.effect("generates native span identifiers", () =>
      Effect.gen(function*() {
        const [root, child] = yield* makeRootAndChildSpans
        assertSpanIdentifiers(root, child)
      }))

    it.effect("generates OTLP span identifiers", () =>
      Effect.gen(function*() {
        const [root, child] = yield* makeRootAndChildSpans
        Assert.notInstanceOf(root, Tracer.NativeSpan)
        Assert.notInstanceOf(child, Tracer.NativeSpan)
        assertSpanIdentifiers(root, child)
      }).pipe(Effect.provide(otlpTracerLayer)))
  })

  describe("Effect.withSpan", () => {
    it.effect("should capture only the span frame for a string failure", () =>
      Effect.gen(function*() {
        const cause = yield* Effect.fail("boom").pipe(
          Effect.withSpan("test"),
          Effect.sandbox,
          Effect.flip
        )

        const errors = Cause.prettyErrors(cause)
        Assert.strictEquals(errors.length, 1)
        Assert.match(errors[0].stack!, /^Error: boom\n    at test \(.*Tracer\.test\.ts:\d+:\d+\)$/)
      }))

    it.effect("should capture the stack trace", () =>
      Effect.gen(function*() {
        const error = new Error("boom")
        const errorSite = error.stack?.split("\n")[1]?.trim()
        Assert.defined(errorSite)
        const cause = yield* Effect.die(error).pipe(
          Effect.withSpan("C", {
            annotations: Tracer.DisablePropagation.context(true)
          }),
          Effect.sandbox,
          Effect.flip
        )

        Assert.includes(Cause.pretty(cause), errorSite)
      }))

    it.effect("should set the parent span", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A"),
          Effect.withSpan("B")
        )

        Assert.strictEquals(span.name, "A")
        Assert.strictEquals((getParent(span) as Span).name, "B")
      }))

    it.effect("should override the parent span when root is set to true", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A", { root: true }),
          Effect.withSpan("B")
        )

        Assert.strictEquals(span.name, "A")
        Assert.isNone(span.parent)
      }))

    it.effect("should set an external parent span", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A", {
            parent: {
              _tag: "ExternalSpan",
              spanId: "000",
              traceId: "111",
              sampled: true,
              annotations: Context.empty()
            }
          })
        )

        Assert.strictEquals(span.name, "A")
        Assert.strictEquals(getParent(span).spanId, "000")
      }))

    it.effect("should still apply minimum trace level with sampled parent spans", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A", {
            parent: Tracer.externalSpan({
              spanId: "000",
              traceId: "111",
              sampled: true
            }),
            level: "Info"
          }),
          Effect.provideService(Tracer.MinimumTraceLevel, "Error")
        )

        Assert.strictEquals(span.sampled, false)
      }))

    it.effect("should not set the parent span when none exists", () =>
      Effect.gen(function*() {
        const span = yield* Effect.withSpan(Effect.currentSpan, "A")

        Assert.strictEquals(span.name, "A")
        Assert.isNone(span.parent)
        Assert.isUndefined(span.attributes.get("code.stacktrace"))
      }))

    it.effect("should preserve nested span context with OtlpTracer", () =>
      Effect.gen(function*() {
        const innerEffect = Effect.succeed(42).pipe(
          Effect.withSpan("child-span", {
            attributes: {
              "test": "child"
            }
          })
        )

        const result = yield* innerEffect.pipe(
          Effect.withSpan("parent-span", {
            attributes: {
              "test": "parent"
            }
          })
        )

        Assert.strictEquals(result, 42)
      }).pipe(
        Effect.provide(otlpTracerLayer)
      ))

    it.effect("should set the correct start and end time", () =>
      Effect.gen(function*() {
        const spanFiber = yield* Effect.currentSpan.pipe(
          Effect.delay("1 second"),
          Effect.withSpan("A"),
          Effect.forkChild
        )

        yield* TestClock.adjust("2 seconds")

        const span = yield* Fiber.join(spanFiber)

        Assert.strictEquals(span.name, "A")
        Assert.strictEquals(span.status.startTime, 0n)
        Assert.strictEquals((span.status as any)["endTime"], 1000000000n)
        Assert.strictEquals(span.status._tag, "Ended")
      }))

    it.effect("should capture logs as span events", () =>
      Effect.gen(function*() {
        yield* TestClock.adjust(Duration.millis(0.01))

        const [span, fiberId] = yield* Effect.log("event").pipe(
          Effect.andThen(Effect.all([Effect.currentSpan, Effect.fiberId])),
          Effect.withSpan("A")
        )

        Assert.strictEquals(span.name, "A")
        Assert.isNone(span.parent)
        Assert.equals((span as Tracer.NativeSpan).events, [
          ["event", 10_000n, {
            "effect.fiberId": fiberId,
            "effect.logLevel": "INFO"
          }]
        ])
      }))

    it.effect("should attach attributes and kind to the current span", () =>
      Effect.gen(function*() {
        const result = yield* Effect.succeed(42).pipe(
          Effect.withSpan("test-span", {
            attributes: {
              "code.filepath": "test.ts",
              "code.lineno": 1
            }
          })
        )

        Assert.strictEquals(result, 42)
      }))
  })

  describe("Effect.fn", () => {
    it.effect("ends its span under the caller's tracer context and restores the caller's frame", () => {
      let active: string | undefined
      const endedUnder: Array<[string, string | undefined]> = []
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options)
          const end = span.end
          span.end = (endTime, exit) => {
            endedUnder.push([span.name, active])
            end.call(span, endTime, exit)
          }
          return span
        },
        context(primitive, fiber) {
          const previous = active
          active = fiber.cache.span?._tag === "Span" ? fiber.cache.span.name : undefined
          try {
            return primitive["~effect/Effect/evaluate"](fiber)
          } finally {
            active = previous
          }
        }
      })
      const inner = Effect.fn("inner")(() => References.CurrentStackFrame)
      return Effect.gen(function*() {
        const outerFrame = yield* References.CurrentStackFrame
        const frame = yield* inner()
        Assert.strictEquals(frame?.parent?.parent, outerFrame)
        Assert.strictEquals(yield* References.CurrentStackFrame, outerFrame)
      }).pipe(
        Effect.withSpan("outer"),
        Effect.withTracer(tracer),
        Effect.map(() => Assert.equals(endedUnder, [["inner", "outer"], ["outer", undefined]]))
      )
    })
  })

  describe("ended spans", () => {
    it.effect("ignores mutations after end", () =>
      Effect.gen(function*() {
        const span = (yield* Effect.makeSpan("A")) as Tracer.NativeSpan
        span.end(1n, Exit.void)
        const ended = span.status

        span.attribute("late", true)
        span.event("late", 2n)
        span.end(3n, Exit.fail("late"))

        Assert.strictEquals(span.status, ended)
        Assert.isFalse(span.attributes.has("late"))
        Assert.equals(span.events, [])
      }))

    it.effect.skipIf(process.versions.bun !== undefined || process.versions.deno !== undefined)(
      "are not retained by finished fibers",
      () =>
        Effect.gen(function*() {
          let fiber: Fiber.Fiber<void> | undefined
          let reference: WeakRef<object> | undefined
          yield* Effect.gen(function*() {
            const value = {}
            reference = new WeakRef(value)
            fiber = yield* Effect.forkChild(Effect.void.pipe(Effect.withSpan("child")))
            yield* Fiber.join(fiber)
            return value
          }).pipe(Effect.withSpan("parent"), Effect.asVoid)
          yield* collectGarbage
          Assert.defined(fiber)
          Assert.isUndefined(reference!.deref())
        })
    )
  })

  describe("Effect.annotateSpans", () => {
    it.effect("should allow adding span attributes as key/value pairs", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A"),
          Effect.annotateSpans("key", "value")
        )

        Assert.strictEquals(span.name, "A")
        Assert.isNone(span.parent)
        Assert.strictEquals(span.attributes.get("key"), "value")
      }))

    it.effect("should allow adding span attributes as a record", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A"),
          Effect.annotateSpans({
            key: "value",
            key2: "value2"
          })
        )

        Assert.strictEquals(span.attributes.get("key"), "value")
        Assert.strictEquals(span.attributes.get("key2"), "value2")
      }))
  })

  describe("Effect.useSpan", () => {
    it.effect("ends the span when the callback throws", () =>
      Effect.gen(function*() {
        const defect = new Error("boom")
        const spans: Array<Tracer.Span> = []
        const tracer = Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options)
            spans.push(span)
            return span
          }
        })

        const exit = yield* Effect.useSpan("A", (): Effect.Effect<never> => {
          throw defect
        }).pipe(Effect.withTracer(tracer), Effect.exit)

        Assert.equals(exit, Exit.die(defect))
        Assert.strictEquals(spans.length, 1)
        const span = spans[0]!
        Assert.strictEquals(span.status._tag, "Ended")
        if (span.status._tag === "Ended") {
          Assert.equals(span.status.exit, Exit.die(defect))
        }
      }))
  })

  describe("interruption as a traced region starts", () => {
    const interruptAtEveryStep = Effect.fnUntraced(function*(
      make: () => Effect.Effect<unknown>,
      check: (spans: ReadonlyArray<Tracer.NativeSpan>, label: string) => void
    ) {
      let started = 0
      for (let ops = 3; ops <= 6; ops++) {
        for (let prefix = 0; prefix < 4; prefix++) {
          for (let yields = 0; yields < 6; yields++) {
            const spans: Array<Tracer.NativeSpan> = []
            const tracer = Tracer.make({
              span(options) {
                const span = new Tracer.NativeSpan(options)
                spans.push(span)
                return span
              }
            })
            let effect = make()
            for (let i = 0; i < prefix; i++) effect = Effect.andThen(Effect.void, effect)
            yield* Effect.gen(function*() {
              const fiber = yield* Effect.forkChild(effect)
              for (let i = 0; i < yields; i++) yield* Effect.yieldNow
              yield* Fiber.interrupt(fiber)
            }).pipe(Effect.withTracer(tracer), Effect.provideService(Scheduler.MaxOpsBeforeYield, ops))
            started += spans.length
            check(spans, `ops ${ops}, prefix ${prefix}, yields ${yields}`)
          }
        }
      }
      Assert.greaterThan(started, 0, "the child never started a span")
    })

    it.effect("ends interrupted spans and restores the parent for outer finalizers", () => {
      let seen: string | undefined
      let checked = 0
      return interruptAtEveryStep(() => {
        seen = undefined
        const finalizer = Effect.flatMap(Effect.orDie(Effect.currentParentSpan), (span) =>
          Effect.sync(() => {
            seen = span._tag === "Span" ? span.name : span.spanId
          }))
        return Effect.withSpan(Effect.ensuring(Effect.withSpan(Effect.never, "inner"), finalizer), "outer")
      }, (spans, label) => {
        for (const span of spans) {
          Assert.strictEquals(span.status._tag, "Ended", span.name + ": " + label)
        }
        if (seen !== undefined) {
          checked++
          Assert.strictEquals(seen, "outer", label)
        }
      }).pipe(Effect.tap(() => Effect.sync(() => Assert.greaterThan(checked, 0, "the outer finalizer never ran"))))
    })
  })

  describe("OtlpTracer span status", () => {
    const exportSpan = (exit: Exit.Exit<unknown, unknown>, afterEnd?: (span: Span) => void) => {
      const exported: Array<OtlpTracer.TraceData> = []
      const layer = makeOtlpTracerLayer(Layer.succeed(OtlpSerialization.OtlpSerialization, {
        traces: (data) => {
          exported.push(data)
          return HttpBody.empty
        },
        metrics: () => HttpBody.empty,
        logs: () => HttpBody.empty
      }))
      return Effect.gen(function*() {
        const span = yield* Effect.makeSpan("test")
        span.end(span.status.startTime + 1n, exit)
        afterEnd?.(span)
      }).pipe(
        Effect.provide(layer),
        Effect.map(() => {
          const spans = exported.flatMap((data) =>
            data.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans))
          )
          Assert.strictEquals(spans.length, 1)
          return spans[0]
        })
      )
    }

    it.effect("leaves an empty cause Unset without a description", () =>
      Effect.gen(function*() {
        const span = yield* exportSpan(Exit.failCause(Cause.empty))
        Assert.equals(span.status, { code: 0 })
        Assert.equals(span.events, [])
        Assert.equals(span.attributes, [])
      }))

    it.effect("leaves interruption Unset with effect.fiber.interrupted", () =>
      Effect.gen(function*() {
        const span = yield* exportSpan(Exit.interrupt())
        Assert.equals(span.status, { code: 0 })
        Assert.equals(span.events, [])
        Assert.equals(span.attributes, [{ key: "effect.fiber.interrupted", value: { boolValue: true } }])
      }))

    it.effect("exports a span once when end is called again", () =>
      Effect.gen(function*() {
        const span = yield* exportSpan(Exit.void, (span) => span.end(span.status.startTime + 2n, Exit.fail("late")))
        Assert.equals(span.status, { code: 0 })
      }))
  })

  describe("Effect.useSpanScoped", () => {
    it.effect("should control span lifetimes with a scope", () =>
      Effect.gen(function*() {
        const span = yield* Effect.scoped(Effect.makeSpanScoped("A"))
        Assert.strictEquals(span.status._tag, "Ended")
        Assert.isUndefined(span.attributes.get("code.stacktrace"))
      }))
  })

  describe("Effect.annotateCurrentSpan", () => {
    it.effect("should allow adding attributes to the current span", () =>
      Effect.gen(function*() {
        yield* Effect.annotateCurrentSpan("key", "value")
        const span = yield* Effect.currentSpan
        Assert.strictEquals(span.attributes.get("key"), "value")
      }).pipe(Effect.withSpan("A")))
  })

  describe("Effect.withParentSpan", () => {
    it("runs continuations after the region under the restored span", () => {
      let active: string | undefined
      const tracer = Tracer.make({
        span: (options) => new Tracer.NativeSpan(options),
        context(primitive, fiber) {
          const previous = active
          active = fiber.cache.span?.spanId
          try {
            return primitive["~effect/Effect/evaluate"](fiber)
          } finally {
            active = previous
          }
        }
      })
      const seen: Array<string | undefined> = []
      const record = Effect.map(() => {
        seen.push(active)
      })
      Effect.runSync(
        Effect.sync(() => undefined).pipe(
          record,
          Effect.withParentSpan(Tracer.externalSpan({ spanId: "child", traceId: "trace" })),
          record,
          Effect.withParentSpan(Tracer.externalSpan({ spanId: "parent", traceId: "trace" })),
          Effect.withTracer(tracer)
        )
      )
      Assert.equals(seen, ["child", "parent"])
    })

    it.effect("should allow setting the parent span for the current span", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan
        Assert.strictEquals(getParent(span).spanId, "456")
      }).pipe(
        Effect.withSpan("A"),
        Effect.withParentSpan({
          _tag: "ExternalSpan",
          traceId: "123",
          spanId: "456",
          sampled: true,
          annotations: Context.empty()
        })
      ))

    it.effect("treats an external span as parent context rather than a recording target", () =>
      Effect.gen(function*() {
        const external = Tracer.externalSpan({ traceId: "trace", spanId: "span" })
        yield* Effect.gen(function*() {
          const outer = (yield* Effect.currentSpan) as Tracer.NativeSpan
          yield* Effect.gen(function*() {
            yield* Effect.log("under external")
            yield* Effect.annotateCurrentSpan("key", "value")
            Assert.isTrue(Cause.isNoSuchElementError(yield* Effect.flip(Effect.currentSpan)))
            Assert.strictEquals(yield* Effect.currentParentSpan, external)
            const child = (yield* Effect.log("under child").pipe(
              Effect.andThen(Effect.currentSpan),
              Effect.withSpan("child")
            )) as Tracer.NativeSpan
            Assert.strictEquals(getParent(child), external)
            Assert.equals(child.events.map(([name]) => name), ["under child"])
          }).pipe(Effect.withParentSpan(external))
          Assert.isFalse(outer.attributes.has("key"))
          Assert.equals(outer.events, [])
        }).pipe(
          Effect.withSpan("outer"),
          Effect.provide(Logger.layer([Logger.tracerLogger]))
        )
        Assert.equals(external, Tracer.externalSpan({ traceId: "trace", spanId: "span" }))
      }))
  })

  describe("Effect.withTracerEnabled", () => {
    it.effect("should allow enabling/disabling the tracer", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A"),
          Effect.withTracerEnabled(false)
        )
        const spanB = yield* Effect.currentSpan.pipe(
          Effect.withSpan("B"),
          Effect.withTracerEnabled(true)
        )

        Assert.strictEquals(span.name, "A")
        Assert.strictEquals(span.spanId, "noop")
        Assert.strictEquals(spanB.name, "B")
      }))
  })

  describe("Effect.withTracerTiming", () => {
    it.effect("should include timing information in spans when true", () =>
      Effect.gen(function*() {
        yield* TestClock.adjust("1 millis")

        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A"),
          Effect.withTracerTiming(true) // default
        )

        Assert.strictEquals(span.status.startTime, 1_000_000n)
      }))

    it.effect("should not include timing information in spans when false", () =>
      Effect.gen(function*() {
        yield* TestClock.adjust("1 millis")

        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A"),
          Effect.withTracerTiming(false)
        )

        Assert.strictEquals(span.status.startTime, 0n)
      }))

    it.effect("should set start and end times to zero when timing is disabled", () =>
      Effect.gen(function*() {
        yield* TestClock.adjust("1 millis")

        const useSpan = yield* Effect.useSpan("useSpan", (span) => Effect.succeed(span))
        const withSpan = yield* Effect.currentSpan.pipe(Effect.withSpan("withSpan"))

        Assert.equals(
          [useSpan.status, withSpan.status].map((status) => {
            Assert.strictEquals(status._tag, "Ended")
            return status._tag === "Ended" ? [status.startTime, status.endTime] : undefined
          }),
          [[0n, 0n], [0n, 0n]],
          "disabled span timing"
        )
      }).pipe(Effect.withTracerTiming(false)))
  })

  describe("Effect.linkSpans", () => {
    it.effect("should link two spans together", () =>
      Effect.gen(function*() {
        const childA = yield* Effect.makeSpan("childA")
        const childB = yield* Effect.makeSpan("childB")
        const currentSpan = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A", {
            links: [{ span: childB, attributes: {} }]
          }),
          Effect.linkSpans(childA)
        )
        Assert.equals(
          currentSpan.links.map((_) => _.span),
          [childA, childB]
        )
      }))
  })

  describe("Layer.parentSpan", () => {
    it.effect("should set the parent trace span for the layer constructor", () =>
      Effect.gen(function*() {
        const span = yield* Effect.makeSpan("child")
        const parent = getParent(span) as Tracer.Span
        Assert.strictEquals(parent.name, "parent")
        Assert.isUndefined(span.attributes.get("code.stacktrace"))
        Assert.isUndefined(parent.attributes.get("code.stacktrace"))
      }).pipe(Effect.provide(Layer.unwrap(
        Effect.map(
          Effect.makeSpanScoped("parent"),
          (span) => Layer.parentSpan(span)
        )
      ))))
  })

  describe("Layer.span", () => {
    it.effect("should create a new parent trace span for the layer constructor", () =>
      Effect.gen(function*() {
        const span = yield* Effect.makeSpan("child")
        const parent = getParent(span) as Tracer.Span
        Assert.strictEquals(parent.name, "parent")
        Assert.isUndefined(parent.attributes.get("code.stacktrace"))
      }).pipe(Effect.provide(Layer.span("parent"))))

    it.effect("should call onEnd when the span is ending", () =>
      Effect.gen(function*() {
        let onEndCalled = false
        const span = yield* Effect.currentSpan.pipe(
          Effect.provide(Layer.span("span", {
            onEnd: (span, _exit) =>
              Effect.sync(() => {
                Assert.strictEquals(span.name, "span")
                onEndCalled = true
              })
          }))
        )
        Assert.strictEquals(span.name, "span")
        Assert.strictEquals(onEndCalled, true)
      }))
  })

  describe("Layer.withSpan", () => {
    it.effect("sets the trace span for the layer constructor", () =>
      Effect.gen(function*() {
        let onEndCalled = false
        const layer = Layer.effectDiscard(Effect.gen(function*() {
          const span = yield* Effect.currentSpan
          Assert.strictEquals(span.name, "span")
          Assert.isUndefined(span.attributes.get("code.stacktrace"))
        })).pipe(Layer.withSpan("span", {
          onEnd: (span, _exit) =>
            Effect.sync(() => {
              Assert.strictEquals(span.name, "span")
              onEndCalled = true
            })
        }))

        const span = yield* Effect.currentSpan.pipe(
          Effect.provide(layer),
          Effect.option
        )

        Assert.isNone(span)
        Assert.strictEquals(onEndCalled, true)
      }))
  })

  describe("Tracer.DisablePropagation", () => {
    it.effect("should allow disabling span propagation via noop spans", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("A", {
            annotations: Tracer.DisablePropagation.context(true)
          })
        )
        const spanB = yield* Effect.currentSpan.pipe(
          Effect.withSpan("B")
        )

        Assert.strictEquals(span.name, "A")
        Assert.strictEquals(span.spanId, "noop")
        Assert.strictEquals(spanB.name, "B")
      }))

    it.effect("should prevent a span from being used as a parent span", () =>
      Effect.gen(function*() {
        const span = yield* Effect.currentSpan.pipe(
          Effect.withSpan("child"),
          Effect.withSpan("disabled", {
            annotations: Tracer.DisablePropagation.context(true)
          }),
          Effect.withSpan("parent")
        )
        Assert.strictEquals(span.name, "child")
        const parent = getParent(span)
        Assert.strictEquals(parent._tag, "Span")
        Assert.strictEquals((parent as Span).name, "parent")
      }))
  })
})
