import { afterAll, aroundAll, assert, beforeAll, beforeEach, describe, it, type TestError, vi } from "@effect/vitest"
import { Effect, Layer } from "effect"

const pendingReleases: Array<Promise<void>> = []

// Drain the real timers even when a broken adapter abandons a finalizer.
afterAll(() => Promise.all(pendingReleases))

// The release takes real time: the TestClock is not advanced once a test has timed out.
const resource = (events: Array<string>, name: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      events.push(`${name}:acquired`)
    }),
    () =>
      Effect.promise(() => {
        events.push(`${name}:release:start`)
        const pending = new Promise<void>((resolve) =>
          setTimeout(() => {
            events.push(`${name}:release:end`)
            resolve()
          }, 250)
        )
        pendingReleases.push(pending)
        return pending
      })
  )

// Collects what the default logger writes: to console.log, or to console.error
// when logging to stderr.
const captureLogs = () => {
  const logged: Array<string> = []
  const collect = (...args: Array<unknown>) => {
    logged.push(args.map(String).join(" "))
  }
  beforeAll(() => {
    vi.spyOn(console, "log").mockImplementation(collect)
    vi.spyOn(console, "error").mockImplementation(collect)
  })
  afterAll(() => vi.restoreAllMocks())
  return logged
}

for (const mode of ["effect", "live"] as const) {
  describe(`it.${mode} timeout finalizers`, { concurrent: false }, () => {
    const events: Array<string> = []
    let signal: AbortSignal | undefined
    const errors: Array<TestError> = []

    it[mode].fails("times out while holding a resource", (ctx) =>
      Effect.gen(function*() {
        signal = ctx.signal
        ctx.onTestFailed(({ task }) => {
          errors.push(...task.result?.errors ?? [])
        })
        yield* resource(events, "test")
        return yield* Effect.never
      }), { timeout: 75 })

    it("awaits the finalizer before starting the next test", () => {
      events.push("next:start")
      assert.isTrue(signal?.aborted)
      assert.lengthOf(errors, 1)
      assert.include(errors[0].message, "timed out")
      assert.deepStrictEqual(events, ["test:acquired", "test:release:start", "test:release:end", "next:start"])
    })
  })
}

describe("it.effect timeout finalizer defects", { concurrent: false }, () => {
  const logged = captureLogs()
  const errors: Array<TestError> = []

  it.effect.fails("times out while a finalizer dies", (ctx) =>
    Effect.gen(function*() {
      ctx.onTestFailed(({ task }) => {
        errors.push(...task.result?.errors ?? [])
      })
      yield* Effect.addFinalizer(() => Effect.die(new Error("finalizer failed")))
      return yield* Effect.never
    }), { timeout: 75 })

  it("reports the finalizer defect alongside the timeout, without logging it", () => {
    assert.lengthOf(errors, 2)
    assert.include(errors[0].message, "timed out")
    assert.include(errors[1].message, "finalizer failed")
    assert.isFalse(logged.some((line) => line.includes("finalizer failed")))
  })
})

describe("it.effect timeout finalizer defect that cannot be converted to an error", { concurrent: false }, () => {
  const errors: Array<TestError> = []

  it.effect.fails("times out while a finalizer dies", (ctx) =>
    Effect.gen(function*() {
      ctx.onTestFailed(({ task }) => {
        errors.push(...task.result?.errors ?? [])
      })
      yield* Effect.addFinalizer(() =>
        Effect.die({
          toJSON() {
            throw new Error("toJSON failed")
          }
        })
      )
      return yield* Effect.never
    }), { timeout: 75 })

  it("reports a fallback error alongside the timeout", () => {
    assert.lengthOf(errors, 2)
    assert.include(errors[0].message, "timed out")
    assert.strictEqual(errors[1].message, "Unprintable failure")
  })
})

describe("it.live timeout finalizer defect whose toJSON returns null", { concurrent: false }, () => {
  const errors: Array<TestError> = []

  it.live.fails("times out while a finalizer dies", (ctx) =>
    Effect.gen(function*() {
      ctx.onTestFailed(({ task }) => {
        errors.push(...task.result?.errors ?? [])
      })
      yield* Effect.addFinalizer(() => Effect.die({ _tag: "Declined", toJSON: () => null }))
      return yield* Effect.never
    }), { timeout: 75 })

  it("reports the finalizer defect with its name, message and stack alongside the timeout", () => {
    assert.lengthOf(errors, 2)
    assert.include(errors[0].message, "timed out")
    assert.strictEqual(errors[1].message, "null")
    assert.isNotEmpty(errors[1].name ?? "")
    assert.isNotEmpty(errors[1].stack ?? "")
  })
})

