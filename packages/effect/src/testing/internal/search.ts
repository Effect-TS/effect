import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Fiber from "../../Fiber.ts"
import type { Guidance } from "../../internal/arbitrary/guidance.ts"
import type { CommandsRun } from "../TestModel.ts"

interface Collector {
  signals: Set<string> | undefined
  readonly hits: Map<string, number>
}

const Current = Context.Reference<Collector | undefined>("effect/testing/TestSearch/Current", {
  defaultValue: () => undefined
})

// Also guard generation and reduction against nested standalone campaigns.
export const within = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, Current, { signals: undefined, hits: new Map() })

export const active = () => Fiber.getCurrent()?.getRef(Current) !== undefined

export const collect = <A, E, R>(guide: Guidance, effect: Effect.Effect<A, E, R>) => {
  const collector: Collector = { signals: guide.signals, hits: new Map() }
  return Effect.ensuring(
    Effect.provideService(effect, Current, collector),
    Effect.sync(() => {
      collector.signals = undefined
      collector.hits.clear()
    })
  )
}

export const cover = (label: string): void => {
  const signals = Fiber.getCurrent()?.getRef(Current)?.signals
  if (signals && signals.size < 4096) signals.add("category/" + label.slice(0, 128))
}

export const edge = <A>(site: string, value: A): A => {
  const current = Fiber.getCurrent()?.getRef(Current)
  if (current?.signals && current.signals.size < 4096) {
    const key = (value ? "true/" : "false/") + site.slice(0, 128)
    const hits = (current.hits.get(key) ?? 0) + 1
    if (hits <= 128) {
      current.hits.set(key, hits)
      if ((hits & (hits - 1)) === 0) current.signals.add(key + "/" + hits)
    }
  }
  return value
}

export const transitions = <M>(trace: CommandsRun<M>, bucket?: (model: M) => string): void => {
  const signals = Fiber.getCurrent()?.getRef(Current)?.signals
  if (!signals) return
  let previous: string | undefined
  let before = bucket?.(trace.steps.length ? trace.steps[0].model : trace.model)?.slice(0, 128)
  if (before !== undefined && signals.size < 4096) signals.add("state/" + before)
  for (let i = 0; i < trace.steps.length && signals.size < 4096; i++) {
    const step = trace.steps[i]
    const name = step.command.slice(0, 128)
    const after = bucket?.(i + 1 < trace.steps.length ? trace.steps[i + 1].model : trace.model)?.slice(0, 128)
    signals.add(JSON.stringify([before, name, step.exit._tag, after]))
    if (previous !== undefined && signals.size < 4096) signals.add(JSON.stringify([previous, name]))
    if (after !== undefined && signals.size < 4096) signals.add("state/" + after)
    previous = name
    before = after
  }
}
