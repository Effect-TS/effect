import { analyze, monitor, obligations, publicModule, Violation } from "#tla/contracts"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { expect, it } from "vitest"
import * as alternative from "./alternative.ts"
import {
  type Child,
  type Event,
  type Input,
  type Invocation,
  type Options,
  specification
} from "./proofs/all.contract.ts"
import { type All, type Api, checkout, client, proveAll } from "./proofs/all.induction.ts"

const call = (input: Input, options: Options = {}): Invocation => ({ input, options, interruptible: true })

// Run arbitrary closed effects through the public API. Keep failures of the
// monitor outside Effect so a broken candidate cannot catch an assertion.
async function exercise(all: All, invocation: Invocation) {
  const events: Array<Event> = []
  const api = { all, isEffect: Effect.isEffect, runPromiseExit: Effect.runPromiseExit }
  const original = invocation.input
  const snapshot = Symbol.iterator in original ? Array.from(original as Iterable<Child>) : undefined
  // This projection cannot observe the mask or runtime interrupt requests.
  const { ["inherited interruptibility"]: _mask, ...observable } = specification.always
  const trace = monitor({ ...specification, always: observable }, { ...invocation, input: snapshot ?? original })
  const tracked = (effect: Child, index: number) =>
    Effect.suspend(() => {
      events.push({ type: "start", index, interruptible: "unobserved" })
      return Effect.onExit(effect, (exit) =>
        Effect.sync(() => {
          events.push({ type: "finish", index, exit })
        }))
    })
  const input = Symbol.iterator in original
    ? Array.isArray(original) ? original.map(tracked) : new Set(snapshot!.map(tracked))
    : Object.fromEntries(
      Reflect.ownKeys(original).filter((k) => Object.prototype.propertyIsEnumerable.call(original, k))
        .map((key, i) => [key, tracked(original[key], i)])
    )
  const program = client.invoke(api, { ...invocation, input })
  expect(events).toEqual([])
  expect(specification.returns(api, program)).toBe(true)
  await client.execute(api, program, invocation, (event) => events.push(event))
  for (const event of events) trace.emit(event)
  trace.end()
}

const other = publicModule<Api>(new URL("./alternative.ts", import.meta.url).href)
const implementations = [
  { name: "checkout", all: (input: Input, options?: Options): Child => Effect.all(input, options), binding: checkout },
  {
    name: "alternative",
    all: alternative.all,
    binding: { all: other.all, isEffect: checkout.isEffect, runPromiseExit: checkout.runPromiseExit }
  }
]

for (const { all, binding, name } of implementations) {
  it(name + " uses the same proof and accounts for every rule", { timeout: 90_000 }, async () => {
    const report = await proveAll(binding)
    expect(report.outcomes.map((o) => o.name)).toEqual([
      ...specification.inputs.map((kind) => specification.construction + " / " + kind),
      ...obligations(specification).map((r) => r.name)
    ])
    expect(report.refinements.filter((c) => !c.scope.includes("yielding")).map((c) => c.status))
      .toEqual(Array(10).fill("proved"))
    expect(report.outcomes.slice(0, 2).every((o) => o.status === "proved")).toBe(true)
    expect(report.status === "proved").toBe(report.outcomes.every((o) => o.status === "proved"))
    expect(report.outcomes.some((o) => o.status === "violated")).toBe(false)
    expect(report.outcomes.filter((o) => o.status === "unproved").every((o) => !!o.reason)).toBe(true)
  })

  it(name + " satisfies the public trace checks", async () => {
    const same = Effect.succeed(undefined)
    await exercise(all, call([]))
    await exercise(all, call([same, same, Effect.succeed({})]))
    await exercise(all, call([Effect.as(Effect.yieldNow, 1), Effect.succeed(2)], { concurrency: 2 }))
    await exercise(all, call(new Set([Effect.fail("typed"), same]), { mode: "result" }))
    await exercise(
      all,
      call({ ["__proto__"]: same, [Symbol()]: Effect.succeed("value") }, { concurrency: "unbounded" })
    )
    await exercise(all, call([Effect.fail("first"), same]))
    await exercise(all, call([Effect.fail("typed"), same], { discard: true, mode: "result" }))
    const mixed = Cause.fromReasons([Cause.makeFailReason("a"), Cause.makeInterruptReason(1), Cause.makeDieReason("b")])
    await exercise(all, call([Effect.failCause(mixed), same], { mode: "result" }))
    await exercise(all, call([Effect.never, Effect.fail("stop")], { concurrency: 2 }))
  })
}