describe("it.live timeout finalizer defect after the reporting hook times out", { concurrent: false }, () => {
  const logged = captureLogs()
  const errors: Array<TestError> = []

  // Vitest reads the default hook timeout when the reporting hook is registered.
  beforeAll(() => vi.setConfig({ hookTimeout: 50 }))
  afterAll(() => vi.resetConfig())

  it.live.fails("times out while a slow finalizer dies", (ctx) =>
    Effect.gen(function*() {
      ctx.onTestFailed(({ task }) => {
        errors.push(...task.result?.errors ?? [])
      })
      yield* Effect.addFinalizer(() =>
        Effect.sleep(120).pipe(Effect.andThen(Effect.die(new Error("slow finalizer failed"))))
      )
      return yield* Effect.never
    }), { timeout: 75 })

  it("logs the finalizer defect Vitest no longer awaits", async () => {
    assert.lengthOf(errors, 2)
    assert.include(errors[0].message, "Test timed out")
    assert.include(errors[1].message, "Hook timed out")
    await vi.waitFor(() => assert.isTrue(logged.some((line) => line.includes("slow finalizer failed"))))
  })
})

describe("beforeEach timeout finalizers", { concurrent: false }, () => {
  const events: Array<string> = []

  describe("hook", () => {
    beforeEach(() =>
      Effect.gen(function*() {
        yield* resource(events, "hook")
        return yield* Effect.never
      }), 75)

    it.fails("times out while holding a resource", () => {})
  })

  it("awaits the finalizer before starting the next test", () => {
    events.push("next:start")
    assert.deepStrictEqual(events, ["hook:acquired", "hook:release:start", "hook:release:end", "next:start"])
  })
})

describe("beforeEach teardown defect after a test timeout", { concurrent: false }, () => {
  const errors: Array<TestError> = []

  describe("hook", () => {
    beforeEach(() => Effect.addFinalizer(() => Effect.die(new Error("teardown failed"))))

    it.fails("times out", (ctx) => {
      ctx.onTestFailed(({ task }) => {
        errors.push(...task.result?.errors ?? [])
      })
      return new Promise(() => {})
    }, 75)
  })

  it("reports the teardown defect once, alongside the timeout", () => {
    assert.lengthOf(errors, 2)
    assert.include(errors[0].message, "timed out")
    assert.include(errors[1].message, "teardown failed")
  })
})

describe("body and hook finalizer defects after a test timeout", { concurrent: false }, () => {
  const errors: Array<TestError> = []

  describe("hook", () => {
    // Defects with the same message, raised at different call sites.
    beforeEach(() => Effect.addFinalizer(() => Effect.die({ message: "release failed", resource: "hook" })))

    it.live.fails("times out", (ctx) =>
      Effect.gen(function*() {
        ctx.onTestFailed(({ task }) => {
          errors.push(...task.result?.errors ?? [])
        })
        yield* Effect.addFinalizer(() => Effect.die({ message: "release failed", resource: "body" }))
        return yield* Effect.never
      }), { timeout: 75 })
  })

  it("reports both defects alongside the timeout", () => {
    assert.lengthOf(errors, 3)
    assert.include(errors[0].message, "timed out")
    assert.deepStrictEqual(errors.slice(1).map((error) => [error.message, error.resource]).sort(), [
      ["release failed", "body"],
      ["release failed", "hook"]
    ])
  })
})

