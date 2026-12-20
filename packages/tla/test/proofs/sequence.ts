import { type Library, publicModule, verify, Violation } from "#tla/contracts"
import { refine } from "#tla/refinement"
import type { Cause } from "effect/Cause"
import type * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type * as Scheduler from "effect/Scheduler"
import { type Child, discarded, firstFailure, orderedValues } from "./all.contract.ts"
import type { All, Api } from "./all.induction.ts"

const api = publicModule<typeof Effect>(import.meta.resolve("effect/Effect"))
interface Public {
  all: All
  run: typeof Effect.runSyncExitWith
  runSyncExit: typeof Effect.runSyncExit
  context: typeof Context.make
  prevent: typeof Scheduler.PreventSchedulerYield
  succeed: typeof Effect.succeed
  fail: typeof Effect.failCause
}

export type Scenario = "sequential" | "yielding" | "concurrent" | "unbounded"
export const check = (library: Library<Api>, scenario: Scenario = "sequential", discard = false, failure = false) =>
  refine<Public>({
    all: library.all,
    run: api.runSyncExitWith,
    runSyncExit: api.runSyncExit,
    context: publicModule<typeof Context>(import.meta.resolve("effect/Context")).make,
    prevent: publicModule<typeof Scheduler>(import.meta.resolve("effect/Scheduler")).PreventSchedulerYield,
    fail: api.failCause,
    succeed: api.succeed
  }, {
    invoke(candidate, input, domain) {
      const program = scenario === "concurrent"
        ? candidate.all(input as Array<Child>, { concurrency: domain.integer("capacity", undefined, 2), discard })
        : scenario === "unbounded"
        ? candidate.all(input as Array<Child>, { concurrency: "unbounded", discard })
        : discard
        ? candidate.all(input as Array<Child>, { discard })
        : candidate.all(input as Array<Child>)
      return scenario === "yielding"
        ? candidate.runSyncExit(program)
        : candidate.run(candidate.context(candidate.prevent, true))(program)
    },
    terminal: failure ? (candidate, cause) => candidate.fail(cause as Cause<unknown>) : undefined,
    element: (candidate, value) => candidate.succeed(value),
    output: (exit) => {
      if (failure) {
        if (exit._tag !== "Failure") throw new Violation("Expected a failure")
        return exit.cause
      }
      if (exit._tag !== "Success") throw new Violation("Expected a successful exit")
      return exit.value
    }
  }, failure ? { name: firstFailure, terminal: true } : discard ? discarded : orderedValues)

export const checkFailure = (library: Library<Api>) =>
  verify<{
    all: All
    run: typeof Effect.runSyncExit
    fail: typeof Effect.failCause
  }>({ all: library.all, run: api.runSyncExit, fail: api.failCause }, {
    name: firstFailure,
    evaluateLoops: true,
    check(candidate, domain) {
      const cause = domain.opaque<Cause<unknown>>("arbitrary cause")
      const input = domain.cons(candidate.fail(cause))
      const program = domain.oneOf(true, false) ? candidate.all(input) : candidate.all(input, {
        concurrency: domain.oneOf(undefined, domain.integer("limit", 1)),
        mode: domain.oneOf(undefined, "default" as const),
        discard: domain.oneOf(undefined, false, true)
      })
      const exit = candidate.run(program)
      return exit._tag === "Failure" && exit.cause === cause
    }
  })
export async function refinements(library: Library<Api>) {
  const results: Array<{ name: string; scope: string; status: string; certificate?: unknown; reason?: string }> = []
  const attempt = async (name: string, scope: string, execute: () => Promise<unknown>) => {
    try {
      results.push({ name, scope, status: "proved", certificate: await execute() })
    } catch (error) {
      results.push({
        name,
        scope,
        status: error instanceof Violation ? "violated" : "unproved",
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }
  for (const scenario of ["sequential", "concurrent", "unbounded", "yielding"] as const) {
    for (const discard of [false, true]) {
      await attempt(
        discard ? discarded.name : orderedValues.name,
        "succeed array / " + scenario + (scenario === "yielding" ? "" : " / automatic yields disabled"),
        () => check(library, scenario, discard)
      )
    }
  }
  for (const scenario of ["sequential", "concurrent", "unbounded"] as const) {
    await attempt(
      firstFailure,
      "succeed prefix, arbitrary cause and tail / " + scenario + " / automatic yields disabled",
      () => check(library, scenario, false, true)
    )
  }
  await attempt(firstFailure, "sequential failCause head and arbitrary tail", () => checkFailure(library))
  return results
}
