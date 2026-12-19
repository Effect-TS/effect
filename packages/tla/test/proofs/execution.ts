import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import { type Fiber, getCurrent } from "effect/Fiber"
import * as Latch from "effect/Latch"
import * as Queue from "effect/Queue"
import * as Ref from "effect/Ref"
import * as Semaphore from "effect/Semaphore"
import { dispatch, pending } from "./immediates.ts"
import type { Program } from "./programs.ts"

// Enough external messages and permits for every leaf, including repeated
// takes by one worker and workers that have yet to start.
const leaves = (p: Program): number =>
  typeof p === "string" ? 1 : p[0] === "then" ? leaves(p[1]) + leaves(p[2]) : leaves(p[1])

export const launch = (programs: ReadonlyArray<Program>) => {
  const shared = Deferred.makeUnsafe<void, string>()
  const input = Deferred.makeUnsafe<void>()
  const cleanup = Deferred.makeUnsafe<void>()
  const ref = Ref.makeUnsafe(false)
  const latch = Latch.makeUnsafe()
  const permits = Semaphore.makeUnsafe(0)
  // Use the normal dispatcher for later offers. runSync would leave the
  // queue attached to a dispatcher that is no longer being drained.
  const created = Effect.runFork(Queue.unbounded<void>()).pollUnsafe()
  if (created?._tag !== "Success") throw new Error("Queue construction failed")
  const queue = created.value
  const started = new Set<number>()
  const byIndex: Array<Fiber<unknown, unknown>> = []
  const children: Array<Fiber<unknown, unknown>> = []
  let late = false
  let duplicate = false
  let overflow = false
  let early = false
  const cleaning = new Set<ReadonlySet<number>>()
  let skippedCleanup = false
  const finalizer = Effect.fnUntraced(function*(ids: ReadonlySet<number>) {
    cleaning.add(ids)
    yield* Deferred.await(cleanup)
    cleaning.delete(ids)
  })
  const build = (program: Program): Effect.Effect<unknown, string> => {
    if (typeof program !== "string") {
      switch (program[0]) {
        case "then":
          return Effect.flatMap(build(program[1]), () => build(program[2]))
        case "suspend":
          return Effect.suspend(() => build(program[1]))
        case "uninterruptible":
          return Effect.uninterruptible(build(program[1]))
        case "onInterrupt":
          return Effect.onInterrupt(build(program[1]), finalizer)
        case "ensuring":
          return Effect.ensuring(build(program[1]), Deferred.await(cleanup))
      }
    }
    switch (program) {
      case "succeed":
        return Effect.void
      case "fail":
        return Effect.fail("failure")
      case "die":
        return Effect.die("defect")
      case "interrupt":
        return Effect.interrupt
      case "await":
        return Deferred.await(shared)
      case "resolve":
        return Deferred.succeed(shared, undefined)
      case "reject":
        return Deferred.fail(shared, "rejected")
      case "wait":
        return Deferred.await(input)
      case "yield":
        return Effect.yieldNow
      case "read":
        return Effect.flatMap(Ref.get(ref), (flag) => flag ? Effect.fail("flag") : Effect.void)
      case "write":
        return Ref.set(ref, true)
      case "take":
        return Queue.take(queue)
      case "offer":
        return Queue.offer(queue, undefined)
      case "acquire":
        return permits.take(1)
      case "release":
        return permits.release(1)
      case "listen":
        return latch.await
      case "open":
        return latch.open
    }
  }
  const parent = Effect.runFork(Effect.all(
    programs.map((program, index) =>
      Effect.suspend(() => {
        if (children.some((child) => child.pollUnsafe()?._tag === "Failure")) late = true
        if (started.has(index)) duplicate = true
        started.add(index)
        if (children.filter((child) => !child.pollUnsafe()).length >= 2) overflow = true
        const child = getCurrent()!
        children.push(child)
        byIndex[index] = child
        return build(program)
      })
    ),
    { concurrency: 2 }
  ))
  const observe = () => {
    if (parent.pollUnsafe()) {
      if (children.some((child) => !child.pollUnsafe())) early = true
      for (const ids of cleaning) if (ids.has(parent.id)) skippedCleanup = true
    }
  }
  parent.addObserver(observe)
  const drain = () => {
    observe()
    while (pending()) {
      dispatch()
      observe()
    }
  }
  drain()
  return {
    supply() {
      Deferred.doneUnsafe(input, Effect.void)
      Deferred.doneUnsafe(shared, Effect.void)
      latch.openUnsafe()
      const n = programs.reduce((sum, p) => sum + leaves(p), 0)
      for (let i = 0; i < n; i++) Queue.offerUnsafe(queue, undefined)
      Effect.runFork(permits.resize(n))
      drain()
    },
    release() {
      Deferred.doneUnsafe(cleanup, Effect.void)
      drain()
    },
    stopsStarting: () => !late,
    joins: () => !early,
    waitsForCleanup: () => !skippedCleanup,
    startsOnce: () => !duplicate,
    bounded: () => !overflow,
    orderedResults: () => {
      const exit = parent.pollUnsafe()
      if (exit?._tag !== "Success") return true
      return started.size === programs.length && exit.value.length === programs.length &&
        byIndex.every((child, i) => {
          const result = child.pollUnsafe()
          return result?._tag === "Success" && result.value === exit.value[i]
        })
    },
    completed: () => !!parent.pollUnsafe() && children.every((child) => !!child.pollUnsafe())
  }
}