for (
  const [name, finalizers, messages] of [
    ["whose release succeeds", [Effect.void], []],
    ["whose finalizer dies", [Effect.die(new Error("sibling finalizer failed"))], ["sibling finalizer failed"]],
    ["whose finalizers die", [Effect.die(new Error("first finalizer failed")), Effect.die("second finalizer failed")], [
      "first finalizer failed",
      "second finalizer failed"
    ]]
  ] as const
) {
  describe(`parallel beforeEach hooks interrupting a sibling ${name}`, { concurrent: false }, () => {
    const errors: Array<TestError> = []

    beforeAll(() => vi.setConfig({ sequence: { hooks: "parallel" } }))
    afterAll(() => vi.resetConfig())

    describe("hooks", () => {
      beforeEach(() => Effect.never, 75)
      beforeEach(({ onTestFailed }) => {
        onTestFailed(({ task }) => {
          errors.push(...task.result?.errors ?? [])
        })
        return Effect.forEach(finalizers, (finalizer) => Effect.addFinalizer(() => finalizer)).pipe(
          Effect.andThen(Effect.never)
        )
      }, 1000)

      it.fails("times out", () => {})
    })

    it("reports each finalizer defect once, alongside the timeout", () => {
      assert.lengthOf(errors, 1 + messages.length)
      assert.include(errors[0].message, "timed out")
      assert.deepStrictEqual(errors.slice(1).map((error) => error.message).sort(), [...messages])
    })
  })
}

for (const [name, delay] of [["together", Effect.void], ["apart", Effect.sleep(40)]] as const) {
  describe(`parallel beforeEach cleanups failing ${name}`, { concurrent: false }, () => {
    const events: Array<string> = []
    const errors: Array<TestError> = []

    beforeAll(() => vi.setConfig({ sequence: { hooks: "parallel" } }))
    afterAll(() => vi.resetConfig())

    describe("hooks", () => {
      beforeEach(() => Effect.addFinalizer(() => Effect.die(new Error("first cleanup failed"))))
      // Vitest stops awaiting the cleanups once the first one fails.
      beforeEach(() =>
        Effect.addFinalizer(() =>
          delay.pipe(
            Effect.andThen(Effect.sync(() => events.push("second cleanup:end"))),
            Effect.andThen(Effect.die(new Error("second cleanup failed")))
          )
        )
      )

      it.fails("fails in both cleanups", ({ onTestFailed }) => {
        onTestFailed(({ task }) => {
          errors.push(...task.result?.errors ?? [])
        })
      })
    })

    it("reports both defects before starting the next test", () => {
      events.push("next:start")
      assert.deepStrictEqual(events, ["second cleanup:end", "next:start"])
      assert.deepStrictEqual(errors.map((error) => error.message).sort(), [
        "first cleanup failed",
        "second cleanup failed"
      ])
    })
  })
}

describe("beforeEach cleanup skipped after an earlier one times out", { concurrent: false }, () => {
  const errors: Array<TestError> = []

  describe("hooks", () => {
    beforeEach(() => Effect.addFinalizer(() => Effect.die(new Error("skipped cleanup failed"))))
    // Vitest runs this cleanup first and skips the rest once it times out.
    beforeEach(() => Effect.addFinalizer(() => Effect.sleep(150)), 75)

    it.fails("times out in a cleanup", ({ onTestFailed }) => {
      onTestFailed(({ task }) => {
        errors.push(...task.result?.errors ?? [])
      })
    })
  })

  it("closes the skipped scope and reports its defect", () => {
    assert.lengthOf(errors, 2)
    assert.include(errors[0].message, "timed out")
    assert.include(errors[1].message, "skipped cleanup failed")
  })
})

// Vitest fails a suite whose beforeAll hooks or their cleanups fail, and
// records cleanup failures only once the suite has run. So the hooks run in a
// suite whose result records its failures without failing, and a following
// test checks them.
const recordSuiteFailures = (errors: Array<TestError>) =>
  // Runs before the suite's hooks. The suite is the third argument; Vitest
  // requires the second to be destructured.
  // oxlint-disable-next-line no-empty-pattern
  aroundAll((runSuite, {}, suite) => {
    const result = suite.result!
    let state = result.state
    Object.defineProperties(result, {
      state: {
        get: () => state,
        set: (value) => {
          if (value !== "fail") state = value
        },
        enumerable: true
      },
      // Kept out of the result Vitest sends to the reporter.
      errors: { get: () => errors, set: () => {} }
    })
    return runSuite()
  })