it("rejects broken implementations by observable behavior", async () => {
  const input = [Effect.succeed(1), Effect.succeed(2)]
  const run = (all: All, options?: Options) => exercise(all, call(input, options))
  await expect(run(() => Effect.succeed([]))).rejects.toThrow(/successful coverage/)
  await expect(run((xs) => Effect.map(Effect.all(xs), (values) => (values as Array<unknown>).reverse())))
    .rejects.toThrow(/ordered values/)
  await expect(run((xs) => Effect.all(xs), { discard: true })).rejects.toThrow(/discard/)
  await expect(run((xs) => Effect.all([...xs as Iterable<Child>, ...xs as Iterable<Child>])))
    .rejects.toThrow(/start once/)
  await expect(exercise((xs) => Effect.all(xs), call([Effect.fail("bad")], { mode: "result" })))
    .rejects.toThrow(/failure mode/)
})

it("checks interruption, cleanup, activation and progress independently of any candidate", () => {
  const invocation = call([Effect.never, Effect.never], { concurrency: 2 })
  const trace = monitor(specification, invocation)
  const start = (index: number): Event => ({ type: "start", index, interruptible: true })
  trace.emit(start(0))
  trace.emit({ type: "cancel" })
  expect(() => trace.emit(start(1))).toThrow(/stop admission/)
  expect(() => trace.end()).toThrow(/request interruption/)
  trace.emit({ type: "request", index: 0 })
  expect(() => trace.emit({ type: "publish", exit: Exit.interrupt() })).toThrow(/join/)
  trace.emit({ type: "finish", index: 0, exit: Exit.interrupt() })
  expect(() => trace.end()).toThrow(/publish after cleanup/)
  trace.emit({ type: "publish", exit: Exit.interrupt() })
  trace.end()
  expect(() => trace.emit({ type: "publish", exit: Exit.interrupt() })).toThrow(Violation)
})

it("rejects a bad public binding during source verification", async () => {
  const library = {
    all: other.all,
    isEffect: checkout.isEffect,
    runPromiseExit: checkout.runPromiseExit
  }
  const report = await analyze(
    library,
    client,
    specification,
    new Map([[other.all.module, "export function all() { return undefined }"]])
  )
  expect(report.status).toBe("violated")
  expect(report.outcomes.filter((o) => o.status === "violated")).toHaveLength(3)
})

it("rejects wrong masks, excess starts, and lost cleanup defects", () => {
  const trace = monitor(specification, call([Effect.never, Effect.never, Effect.never], { concurrency: 2 }))
  const start = (index: number, interruptible = true): Event => ({ type: "start", index, interruptible })
  expect(() => trace.emit(start(0, false))).toThrow(/interruptibility/)
  trace.emit(start(0))
  trace.emit(start(1))
  expect(() => trace.emit(start(2))).toThrow(/concurrency bound/)
  trace.emit({ type: "finish", index: 0, exit: Exit.fail("failure") })
  trace.emit({ type: "request", index: 1 })
  trace.emit({ type: "finish", index: 1, exit: Exit.die("cleanup") })
  expect(() => trace.emit({ type: "publish", exit: Exit.fail("failure") })).toThrow(/cleanup failures/)
  trace.emit({
    type: "publish",
    exit: Exit.failCause(Cause.fromReasons([
      Cause.makeDieReason("failure"),
      Cause.makeDieReason("cleanup")
    ]))
  })
  trace.end()
})

it("proves a reversed output violates order for every length above one", { timeout: 90_000 }, async () => {
  const { check } = await import("./proofs/sequence.ts")
  const bad = publicModule<{ reverse: All }>(new URL("./alternative.ts", import.meta.url).href)
  await expect(check({ isEffect: checkout.isEffect, runPromiseExit: checkout.runPromiseExit, all: bad.reverse }))
    .rejects.toThrow(/Position differs/)
})
