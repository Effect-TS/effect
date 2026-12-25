import { RegistryContext } from "@effect/atom-solid"
import { AtomRegistry } from "effect/reactivity"
import { createComponent, createEffect, type Element } from "solid-js"

/** Runs `f` with the value of `read` now and whenever it changes. */
export const watch = <A>(read: () => A, f: (value: A) => void): void => {
  // The effect function's return value is its cleanup, so discard `f`'s.
  createEffect(read, (value) => {
    f(value)
  })
}

/** Renders `children` under a provider for `registry`. */
export const provideRegistry = (registry: AtomRegistry.AtomRegistry, children: () => Element): void => {
  const element = createComponent(RegistryContext, {
    value: registry,
    get children() {
      return children()
    }
  })
  // Providers resolve children lazily and keep them alive only while something
  // observes them, as the renderer does once they are inserted.
  if (typeof element === "function") {
    watch(element, () => {})
  }
}

// The registry defers atom removal to its task queue, which defaults to
// `setImmediate`. Waiting on a timer does not guarantee that queue has run, so
// these tests queue the tasks themselves and run them on demand.
export const makeRegistry = () => {
  const tasks: Array<() => void> = []
  const registry = AtomRegistry.make({
    scheduleTask(task) {
      tasks.push(task)
      return () => {
        const index = tasks.indexOf(task)
        if (index !== -1) tasks.splice(index, 1)
      }
    }
  })
  const runRemovals = () => {
    let task: (() => void) | undefined
    while ((task = tasks.shift()) !== undefined) task()
  }
  return { registry, runRemovals }
}
