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
  const errors: Array<TestError> = []

  it.effect.fails("times out while a finalizer dies", (ctx) =>
    Effect.gen(function*() {
      ctx.onTestFailed(({ task }) => {
        errors.push(...task.result?.errors ?? [])
      })
      yield* Effect.addFinalizer(() => Effect.die(new Error("finalizer failed")))
      return yield* Effect.never
    }), { timeout: 75 })

  it("reports the finalizer defect alongside the timeout", () => {
    assert.lengthOf(errors, 2)
    assert.include(errors[0].message, "timed out")
    assert.include(errors[1].message, "finalizer failed")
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

describe("parallel beforeEach cleanups failing at different times", { concurrent: false }, () => {
  const events: Array<string> = []
  const errors: Array<TestError> = []

  beforeAll(() => vi.setConfig({ sequence: { hooks: "parallel" } }))
  afterAll(() => vi.resetConfig())

  describe("hooks", () => {
    beforeEach(() => Effect.addFinalizer(() => Effect.die(new Error("first cleanup failed"))))
    // Vitest stops awaiting the cleanups once the first one fails.
    beforeEach(() =>
      Effect.addFinalizer(() =>
        Effect.sleep(40).pipe(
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

// Vitest fails a suite whose beforeAll hooks or their cleanups fail, and
// records some failures only once the suite has run. So the hooks run in a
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

const assertFailures = (errors: Array<TestError>, messages: Array<string>) =>
  assert.deepStrictEqual(errors.map((error) => messages.find((message) => error.message.includes(message))), messages)

const describeBeforeAllFailure = (name: string, messages: Array<string>, hooks: () => void) => {
  const errors: Array<TestError> = []
  describe(name, () => {
    recordSuiteFailures(errors)

    hooks()

    it("runs after the hooks", () => {})
  })

  it(`reports the failures of the ${name}`, () => assertFailures(errors, messages))
}

describe("beforeAll failure finalizers", { concurrent: false }, () => {
  const events: Array<string> = []

  describeBeforeAllFailure("failing hook", ["boom"], () => {
    beforeAll(() => resource(events, "failed").pipe(Effect.andThen(Effect.fail(new Error("boom")))))
  })

  describeBeforeAllFailure("hook whose release dies, after another hook", ["release failed"], () => {
    beforeAll(() => resource(events, "before release defect"))
    beforeAll(() => Effect.addFinalizer(() => Effect.die(new Error("release failed"))))
  })

  describeBeforeAllFailure("hook whose release interrupts", ["interrupted"], () => {
    beforeAll(() => Effect.addFinalizer(() => Effect.interrupt))
  })

  describeBeforeAllFailure("hook timing out while a finalizer dies, after another hook", [
    "timed out",
    "setup finalizer failed"
  ], () => {
    beforeAll(() => resource(events, "earlier"))
    beforeAll(
      () =>
        Effect.addFinalizer(() => Effect.die(new Error("setup finalizer failed"))).pipe(Effect.andThen(Effect.never)),
      75
    )
  })

  // The hook's timeout also bounds the disposal, so it must fit the release.
  describeBeforeAllFailure("hook succeeding after its timeout", ["timed out"], () => {
    beforeAll(() => resource(events, "late").pipe(Effect.andThen(Effect.sleep(500))), 400)
  })

  describeBeforeAllFailure("hook succeeding after its timeout, before the cleanups", ["timed out"], () => {
    // Delays the cleanups until the setup has succeeded and Vitest has dropped its cleanup.
    afterAll(() => new Promise((resolve) => setTimeout(resolve, 150)))
    beforeAll(() => resource(events, "dropped").pipe(Effect.andThen(Effect.sleep(500))), 400)
  })

  describeBeforeAllFailure("hook failing after its timeout, before the cleanups", [
    "timed out",
    "late setup failed",
    "late setup finalizer failed"
  ], () => {
    // Delays the cleanups until the setup has failed.
    afterAll(() => new Promise((resolve) => setTimeout(resolve, 200)))
    beforeAll(
      () =>
        Effect.addFinalizer(() => Effect.die(new Error("late setup finalizer failed"))).pipe(
          Effect.andThen(Effect.sleep(150)),
          Effect.andThen(Effect.fail(new Error("late setup failed")))
        ),
      80
    )
  })

  describeBeforeAllFailure("hook timing out, followed by a throwing afterAll", ["timed out", "afterAll failed"], () => {
    // Vitest skips the cleanups of the beforeAll hooks once an afterAll throws.
    afterAll(() => {
      throw new Error("afterAll failed")
    })
    // The hook's timeout also bounds the release.
    beforeAll(() => resource(events, "skipped cleanup").pipe(Effect.andThen(Effect.never)), 400)
  })

  it("awaits the finalizers before starting the next test", () => {
    events.push("next:start")
    assert.deepStrictEqual(events, [
      "failed:acquired",
      "failed:release:start",
      "failed:release:end",
      "before release defect:acquired",
      "before release defect:release:start",
      "before release defect:release:end",
      "earlier:acquired",
      "earlier:release:start",
      "earlier:release:end",
      "late:acquired",
      "late:release:start",
      "late:release:end",
      "dropped:acquired",
      "dropped:release:start",
      "dropped:release:end",
      "skipped cleanup:acquired",
      "skipped cleanup:release:start",
      "skipped cleanup:release:end",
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

    describeBeforeAllFailure("hook followed by a failing beforeAll", ["later setup failed"], () => {
      withShortDefaultHookTimeout(() => beforeAll(() => resource(events, "kept"), 1000))
      beforeAll(() => {
        throw new Error("later setup failed")
      })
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

describe("it.layer release dying after its timeout", { concurrent: false }, () => {
  describeBeforeAllFailure("block", ["late release failed"], () => {
    // The release outlives the timeout of the hook running it, but not that
    // of the hook reporting it once the suite has run.
    it.layer(
      Layer.effectDiscard(
        Effect.addFinalizer(() =>
          Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 150))).pipe(
            Effect.andThen(Effect.die(new Error("late release failed")))
          )
        )
      ),
      { timeout: 100 }
    )((it) => {
      it.effect.fails("times out releasing the layer", () => Effect.void)
    })
  })
})

describe("it.layer release interrupting", { concurrent: false }, () => {
  describeBeforeAllFailure("block", ["interrupted"], () => {
    it.layer(Layer.effectDiscard(Effect.addFinalizer(() => Effect.interrupt)))((it) => {
      it.effect("uses the layer", () => Effect.void)
    })
  })
})

describe("it.layer acquisition failing after its timeout", { concurrent: false }, () => {
  const errors: Array<TestError> = []

  it.layer(
    Layer.effectDiscard(
      Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 150))).pipe(
        Effect.andThen(Effect.die(new Error("late acquisition failed")))
      )
    ),
    { timeout: 100 }
  )("block", (it) => {
    recordSuiteFailures(errors)
    // Delays the release until the acquisition has failed.
    afterAll(() => new Promise((resolve) => setTimeout(resolve, 200)))

    it.effect("is skipped", () => Effect.void)
  })

  it("reports the timeout and the acquisition defect", () =>
    assertFailures(errors, ["timed out", "late acquisition failed"]))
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
