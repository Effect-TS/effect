import { describe, it } from "@effect/vitest"
import { Deferred, Exit, Fiber, Scope } from "effect"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as References from "effect/References"
import { Assert } from "effect/testing"
import * as TestClock from "effect/testing/TestClock"
import * as TestConsole from "effect/testing/TestConsole"

describe("Logger", () => {
  it.effect("should output logs", () =>
    Effect.gen(function*() {
      yield* Effect.logInfo("info", "message").pipe(
        Effect.annotateLogs("key", "value"),
        Effect.withLogSpan("span")
      )

      const result = yield* TestConsole.logLines

      Assert.match(
        result[0] as string,
        /\[\d{2}:\d{2}:\d{2}\.\d{3}\]\sINFO\s\(#\d+\)\sspan=\dms:/
      )
      Assert.strictEquals(result[1], "info")
      Assert.strictEquals(result[2], "message")
      Assert.equals(result[3], { key: "value" })
    }))

  it.effect(
    "replace loggers",
    Effect.fnUntraced(function*() {
      const result: Array<string> = []
      const context = yield* Layer.build(Logger.layer([Logger.formatJson.pipe(
        Logger.map((inp): void => {
          result.push(inp)
        })
      )]))
      yield* Effect.logInfo("info", "message").pipe(Effect.provideContext(context))
      Assert.strictEquals(result.length, 1)
    })
  )

  it.effect("formatLogFmt does not double quote string messages or annotations", () =>
    Effect.gen(function*() {
      const result: Array<string> = []
      const logger = Logger.formatLogFmt.pipe(
        Logger.map((output): void => {
          result.push(output)
        })
      )

      yield* Effect.logInfo("Welcome to the Effect Playground!").pipe(
        Effect.annotateLogs({
          annotation1: "first",
          annotation2: "second",
          annotation3: "\"omg\""
        }),
        Effect.provide(Logger.layer([logger]))
      )

      Assert.strictEquals(result.length, 1)
      const output = result[0] as string
      Assert.match(output, /message="Welcome to the Effect Playground!"/)
      Assert.match(output, /annotation1=first/)
      Assert.match(output, /annotation2=second/)
      Assert.match(output, /annotation3="\\"omg\\""/)
      Assert.ok(!output.includes("message=\"\\\"Welcome to the Effect Playground!\\\"\""))
      Assert.ok(!output.includes("annotation1=\"\\\"first\\\"\""))
    }))

  it.effect("formatSimple does not double quote string messages or annotations", () =>
    Effect.gen(function*() {
      const result: Array<string> = []
      const logger = Logger.formatSimple.pipe(
        Logger.map((output): void => {
          result.push(output)
        })
      )

      yield* Effect.logInfo("hello world").pipe(
        Effect.annotateLogs("annotation", "value with spaces"),
        Effect.provide(Logger.layer([logger]))
      )

      Assert.strictEquals(result.length, 1)
      const output = result[0] as string
      Assert.match(output, /message="hello world"/)
      Assert.match(output, /annotation="value with spaces"/)
      Assert.ok(!output.includes("message=\"\\\"hello world\\\"\""))
      Assert.ok(!output.includes("annotation=\"\\\"value with spaces\\\"\""))
    }))

  it.effect("formats BigInt messages consistently", () =>
    Effect.gen(function*() {
      const simple: Array<string> = []
      const logFmt: Array<string> = []
      const structured: Array<{ readonly message: unknown; readonly level: string }> = []
      const json: Array<{ readonly message: unknown; readonly level: string }> = []
      const loggers = [
        Logger.formatSimple.pipe(Logger.map((output) => void simple.push(output))),
        Logger.formatLogFmt.pipe(Logger.map((output) => void logFmt.push(output))),
        Logger.formatStructured.pipe(Logger.map((output) => void structured.push(output))),
        Logger.formatJson.pipe(Logger.map((output) => void json.push(JSON.parse(output))))
      ]

      yield* Effect.logInfo(123n, { value: 123n }).pipe(Effect.provide(Logger.layer(loggers)))

      Assert.includes(simple[0], ` level=INFO fiber=`)
      Assert.includes(simple[0], `message=123n message="{\\"value\\":123n}"`)
      Assert.includes(logFmt[0], ` level=INFO fiber=`)
      Assert.includes(logFmt[0], `message=123n message="{\\"value\\":123n}"`)
      Assert.equals(structured[0].message, [123n, { value: 123n }])
      Assert.strictEquals(structured[0].level, "INFO")
      Assert.equals(json[0].message, ["123n", { value: "123n" }])
      Assert.strictEquals(json[0].level, "INFO")
    }))

  it.effect("formatJson includes the message of plain Errors", () =>
    Effect.gen(function*() {
      const json: Array<{ readonly message: unknown; readonly level: string }> = []
      const logger = Logger.formatJson.pipe(Logger.map((output) => void json.push(JSON.parse(output))))

      yield* Effect.fail(new Error("boom")).pipe(
        Effect.tapError(Effect.logError),
        Effect.ignore,
        Effect.provide(Logger.layer([logger]))
      )

      Assert.strictEquals(json.length, 1)
      Assert.equals(json[0].message, { name: "Error", message: "boom" })
      Assert.strictEquals(json[0].level, "ERROR")
    }))

  it.effect("annotateLogsScoped applies annotations only while scoped", () =>
    Effect.gen(function*() {
      const annotations: Array<Record<string, unknown>> = []
      const logger = Logger.make<unknown, void>((options) => {
        annotations.push({ ...options.fiber.getRef(References.CurrentLogAnnotations) })
      })

      yield* Effect.gen(function*() {
        yield* Effect.log("before")
        yield* Effect.scoped(
          Effect.gen(function*() {
            yield* Effect.annotateLogsScoped("requestId", "req-123")
            yield* Effect.log("inside")
          })
        )
        yield* Effect.log("after")
      }).pipe(Effect.provide(Logger.layer([logger])))

      Assert.equals(annotations, [{}, { requestId: "req-123" }, {}])
    }))

  it.effect("annotateLogsScoped restores previous annotations", () =>
    Effect.gen(function*() {
      const annotations: Array<Record<string, unknown>> = []
      const logger = Logger.make<unknown, void>((options) => {
        annotations.push({ ...options.fiber.getRef(References.CurrentLogAnnotations) })
      })

      const scope = Scope.makeUnsafe()

      yield* Effect.gen(function*() {
        yield* Effect.log("before")
        yield* Effect.annotateLogsScoped("inner", "scope")
        yield* Effect.log("after")
      }).pipe(
        Effect.annotateLogs("outer", "program"),
        Effect.ensuring(Scope.close(scope, Exit.void)),
        Effect.andThen(Effect.log("outside")),
        Effect.provide(Logger.layer([logger]))
      )

      Assert.equals(
        annotations,
        [{ outer: "program" }, { outer: "program", inner: "scope" }, {}]
      )
    }))

  for (const initial of [{}, { measurement: "previous" }]) {
    it.effect(`annotateLogsScoped ${"measurement" in initial ? "restores" : "removes"} NaN annotations`, () =>
      Effect.gen(function*() {
        const annotations: Array<Record<string, unknown>> = []
        const logger = Logger.make<unknown, void>(({ fiber }) => {
          annotations.push({ ...fiber.getRef(References.CurrentLogAnnotations) })
        })
        const scope = yield* Scope.make()

        yield* Effect.gen(function*() {
          yield* Effect.annotateLogsScoped("measurement", NaN)
          yield* Effect.log("inside")
          yield* Scope.close(scope, Exit.void)
          yield* Effect.log("after close")
        }).pipe(
          Scope.provide(scope),
          Effect.annotateLogs(initial),
          Effect.provide(Logger.layer([logger])),
          Effect.ensuring(Scope.close(scope, Exit.void))
        )

        Assert.equals(annotations, [{ measurement: NaN }, initial])
      }))
  }

  it.effect("default logger preserves message item order when logging a cause", () =>
    Effect.gen(function*() {
      yield* Effect.log("first", Cause.fail("boom"), "second")

      const result = yield* TestConsole.logLines

      Assert.match(
        result[0] as string,
        /\[\d{2}:\d{2}:\d{2}\.\d{3}\]\sINFO\s\(#\d+\):/
      )
      Assert.strictEquals(result[1], "first")
      Assert.strictEquals(result[2], "second")
      Assert.match(result[3] as string, /boom/)
    }))

  it.effect("batched final flush uses the construction context", () =>
    Effect.gen(function*() {
      const output: Array<string> = []
      const constructionLogger = Logger.make((options) => {
        output.push(`construction:${String(options.message)}`)
      })
      const closingLogger = Logger.make((options) => {
        output.push(`closing:${String(options.message)}`)
      })
      const scope = yield* Scope.make()
      const logger = yield* Logger.batched(Logger.make((options) => String(options.message)), {
        window: "1 hour",
        flush: (batch) => Effect.log(batch.join(","))
      }).pipe(Scope.provide(scope), Effect.provide(Logger.layer([constructionLogger])))

      yield* Effect.log("buffered").pipe(Effect.provide(Logger.layer([logger])))
      yield* Scope.close(scope, Exit.void).pipe(Effect.provide(Logger.layer([closingLogger])))

      Assert.equals(output, ["construction:buffered"])
    }))

  it.effect("batched finishes an in-flight flush before flushing remaining entries on scope close", () =>
    Effect.gen(function*() {
      const events: Array<string> = []
      const started = yield* Deferred.make<void>()
      const scope = yield* Scope.make()
      const logger = yield* Logger.batched(Logger.make((options) => String(options.message)), {
        window: 1,
        flush: Effect.fnUntraced(function*(batch) {
          events.push(`start:${batch.join(",")}`)
          if (batch[0] === "first") {
            yield* Deferred.succeed(started, undefined)
            yield* Effect.sleep(50)
          }
          events.push(`end:${batch.join(",")}`)
        })
      }).pipe(Scope.provide(scope))

      yield* Effect.log("first").pipe(Effect.provide(Logger.layer([logger])))
      yield* TestClock.adjust(1)
      yield* Deferred.await(started)
      yield* Effect.log("second").pipe(Effect.provide(Logger.layer([logger])))

      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void), { startImmediately: true })
      yield* TestClock.adjust(50)
      yield* Fiber.join(closing)

      Assert.equals(events, ["start:first", "end:first", "start:second", "end:second"])
    }))

  it.effect("runs Logger.make synchronously in the logging fiber and defects on throw", () =>
    Effect.gen(function*() {
      const sentinel = new Error("logger failed")
      const events: Array<string> = []
      const logger = Logger.make<unknown, void>((options) => {
        const message = String(options.message)
        events.push(`log:${options.fiber.id}:${message}`)
        if (message === "boom") {
          throw sentinel
        }
      })

      yield* Effect.gen(function*() {
        const id = yield* Effect.fiberId
        yield* Effect.log("ok")
        events.push("after-ok")
        const exit = yield* Effect.exit(Effect.log("boom"))

        Assert.equals(events, [`log:${id}:ok`, "after-ok", `log:${id}:boom`])
        Assert.equals(exit, Exit.die(sentinel))
      }).pipe(Effect.provide(Logger.layer([logger])))
    }))
})