describe("parallel beforeAll cleanups failing together", { concurrent: false }, () => {
  const logged = captureLogs()
  const errors: Array<TestError> = []

  beforeAll(() => vi.setConfig({ sequence: { hooks: "parallel" } }))
  afterAll(() => vi.resetConfig())

  describe("hooks", () => {
    recordSuiteFailures(errors)
    beforeAll(() => Effect.addFinalizer(() => Effect.die(new Error("first cleanup failed"))))
    beforeAll(() => Effect.addFinalizer(() => Effect.die(new Error("second cleanup failed"))))

    it("runs after the hooks", () => {})
  })

  // Vitest keeps only the first failure of cleanups running in parallel.
  it("reports a failure and logs each one", () => {
    assert.isNotEmpty(errors)
    for (const message of ["first cleanup failed", "second cleanup failed"]) {
      assert.isTrue(logged.some((line) => line.includes(message)), message)
    }
  })
})

describe("beforeEach teardown timeout finalizers", { concurrent: false }, () => {
  const events: Array<string> = []

  describe("hook", () => {
    beforeEach(() => resource(events, "hook"), 75)

    it.fails("times out while releasing the resource", () => {})
  })

  it("awaits the finalizer before starting the next test", () => {
    events.push("next:start")
    assert.deepStrictEqual(events, ["hook:acquired", "hook:release:start", "hook:release:end", "next:start"])
  })
})

// Vitest fails a suite whose beforeAll fails, so accept the expected error.
// The suite is the second argument; Vitest requires the first to be destructured.
const expectBeforeAllFailure = (message: string) =>
  // oxlint-disable-next-line no-empty-pattern
  afterAll(({}, suite) => {
    assert.include(suite.result?.errors?.map((error) => error.message).join("\n"), message)
    suite.result!.state = "pass"
    suite.result!.errors = []
  })

describe("beforeAll failure finalizers", { concurrent: false }, () => {
  const events: Array<string> = []

  describe("failing hook", () => {
    beforeAll(() => resource(events, "failed").pipe(Effect.andThen(Effect.fail(new Error("boom")))))
    expectBeforeAllFailure("boom")

    it("is skipped", () => {})
  })

  // The hook's timeout also bounds the disposal, so it must fit the release.
  describe("hook succeeding after its timeout", () => {
    beforeAll(() => resource(events, "late").pipe(Effect.andThen(Effect.sleep(500))), 400)
    expectBeforeAllFailure("timed out")

    it("is skipped", () => {})
  })

  describe("hook succeeding after its timeout, before the cleanups", () => {
    // Delays the cleanups until the setup has succeeded and Vitest has dropped its cleanup.
    afterAll(() => new Promise((resolve) => setTimeout(resolve, 150)))
    beforeAll(() => resource(events, "dropped").pipe(Effect.andThen(Effect.sleep(500))), 400)
    expectBeforeAllFailure("timed out")

    it("is skipped", () => {})
  })

  it("awaits the finalizers before starting the next test", () => {
    events.push("next:start")
    assert.deepStrictEqual(events, [
      "failed:acquired",
      "failed:release:start",
      "failed:release:end",
      "late:acquired",
      "late:release:start",
      "late:release:end",
      "dropped:acquired",
      "dropped:release:start",
      "dropped:release:end",
      "next:start"
    ])
  })
})

// Registers hooks while the default hook timeout is shorter than the release.
const withShortDefaultHookTimeout = (register: () => void) => {
  vi.setConfig({ hookTimeout: 100 })
  register()
  vi.resetConfig()
}

