import type * as On from "./devOn.ts"

export const dev: boolean = false

// One function under every name, so a bundle carries one.
const noop = (): undefined => undefined

export {
  noop as checkContent,
  noop as checkDeclarer,
  noop as checkFallback,
  noop as checkKeys,
  noop as checkLayers,
  noop as checkPaths,
  noop as checkPlaced,
  noop as checkRemounts,
  noop as checkShown,
  noop as checkSlot,
  noop as checkView,
  noop as noteCleared,
  noop as noteClosing,
  noop as noteMounted,
  noop as recheckParent
}

export const lostIn: typeof On.lostIn = () => 0
