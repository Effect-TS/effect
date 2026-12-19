// Installed inside the checker or the dedicated Node replay process.
interface Handle {
  readonly run: () => void
}
const queue: Array<Handle> = []
export const install = (): void => {
  Object.assign(globalThis, {
    setImmediate<A extends Array<unknown>>(callback: (...args: A) => void, ...args: A): Handle {
      const handle = { run: () => callback(...args) }
      queue.push(handle)
      return handle
    },
    clearImmediate(handle: Handle) {
      const index = queue.indexOf(handle)
      if (index >= 0) queue.splice(index, 1)
    }
  })
}
export const pending = () => queue.length
export const dispatch = () => {
  const handle = queue.shift()
  if (handle) handle.run()
}
