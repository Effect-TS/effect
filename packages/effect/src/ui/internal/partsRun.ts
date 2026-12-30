import { checkLayers, dev } from "#ui/dev"
import * as View from "../View.ts"
import { disabledButtonHandler } from "./buttonActivation.ts"
import * as Kernel from "./kernel.ts"

interface Layer {
  readonly inst: Kernel.Instance
  readonly handler: unknown
  readonly options: View.EventOptions
}

/** @internal */
export class Layered {
  readonly layers: Array<Layer> = []
  /** Calls `onMessage` with the options of each layer that produces a message, before it's sent. */
  "~fire"(
    payload: unknown,
    event: string,
    onMessage?: (options: View.EventOptions) => void
  ): boolean {
    let sent = false
    const read = () => payload
    for (const layer of this.layers) {
      const message = layer.inst.message(layer.handler, read)
      if (message === undefined) continue
      sent = true
      onMessage?.(layer.options)
      Kernel.send(layer.inst, message, event)
    }
    return sent
  }
}

interface Running {
  readonly owner: unknown
  readonly name: string
  readonly rec: Kernel.Rec
  readonly mount: Kernel.Attachable
}

const running = new WeakMap<Kernel.Rec, Array<Running>>()

class Mounts implements Kernel.Attachable {
  readonly own: Kernel.Attachable | undefined
  readonly owned: ReadonlyArray<View.Owned>
  constructor(
    own: Kernel.Attachable | undefined,
    owned: ReadonlyArray<View.Owned>
  ) {
    this.own = own
    this.owned = owned
  }
  "~attach"(rec: Kernel.Rec, prev?: Kernel.Attachable): void {
    const was = running.get(rec) ?? []
    const next: Array<Running> = []
    if (this.own !== undefined) this.own["~attach"](rec)
    // The element dropped its own mount, which may have been attached directly.
    else (prev instanceof Mounts ? prev.own : prev)?.["~detach"](rec)
    for (const { owner, mount } of this.owned) {
      if (mount === undefined) continue
      const name = mount.name
      const at = was.find((entry) => entry.owner === owner && entry.name === name)?.rec ??
        new Kernel.Rec(rec.v, rec.node, undefined, owner as Kernel.Instance)
      ;(mount as unknown as Kernel.Attachable)["~attach"](at)
      next.push({
        owner,
        name,
        rec: at,
        mount: mount as unknown as Kernel.Attachable
      })
    }
    for (const entry of was) {
      if (!next.some((kept) => kept.rec === entry.rec)) {
        entry.mount["~detach"](entry.rec)
      }
    }
    running.set(rec, next)
  }
  "~detach"(rec: Kernel.Rec): void {
    this.own?.["~detach"](rec)
    for (const entry of running.get(rec) ?? []) {
      entry.mount["~detach"](entry.rec)
    }
    running.delete(rec)
  }
}

/** @internal */
export const layer = (
  inst: Kernel.Instance,
  view: View.Element<any, any>
): View.Element<any, any> => {
  const owned = view.owned ?? []
  const mount = view.mount !== undefined ||
      owned.some((layer) => layer.mount !== undefined)
    ? new Mounts(view.mount as any, owned) as unknown as View.Mount<any>
    : undefined
  if (owned.length === 0) {
    return mount === undefined ? view : { ...view, mount }
  }
  const layers = [
    ...(owned.length > 1
      ? owned.slice().sort((a, b) => b.owner.path.length - a.owner.path.length)
      : owned),
    view
  ]
  if (dev) checkLayers(inst, layers)
  // The finished element has the Button's disabled state in either composition order.
  const disabledButton = view.tag === "button" &&
    (view.attrs.disabled !== undefined || view.attrs["aria-disabled"] === "true")
  let handlers: Record<string, Layered> | undefined
  let options: Record<string, Record<string, unknown>> | undefined
  for (const layer of layers) {
    const target = layer === view
      ? inst
      : (layer as View.Owned).owner as Kernel.Instance
    for (const event in layer.handlers) {
      const eventOptions = layer.eventOptions[event]
      const layered = ((handlers ??= {})[event] ??= new Layered())
      const fallback = disabledButton ? disabledButtonHandler(eventOptions) : undefined
      if (fallback === false) continue
      layered.layers.push({
        inst: target,
        handler: fallback === undefined ? layer.handlers[event] : fallback.handler,
        options: eventOptions ?? View.noFields
      })
    }
    for (const event in layer.eventOptions) {
      if (disabledButton && disabledButtonHandler(layer.eventOptions[event]) === false) continue
      const merged = (options ??= {})[event] ??= {}
      const option = layer.eventOptions[event] as Record<string, unknown>
      for (const key in option) {
        const value = option[key]
        if (
          value !== undefined &&
          (key !== "preventDefault" || value === "always" ||
            (merged[key] !== "always" && merged[key] !== true))
        ) merged[key] = value
      }
    }
  }
  return {
    ...view,
    handlers: (handlers ?? View.noFields) as any,
    eventOptions: options ?? View.noFields,
    mount
  }
}

/** @internal */
export const failed = (owner: View.Owner, error: unknown): View.Text => {
  const inst = owner as Kernel.Instance
  Kernel.failLater(inst, error)
  return blank
}

const blank: View.Text = { _tag: "Text", text: "" }