for (const hooks of ["stack", "list", "parallel"] as const) {
  describe(`beforeAll teardown with ${hooks} hooks`, { concurrent: false }, () => {
    const events: Array<string> = []

    // Vitest reads the hook order when it runs hooks and cleanups.
    beforeAll(() => vi.setConfig({ sequence: { hooks } }))
    afterAll(() => vi.resetConfig())

    describe("hook followed by an earlier afterAll", () => {
      afterAll(() => {
        events.push("afterAll")
      })
      beforeAll(() => resource(events, "ordered").pipe(Effect.as(() => events.push("ordered:cleanup"))))

      it("uses the resource", () => {})
    })

    describe("hook with a timeout longer than the default", () => {
      withShortDefaultHookTimeout(() => beforeAll(() => resource(events, "explicit"), 1000))

      it("uses the resource", () => {})
    })

    describe("hook whose nested tests skip at runtime", () => {
      withShortDefaultHookTimeout(() => beforeAll(() => resource(events, "skipped"), 1000))

      describe("nested", () => {
        it("skips at runtime", (ctx) => ctx.skip())
      })
    })

    describe("hook followed by a failing beforeAll", () => {
      withShortDefaultHookTimeout(() => beforeAll(() => resource(events, "kept"), 1000))
      beforeAll(() => {
        throw new Error("later setup failed")
      })
      expectBeforeAllFailure("later setup failed")

      it("is skipped", () => {})
    })

    it("releases after the suite's afterAll hooks, within the hook's timeout", () => {
      events.push("next:start")
      assert.deepStrictEqual(events, [
        "ordered:acquired",
        "afterAll",
        "ordered:cleanup",
        "ordered:release:start",
        "ordered:release:end",
        "explicit:acquired",
        "explicit:release:start",
        "explicit:release:end",
        "skipped:acquired",
        "skipped:release:start",
        "skipped:release:end",
        "kept:acquired",
        "kept:release:start",
        "kept:release:end",
        "next:start"
      ])
    })
  })
}

describe("it.effect timeout retry finalizers", { concurrent: false }, () => {
  const events: Array<string> = []
  let attempts = 0

  it.effect("retries after timing out while holding a resource", () => {
    const attempt = ++attempts
    if (attempt === 2) {
      // Before Vitest 5.1.1, the inherited aborted signal would interrupt this assertion.
      return Effect.sync(() => {
        events.push("retry:start")
        assert.deepStrictEqual(events, [
          "attempt1:acquired",
          "attempt1:release:start",
          "attempt1:release:end",
          "retry:start"
        ])
      }).pipe(Effect.uninterruptible)
    }
    return Effect.gen(function*() {
      yield* resource(events, "attempt1")
      return yield* Effect.never
    })
  }, { timeout: 75, retry: 1 })

  it("completes a genuine retry before starting the next test", () => {
    events.push("next:start")
    assert.strictEqual(attempts, 2)
    assert.deepStrictEqual(events, [
      "attempt1:acquired",
      "attempt1:release:start",
      "attempt1:release:end",
      "retry:start",
      "next:start"
    ])
  })
})

describe("it.layer timeout finalizers", { concurrent: false, retry: 0, repeats: 0 }, () => {
  const events: Array<string> = []
  let signal: AbortSignal | undefined

  it.layer(Layer.effectDiscard(resource(events, "layer")))((it) => {
    it.effect.fails("times out in the last test using the layer", (ctx) =>
      Effect.gen(function*() {
        signal = ctx.signal
        yield* resource(events, "test")
        return yield* Effect.never
      }), { timeout: 75 })
  })

  it("awaits both test and layer finalizers before starting the next test", () => {
    events.push("next:start")
    assert.isTrue(signal?.aborted)
    assert.deepStrictEqual(events, [
      "layer:acquired",
      "test:acquired",
      "test:release:start",
      "test:release:end",
      "layer:release:start",
      "layer:release:end",
      "next:start"
    ])
  })
})

describe("it.layer release timeout", { concurrent: false }, () => {
  const events: Array<string> = []

  describe("block", () => {
    withShortDefaultHookTimeout(() =>
      it.layer(Layer.effectDiscard(resource(events, "layer")), { timeout: 1000 })((it) => {
        it.effect("uses the layer", () => Effect.void)
      })
    )
  })

  it("releases within the layer's timeout", () => {
    assert.deepStrictEqual(events, ["layer:acquired", "layer:release:start", "layer:release:end"])
  })
})

describe("it.layer parent acquisition timeout", () => {
  // Hooks of the same suite start together, so nested blocks must not wait
  // for the parent within their own timeout.
  beforeAll(() => vi.setConfig({ sequence: { hooks: "parallel" } }))
  afterAll(() => vi.resetConfig())

  const slow = Layer.effectDiscard(Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 250))))

  it.layer(slow, { timeout: 1000 })((it) => {
    it.layer(Layer.empty, { timeout: 100 })("nested layer", (it) => {
      it.effect("builds the parent within the parent's timeout", () => Effect.void)
    })
    it.layer(Layer.empty, { timeout: 100 })((it) => {
      it.effect("builds the parent before an unnamed block", () => Effect.void)
    })
  })
})
