import type { Effect } from "effect/Effect"
import type { Exit } from "effect/Exit"
import type { Fiber } from "effect/Fiber"

type Outcome = Exit<number, number>
type Observer = (exit: Outcome) => void

// The child-side contract. An exit is immutable, observers run inline and an
// interruption request may return before the child finishes its finalizers.
export const child = (index: number, onInterrupt: (id: number) => Outcome | undefined) => {
  const observers = new Set<Observer>()
  let exit: Outcome | undefined
  let interruptor: number | undefined
  const complete = (result: Outcome) => {
    if (exit) throw new Error("Repeated completion")
    exit = result
    for (const observer of observers) observer(result)
    observers.clear()
  }
  return {
    index,
    complete,
    get _exit() {
      return exit
    },
    get interruptor() {
      return interruptor
    },
    addObserver(observer: Observer) {
      if (exit) observer(exit)
      else observers.add(observer)
      return () => {
        observers.delete(observer)
      }
    },
    interruptUnsafe(id: number) {
      if (exit || interruptor !== undefined) return
      interruptor = id
      const result = onInterrupt(id)
      if (result) complete(result)
    }
  }
}
export type Child = ReturnType<typeof child>
export const children: Array<Child> = []
type Input = Effect<unknown, unknown, unknown>
export const runtime: { start?: (parent: Fiber<unknown, unknown>, input: Input) => Child } = {}

export const fork = (
  parent: Fiber<unknown, unknown>,
  input: Input,
  immediate: boolean,
  daemon: boolean,
  mask: boolean | "inherit"
) => {
  if (!runtime.start || !immediate || !daemon || mask !== "inherit") throw new Error("Unsupported fork")
  return runtime.start(parent, input)
}
