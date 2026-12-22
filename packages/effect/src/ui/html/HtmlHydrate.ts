/**
 * Hydration: mounts a component tree over the HTML `HtmlServer.renderToHtml`
 * rendered of it, adopting the server's nodes and the Model each instance
 * rendered with. An app that mounts with `BrowserHost.mount` doesn't carry it.
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Effect from "../../Effect.ts"
import * as Layer from "../../Layer.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import type * as Scope from "../../Scope.ts"
import type * as Component from "../Component.ts"
import * as hydrateRun from "../internal/hydrateRun.ts"
import type * as Kernel from "../internal/kernel.ts"
import { jsonCodecOf } from "../internal/stateCodec.ts"
import type * as Renderer from "../Renderer.ts"
import type * as View from "../View.ts"
import * as BrowserHost from "./BrowserHost.ts"
import type * as Html from "./Html.ts"
import {
  attributeOf,
  HTML,
  isRadio,
  namespaceIn,
  radioGroup,
  selection,
  stateOf,
  userProp,
  written
} from "./internal/dom.ts"
import * as markers from "./internal/markers.ts"
import * as url from "./internal/url.ts"

const ELEMENT = 1
const TEXT = 3
const COMMENT = 8

const markerOf = (node: Node) => node.nodeType === COMMENT ? markers.parse((node as Comment).data) : undefined

const isOpen = (node: Node, path: string): boolean => {
  const marker = markerOf(node)
  return marker?._tag === "Open" && marker.path === path
}

const closeOf = (open: Node, path: string): Node | null => {
  let close = open.nextSibling
  while (close !== null) {
    const marker = markerOf(close)
    if (marker?._tag === "Close" && marker.path === path) return close
    close = close.nextSibling
  }
  return null
}

const matches = (node: Node, tag: string | null, namespace?: string): boolean =>
  tag === null
    ? node.nodeType === TEXT
    : (node as Element).localName === tag && (node as Element).namespaceURI === namespace

const inDefined = (element: Element): boolean => {
  // A parsed document has no window, so nothing in it is defined.
  const registry = element.ownerDocument.defaultView?.customElements
  if (registry === undefined) return false
  for (
    let node: Element | null = element;
    node !== null;
    node = node.parentElement
  ) {
    if (registry.get(node.localName) !== undefined) return true
  }
  return false
}

const emptyValue = (name: string): unknown => name === "value" ? "" : false

/** Input types whose `change` the browser fires when the field loses focus, not when the value changes. */
const changeOnBlur: ReadonlySet<string> = new Set([
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number"
])

const optionDisabled = (option: HTMLOptionElement): boolean =>
  option.disabled ||
  (option.parentElement?.localName === "optgroup" &&
    option.parentElement.hasAttribute("disabled"))

/** Server selection encoded for comparison with `stateOf`. */
const servedSelection = (select: HTMLSelectElement): string => {
  const options = Array.from(select.options)
  const marked = options.map((option) => option.hasAttribute("selected"))
  if (select.multiple) return selection(marked)
  const last = marked.lastIndexOf(true)
  const index = last !== -1
    ? last
    : select.size > 1
    ? -1
    : options.findIndex((option) => !optionDisabled(option))
  return selection(options.map((_, i) => i === index))
}

/** The control an option's change is reported on and held for: its `select`, if it has one. */
const controlOf = (node: Node): Element =>
  (node as Element).localName === "option"
    ? (node as Element).closest("select") ?? (node as Element)
    : node as Element

const inputDefaultAttrs = ["min", "max", "step", "alpha", "colorspace", "multiple", "value", "type"] as const

/** Let the browser resolve defaults such as a range's midpoint. */
const inputDefault = (field: HTMLInputElement): string => {
  const probe = field.ownerDocument.createElement("input")
  for (const name of inputDefaultAttrs) {
    const value = field.getAttribute(name)
    if (value !== null) probe.setAttribute(name, value)
  }
  return probe.value
}

const served = (control: Element): unknown => {
  switch (control.localName) {
    case "input": {
      const field = control as HTMLInputElement
      if (field.type === "checkbox") return field.defaultChecked
      return field.value === field.defaultValue ? field.value : inputDefault(field)
    }
    case "select":
      return servedSelection(control as HTMLSelectElement)
    default:
      return (control as HTMLTextAreaElement).defaultValue
  }
}

const waits = (inst: Kernel.Instance): boolean =>
  inst.tree.served?.(inst) !== undefined && inst.env.ctx === undefined &&
  inst.env.cause === undefined

type HeldProp = readonly [inst: Kernel.Instance, env: Kernel.Env, name: string, value: unknown]

class Edits {
  readonly adopted = new WeakSet<Node>()
  /** Server defaults captured before adoption rewrites attributes. */
  readonly defaults = new WeakMap<Node, unknown>()
  readonly edited = new Set<Element>()
  readonly changedBefore = new Map<Node, boolean>()
  /** Per waiting env, each deferred node with its instance and the control it was tracked under. */
  readonly waiting = new WeakMap<Kernel.Env, Map<Element, readonly [Kernel.Instance, Element]>>()
  readonly held = new WeakMap<Node, HeldProp>()
  /** How many waiting envs track each control's deliveries; the last to flush stops tracking. */
  readonly tracked = new Map<Element, number>()
  readonly watch: (env: Kernel.Env) => void
  readonly base: Kernel.Host<Node>
  readonly setProp: Kernel.Host<Node>["setProp"]
  constructor(watch: (env: Kernel.Env) => void, base: Kernel.Host<Node>) {
    this.watch = watch
    this.base = base
    this.setProp = base.setProp
  }
  hold(inst: Kernel.Instance, node: Node, name: string, value: unknown): void {
    if (this.base.setProp === this.setProp) {
      // Later renders bypass hydration, so intercept host writes to preserve edits.
      ;(this.base as { setProp: Kernel.Host<Node>["setProp"] }).setProp = (node, name, value) => {
        if (!this.patched(node, name, value)) this.setProp(node, name, value)
      }
    }
    this.release(node, name, false)
    this.held.set(node, [inst, inst.env, name, value])
  }
  /** Disable host restoration. Rebase after a bound-value change so later edits compare against it. */
  release(node: Node, name: string, rebase: boolean): void {
    written.get(node)?.delete(name)
    if (rebase) {
      const control = controlOf(node)
      this.defaults.set(control, stateOf(control))
    }
  }
  /** Skip unchanged bindings; a new bound value replaces the edit and resets its baseline. */
  patched(node: Node, name: string, value: unknown): boolean {
    const entry = this.held.get(node)
    if (entry === undefined || entry[2] !== name) return false
    const [inst, env, , held] = entry
    if (inst.closed || inst.env !== env || env.ctx !== undefined || env.cause !== undefined) {
      this.held.delete(node)
      return false
    }
    if (value === undefined) {
      // Released: the field is now uncontrolled, measured from what the view left.
      this.held.delete(node)
      this.setProp(node, name, value)
      this.release(node, name, true)
    } else if (!Object.is(held, value)) {
      this.setProp(node, name, value)
      this.release(node, name, true)
      this.held.set(node, [inst, env, name, value])
    }
    return true
  }
  /** Writes `node`'s held binding back, keeping an edit. */
  reclaim(env: Kernel.Env, node: Node): void {
    const entry = this.held.get(node)
    if (entry === undefined || entry[1] !== env) return
    this.held.delete(node)
    const [inst, , name, value] = entry
    if (!inst.closed && inst.env === env) this.write(node, name, value)
  }
  /** Whether the view binds what the user changes on `control` or, for a select, on its options. */
  bound(control: Element): boolean {
    const nodes = control.localName === "select" ? [control, ...(control as HTMLSelectElement).options] : [control]
    return nodes.some((node) => this.held.has(node) || written.get(node)?.has(userProp(node)!) === true)
  }
  write(node: Node, name: string, value: unknown, report = true): void {
    if (this.patched(node, name, value)) return
    if (this.keeps(node, name, value, report)) {
      keeping(node, name, value, () => this.setProp(node, name, value))
      return
    }
    const field = node as HTMLTextAreaElement
    if (
      name === "value" && field.localName === "textarea" &&
      this.adopted.has(field) && field.value === value
    ) {
      // Assigning even the same value sets the textarea's dirty value flag,
      // so removing server-rendered child text cannot clear its live value.
      const { selectionStart, selectionEnd, selectionDirection } = field
      field.value = value
      if (
        field.selectionStart !== selectionStart ||
        field.selectionEnd !== selectionEnd ||
        field.selectionDirection !== selectionDirection
      ) {
        field.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
      }
    }
    this.setProp(node, name, value)
  }
  take(node: Node, tag: string): void {
    if (
      tag !== "input" && tag !== "textarea" && tag !== "select" &&
      tag !== "option"
    ) return
    this.adopted.add(node)
    if (tag === "option" || this.defaults.has(node)) return
    if (isRadio(node)) {
      // The browser checks the last of several `checked` radios.
      const group = radioGroup(node)
      let checked: HTMLInputElement | undefined
      for (const radio of group) if (radio.defaultChecked) checked = radio
      for (const radio of group) this.defaults.set(radio, radio === checked)
    } else this.defaults.set(node, served(node as Element))
    this.wasChanged(node as Element)
  }
  changed(control: Element): boolean {
    return stateOf(control) !== this.defaults.get(control)
  }
  wasChanged(control: Element): boolean {
    let changed = this.changedBefore.get(control)
    if (changed === undefined) {
      const group = isRadio(control) ? radioGroup(control) : [control]
      changed = group.some((member) => this.changed(member))
      for (const member of group) this.changedBefore.set(member, changed)
    }
    return changed
  }
  keeps(node: Node, name: string, value: unknown, report = true): boolean {
    if (name !== userProp(node)) return false
    const control = controlOf(node)
    if (!this.adopted.has(control) || !this.wasChanged(control)) return false
    if (
      !this.edited.has(control) &&
      (node as any)[name] === (value === undefined ? emptyValue(name) : value)
    ) return false
    if (report) this.edited.add(control)
    return true
  }
  check(control: Element): void {
    if (!this.edited.has(control) && !this.bound(control) && this.wasChanged(control)) this.edited.add(control)
  }
  /** Reports `node`'s edits once `env`'s handlers attach; `node` is a control or a held option. */
  defer(env: Kernel.Env, node: Element, inst: Kernel.Instance): void {
    const control = controlOf(node)
    // Measure later edits from the client view if there was no earlier edit.
    if (!this.wasChanged(control)) this.defaults.set(control, stateOf(control))
    let pending = this.waiting.get(env)
    if (pending === undefined) {
      this.waiting.set(env, pending = new Map())
      this.watch(env)
    }
    if (pending.has(node)) return
    pending.set(node, [inst, control])
    const owners = this.tracked.get(control) ?? 0
    this.tracked.set(control, owners + 1)
    if (owners === 0) this.base.track?.(control, true)
  }
  untrack(control: Element): void {
    const owners = this.tracked.get(control)! - 1
    if (owners > 0) return void this.tracked.set(control, owners)
    this.tracked.delete(control)
    this.base.track?.(control, false)
  }
  flush(env: Kernel.Env): void {
    const pending = this.waiting.get(env)
    if (pending === undefined) return
    this.waiting.delete(env)
    try {
      if (env.cause !== undefined) return
      for (const [node, [inst]] of pending) {
        if (inst.closed || !node.isConnected) continue
        this.reclaim(env, node)
        if (node.localName !== "option") this.check(node)
      }
      this.report()
    } finally {
      for (const [, control] of pending.values()) this.untrack(control)
    }
  }
  report(): void {
    this.changedBefore.clear()
    const controls = Array.from(this.edited)
    this.edited.clear()
    for (const control of controls) {
      const field = control as HTMLInputElement
      if (!field.isConnected || (isRadio(field) && !field.checked)) continue
      this.replay(field, "input")
      // A focused text field gets no `change`: the browser fires it when focus leaves.
      const typing = field.localName === "textarea" ||
        (field.localName === "input" && changeOnBlur.has(field.type))
      if (!typing || field.ownerDocument.activeElement !== field) this.replay(field, "change")
    }
  }
  replay(field: Element, type: string): void {
    if (this.base.replay !== undefined) this.base.replay(field, type)
    else field.dispatchEvent(new Event(type, { bubbles: true }))
  }
}

const keeping = (
  node: Node,
  name: string,
  value: unknown,
  write: () => void
) => {
  Object.defineProperty(node, name, {
    value: value === undefined ? emptyValue(name) : value,
    configurable: true
  })
  try {
    write()
  } finally {
    delete (node as any)[name]
  }
}

interface Opened {
  readonly path: string
  readonly open: Node
}

interface Held {
  readonly first: Node
  readonly last: Node
}

interface Building {
  readonly node: Node
  names: Array<string> | undefined
  /** The properties set on the node, as name/value pairs, written once its stale attributes are gone. */
  props: Array<unknown> | undefined
  /** Whether `made` has written the queued properties, so later ones are written directly. */
  written: boolean
  last: Node | undefined
  readonly rangeDepth: number
  /** Child adoption failed; discard leftover nodes rather than duplicate content. */
  rebuilt?: true
}

const between = (
  base: Kernel.Host<Node>,
  container: Node,
  start: Node | null,
  end: Node | null,
  edges: ReadonlyArray<Node>,
  holds: Map<Node, Held>,
  edits: Edits
): hydrateRun.Adopting<Node> => {
  let at = start
  let parent = container
  const ranges: Array<Opened> = []
  const passed: Array<Node> = [...edges]
  const span: Array<Node> = []
  for (
    let node = start;
    node !== null && node !== end;
    node = node.nextSibling
  ) span.push(node)
  const stack: Array<Building> = [{
    node: container,
    names: undefined,
    props: undefined,
    written: false,
    last: edges[0],
    rangeDepth: 0
  }]
  const fresh = new WeakSet<Node>()
  const taken = new WeakSet<Node>()
  const kept = new WeakSet<Node>()
  let freshDepth = 0
  let holding: Held | undefined
  let bare: Node | undefined
  const missed = new WeakSet<Node>()
  let missing = false
  const ours = new WeakSet<Node>()
  let made = false

  const scopeOf = (node: Node): Node => {
    const list = node.parentNode!
    const range = ranges[ranges.length - 1]
    return range !== undefined && range.open.parentNode === list
      ? range.open
      : list
  }

  const pass = (node: Node): void => {
    const marker = markerOf(node)
    if (marker?._tag === "Open") ranges.push({ path: marker.path, open: node })
    else if (marker !== undefined) ranges.pop()
    passed.push(node)
  }

  const next = (): Node | null => {
    for (;;) {
      if (at === null) {
        if (parent === container) return null
        while (
          ranges.length > 0 && parent.contains(ranges[ranges.length - 1]!.open)
        ) ranges.pop()
        at = parent.nextSibling
        parent = parent.parentNode!
      } else if (at === end) {
        return null
      } else if (at.nodeType === COMMENT) {
        pass(at)
        at = at.nextSibling
      } else if (made && ours.has(at)) {
        at = at.nextSibling
      } else {
        return at
      }
    }
  }

  const resync = (
    first: Node,
    tag: string | null,
    namespace?: string
  ): Node | null => {
    const list = first.parentNode!
    let from = first
    for (
      let index = ranges.length - 1;
      index >= 0 && ranges[index]!.open.parentNode === list;
      index--
    ) {
      const close = closeOf(from, ranges[index]!.path)
      if (close === null) return null
      let candidate = close.nextSibling
      while (
        candidate !== null && candidate !== end &&
        candidate.nodeType === COMMENT
      ) {
        candidate = candidate.nextSibling
      }
      if (candidate === null || candidate === end) return null
      if (matches(candidate, tag, namespace)) {
        let resume: Node | null = null
        for (let node: Node = first; node !== candidate;) {
          const following = node.nextSibling!
          if (node.nodeType === COMMENT) resume ??= node
          else list.removeChild(node)
          node = following
        }
        if (at === first) at = resume ?? candidate
        return candidate
      }
      from = close
    }
    return null
  }

  const drop = (node: Node): void => {
    at = node.nextSibling
    node.parentNode!.removeChild(node)
  }

  // Custom elements may wrap served children, for example in a button.
  const enter = (fits: (node: Node) => boolean): boolean => {
    const wrapper = at
    if (
      wrapper === null || wrapper === end || wrapper.nodeType !== ELEMENT ||
      ours.has(wrapper)
    ) return false
    let first = wrapper.firstChild
    while (first !== null && first.nodeType === COMMENT && !fits(first)) {
      first = first.nextSibling
    }
    if (first === null || !fits(first) || !inDefined(wrapper as Element)) {
      return false
    }
    parent = wrapper
    at = wrapper.firstChild
    return true
  }

  const take = (tag: string | null, namespace?: string): Node | null => {
    if (freshDepth > 0) return null
    let node = next()
    if (node === null) return null
    if (
      node !== bare && !matches(node, tag, namespace) &&
      enter((first) => matches(first, tag, namespace))
    ) node = next()!
    if (node === bare) {
      bare = undefined
      if (!matches(node, tag, namespace)) {
        drop(node)
        return null
      }
      if (parent === container) taken.add(node)
      return node
    }
    if ((missing && missed.has(scopeOf(node))) || !matches(node, tag, namespace)) {
      const scope = scopeOf(node)
      node = resync(node, tag, namespace)
      if (node === null) {
        missed.add(scope)
        missing = true
        return null
      }
      next()
    }
    if (parent === container) taken.add(node)
    return node
  }

  const building = (node: Node): Building | undefined => {
    if (freshDepth > 0) return
    for (let index = stack.length - 1; index > 0; index--) {
      if (stack[index]!.node === node) return stack[index]
    }
  }

  const complete = (
    { node, last: previous, rangeDepth, rebuilt }: Building
  ): void => {
    const element = node as Element
    const inside = parent === element || element.contains(parent)
    // Preserve possible custom-element additions unless child adoption failed.
    let extra = previous === undefined
      ? element.firstChild
      : previous.nextSibling
    if (extra !== null) {
      const keep = !rebuilt && inDefined(element)
      while (extra !== null) {
        const following: ChildNode | null = extra.nextSibling
        if (!keep || markerOf(extra) !== undefined) element.removeChild(extra)
        extra = following
      }
    }
    if (inside) {
      for (let node = parent === element ? null : at; node !== null;) {
        const following = node.nextSibling
        if (markerOf(node) !== undefined) node.parentNode!.removeChild(node)
        node = following
      }
      while (
        ranges.length > rangeDepth &&
        element.contains(ranges[ranges.length - 1]!.open)
      ) ranges.pop()
      at = element.nextSibling
      parent = element.parentNode!
    }
  }

  const host: Kernel.Host<Node> = {
    ...base,
    createElement(tag, props, parentNode) {
      const namespace = namespaceIn(parentNode, tag)
      const node = take(tag, namespace ?? HTML)
      if (node === null) {
        const element = tag === "form" && namespace === undefined
          ? container.ownerDocument!.createElement(tag)
          : base.createElement(tag, props, parentNode)
        fresh.add(element)
        ours.add(element)
        made = true
        freshDepth++
        return element
      }
      stack.push({
        node,
        names: undefined,
        props: undefined,
        written: false,
        last: undefined,
        rangeDepth: ranges.length
      })
      edits.take(node, tag)
      parent = node
      at = node.firstChild
      return node
    },
    createText(text) {
      if (text === "" && holding !== undefined) {
        const node = base.createText(text)
        holds.set(node, holding)
        ours.add(node)
        made = true
        holding = undefined
        return node
      }
      if (bare !== undefined && next() === bare) drop(bare)
      bare = undefined
      const node = text === "" ? null : take(null) as Text | null
      if (node === null) {
        const fresh = base.createText(text)
        ours.add(fresh)
        made = true
        return fresh
      }
      const data = node.data
      if (data !== text) {
        if (!data.startsWith(text)) {
          drop(node)
          const fresh = base.createText(text)
          ours.add(fresh)
          made = true
          return fresh
        }
        node.splitText(text.length)
      }
      at = node.nextSibling
      return node
    },
    setAttr(node, name, value) {
      const entry = building(node)
      if (entry !== undefined) {
        const element = node as Element
        const normalized = attributeOf(element, name)
        if (normalized === undefined) return
        if (
          value !== undefined &&
          url.blockedAttribute(element.localName, normalized, value)
        ) {
          value = undefined
        }
        if (value !== undefined) (entry.names ??= []).push(normalized)
        const served = element.getAttribute(normalized)
        if (value === undefined ? served === null : served === value) return
        return base.setAttr(node, name, value, served ?? undefined)
      }
      base.setAttr(node, name, value)
    },
    setProp(node, name, value) {
      const entry = building(node)
      if (entry === undefined || entry.written) {
        return edits.write(node, name, value)
      }
      // A controlled property keeps the attribute the server wrote for it.
      if (base.controlled?.has(name) === true) (entry.names ??= []).push(name)
      ;(entry.props ??= []).push(name, value)
    },
    made(node, inst) {
      if (freshDepth > 0 && fresh.delete(node)) freshDepth--
      const entry = building(node)
      const waiting = waits(inst)
      // As on a mount, stale attributes go and properties are written before handlers.
      if (entry !== undefined) {
        entry.written = true
        const { names, props } = entry
        const element = node as Element
        if (element.hasAttributes()) {
          let defined: boolean | undefined
          for (const name of element.getAttributeNames()) {
            if (names?.includes(name) === true) continue
            // Attributes on or inside a defined custom element stay.
            defined ??= inDefined(element)
            if (defined) break
            element.removeAttribute(name)
          }
        }
        if (props !== undefined) {
          const user = waiting ? userProp(node) : undefined
          for (let index = 0; index < props.length; index += 2) {
            const name = props[index] as string
            const value = props[index + 1]
            edits.write(node, name, value, !waiting)
            // Defer restoration and edit reporting until the instance can handle events.
            if (name === user && value !== undefined) edits.hold(inst, node, name, value)
          }
        }
        if (edits.adopted.has(element)) {
          // An option is deferred only when held, as its select may belong to a live instance.
          if (element.localName === "option" ? edits.held.has(element) : waiting) edits.defer(inst.env, element, inst)
          else if (element.localName !== "option") edits.check(element)
        }
      }
      if (
        (node as Element).localName === "form" &&
        (node as Element).namespaceURI === HTML
      ) {
        if (waiting) inst.env.waiting.push(() => base.form?.(node))
        else base.form?.(node)
      }
    },
    insert(into, node, before) {
      let index = stack.length
      let own = 0
      while (--index > 0 && stack[index]!.node !== into) {
        if (stack[index]!.node === node) own = index
      }
      const list = stack[index]!.node === into ? stack[index] : undefined
      const held = holds.size > 0 && before === null
        ? holds.get(node)
        : undefined
      if (held !== undefined) {
        // The range can sit in a wrapper the custom element made in `into`.
        let top = held.last
        for (let up = held.first.parentNode; up !== null && up !== into;) {
          top = up
          up = up.parentNode
        }
        if (top.parentNode === into) {
          held.first.parentNode!.insertBefore(node, held.first)
          if (list !== undefined) list.last = top
          return
        }
      }
      if (before !== null || list === undefined) base.insert(into, node, before)
      else {
        const previous = list.last
        let top = node
        for (let up = node.parentNode; up !== null && up !== into;) {
          top = up
          up = up.parentNode
        }
        let ref = previous === undefined
          ? into.firstChild
          : previous.nextSibling
        // A fresh node goes right after the previous one, outside the next child's markers.
        if (top.parentNode === into) {
          while (ref !== top && ref !== null && ref !== end && ref.nodeType === COMMENT) {
            if (!kept.has(ref)) passed.push(ref)
            ref = ref.nextSibling
          }
        }
        if (ref !== top && previous !== top) {
          into.insertBefore(node, ref)
          list.rebuilt = true
          top = node
        }
        list.last = top
      }
      if (own > 0) {
        complete(
          own < stack.length - 1 ? stack.splice(own, 1)[0]! : stack.pop()!
        )
      }
    }
  }

  return {
    host,
    child(path, served) {
      bare = undefined
      if (freshDepth > 0) return
      enter((first) => isOpen(first, path))
      let node = at
      while (node !== null && node !== end && node.nodeType === COMMENT) {
        if (isOpen(node, path)) return
        node = node.nextSibling
      }
      if (node === null || node === end || node.nodeType !== ELEMENT) return
      for (
        let after = node.nextSibling;
        after !== null && after.nodeType === COMMENT;
        after = after.nextSibling
      ) if (isOpen(after, path)) return
      if (!served) {
        missed.add(scopeOf(node))
        missing = true
      } else if (!missing || !missed.has(scopeOf(node))) bare = node
    },
    has(path) {
      for (
        let node = freshDepth > 0 ? null : at;
        node !== null && node !== end && node.nodeType === COMMENT;
        node = node.nextSibling
      ) if (isOpen(node, path)) return true
      return false
    },
    hold(path) {
      holding = undefined
      if (freshDepth > 0) return
      while (
        at !== null && at !== end && at.nodeType === COMMENT &&
        !isOpen(at, path)
      ) {
        pass(at)
        at = at.nextSibling
      }
      if (at === null || at === end) return
      const close = at.nodeType === COMMENT
        ? closeOf(at, path)
        : at.nodeType === ELEMENT
        ? at
        : null
      if (close === null) return
      holding = { first: at, last: close }
      for (
        let node: Node | null = at;
        node !== null;
        node = node === close ? null : node.nextSibling
      ) kept.add(node)
      at = close.nextSibling
    },
    done() {
      for (const node of span) {
        if (!taken.has(node) && !kept.has(node)) {
          node.parentNode?.removeChild(node)
        }
      }
      for (const node of passed) node.parentNode?.removeChild(node)
      edits.report()
    }
  }
}

/** @internal */
export const adopt: hydrateRun.Adopt<Node> = (base, container, path, watch) => {
  const holds = new Map<Node, Held>()
  const edits = new Edits(watch, base)
  let open = container.firstChild
  while (open !== null && !isOpen(open, path)) open = open.nextSibling
  const close = open === null ? null : closeOf(open, path)
  return {
    root: open === null || close === null
      ? undefined
      : between(
        base,
        container,
        open.nextSibling,
        close,
        [open, close],
        holds,
        edits
      ),
    resume(placeholder) {
      const held = holds.get(placeholder)
      if (held === undefined) return undefined
      holds.delete(placeholder)
      const list = held.first.parentNode
      if (list === null) return undefined
      return held.first === held.last
        ? between(
          base,
          list,
          held.first,
          held.last.nextSibling,
          [],
          holds,
          edits
        )
        : between(
          base,
          list,
          held.first.nextSibling,
          held.last,
          [
            held.first,
            held.last
          ],
          holds,
          edits
        )
    },
    live(env) {
      edits.flush(env)
    }
  }
}

/** The states `documentStream` sends after the page, until the document has loaded. */
const streamedIn = (document: Document): hydrateRun.Streamed => (receive, end) => {
  const window = document.defaultView as unknown as Record<string, unknown> | null
  const queued = window?.[markers.streamed]
  const receiver = { push: receive }
  const loading = window !== null && document.readyState === "loading"
  if (loading) window[markers.streamed] = receiver
  else if (window !== null) delete window[markers.streamed]
  if (Array.isArray(queued)) { for (const state of queued) receive(state) }
  if (!loading) {
    end()
    return () => {}
  }
  const stop = () => {
    document.removeEventListener("DOMContentLoaded", done)
    if (window[markers.streamed] === receiver) delete window[markers.streamed]
  }
  const done = () => {
    stop()
    end()
  }
  document.addEventListener("DOMContentLoaded", done)
  return stop
}

/**
 * Mounts a component tree over the HTML `HtmlServer.renderToHtml` rendered of
 * it in `container`, for the life of the current Scope, and returns its root.
 *
 * **When to use**
 *
 * Use when the caller needs the root: to read its Model, send it a message,
 * update its props with `setProps`, or wait for `root.adopted`, which
 * completes when no hydrating instance is still waiting. `hydrate` is the
 * form that runs an app.
 *
 * **Details**
 *
 * It mounts, checks the root and hydrates exactly as `hydrate` does, and
 * fails with the props Effect's error.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const hydrateEffect = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never,
  RP = never,
  EP = never
>(
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & BrowserHost.HtmlRoot<V>,
  props: Component.PropsInput<Props, EP, RP>,
  container: globalThis.Element,
  state: Renderer.State,
  options?: Omit<BrowserHost.MountOptions<V, RF, Events>, "key">
): Effect.Effect<
  Renderer.Root<Model, Msg, Props>,
  EP,
  Exclude<R | RF | RP, Html.Host> | Scope.Scope
> =>
  Effect.suspend(() =>
    BrowserHost.mountRoot(
      component as unknown as Component.Any,
      props,
      container,
      { ...options, key: state["~key"] },
      hydrateRun.hydrating(state, adopt, streamedIn(container.ownerDocument))
    )
  ) as any

/**
 * A Layer that mounts a component tree over the HTML
 * `HtmlServer.renderToHtml` rendered of it in `container`, for as long as
 * the Layer is built. It provides no service: launch it with
 * `Layer.launch`, or merge it into the app's Layer.
 *
 * **When to use**
 *
 * Use to run a server-rendered app in the browser, in place of
 * `BrowserHost.mount`. Reach for `hydrateEffect` when the caller needs the
 * root, to send it messages, update its props or wait for `root.adopted`.
 *
 * **Details**
 *
 * Pass the `state` from `HtmlServer.renderToHtml`, with the server's HTML
 * already in `container` and the same props, to adopt the server's nodes
 * instead of building them. `Router.props` gives the same props on both
 * sides when both Routers are at the same URL, and `decodeProps` reads the
 * props serialized with `includeProps: true`. If the props Effect fails,
 * the Layer fails with that error and leaves the server HTML unchanged.
 * Options are as in `BrowserHost.mount`, except `key`: hydration reads the
 * server's key from `state` automatically.
 *
 * Each instance adopts its server Model and replays `init` only to recover
 * its Commands, so the events `init` emits are dropped; server Commands the
 * Model already has the result of are skipped, and those that missed the
 * budget run now. An instance with `onPropsChange` whose props differ from the
 * server's gets its message before its first render. `onMount` fires on
 * adoption. Where an instance's view stops matching the server's nodes, the
 * nodes before stay adopted and the rest is built fresh, and an instance the
 * server deferred is built fresh. An instance whose state decodes only
 * asynchronously keeps the server's nodes until it has.
 *
 * Custom elements can be defined before hydrating. A defined custom element
 * and its descendants keep attributes the view doesn't write; attributes the
 * view writes take its value. Adoption also follows children into wrappers
 * added by the custom element and preserves trailing nodes, except hydration
 * markers. If child adoption fails, leftover nodes are removed instead.
 *
 * The trade-off: server-only attributes and trailing nodes can remain on or
 * inside defined custom elements when the client view no longer renders them.
 *
 * An instance the server rendered with its provided Layer ready, whose
 * Layer is still building here, keeps the server's nodes until the Layer is
 * ready, and everything else is live at once. Its `LayerPending` entry says
 * `Awaiting`. One whose Layer was pending or failed on the server adopts at
 * once, and its feature slots keep the server's `fallback` nodes while their
 * status is the one the server shipped. A waiting instance is inert: its
 * buttons do nothing, links still navigate through the Router, and a
 * `<form>` submits natively. What the user types or picks in its fields
 * stays, and reaches the fields' `input` and `change` handlers when it adopts.
 * Clicks and submits aren't kept, whether made on a waiting instance or
 * before the client runs. Head sync starts once no instance is waiting.
 *
 * The cache hydrates from the state's `~query` entries. Until `adopted`
 * completes or the Router first navigates, a watch, `get` or `prefetch`
 * over a hydrated entry doesn't fetch, even when it is stale. A `~pending`
 * entry reads as waiting until `HtmlServer.documentStream` sends it, and
 * fetches if the document loads without it.
 *
 * **Example** (Hydrating a server-rendered app)
 *
 * ```ts
 * import { HtmlHydrate, Html } from "effect/ui/html"
 * import { Effect, Layer, Schema } from "effect"
 * import { Renderer } from "effect/ui"
 *
 * const App = Html.component({
 *   name: "App",
 *   model: Schema.Struct({}),
 *   message: Schema.Never
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) => h.h1("Hello")
 * })
 *
 * // The page embeds the state `HtmlServer.renderToHtml` returned.
 * declare const state: Renderer.State
 *
 * // In the browser entry module.
 * Effect.runFork(Layer.launch(HtmlHydrate.hydrate(App, {}, document.getElementById("app")!, state)))
 * ```
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const hydrate = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never,
  RP = never,
  EP = never
>(
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & BrowserHost.HtmlRoot<V>,
  props: Component.PropsInput<Props, EP, RP>,
  container: globalThis.Element,
  state: Renderer.State,
  options?: Omit<BrowserHost.MountOptions<V, RF, Events>, "key">
): Layer.Layer<never, EP, Exclude<R | RF | RP, Html.Host>> =>
  Layer.effectDiscard(
    hydrateEffect(component, props, container, state, options)
  ) as any

/**
 * Returns an Effect that decodes root props from server state using the
 * component's props Schema, failing with `Schema.SchemaError` if missing or invalid.
 *
 * **When to use**
 *
 * Use as the props of `hydrate` or `hydrateEffect` when the server rendered
 * with `includeProps: true` and the client has no other source for them,
 * such as a component embedded in a page another renderer built.
 *
 * **Details**
 *
 * Hydration propagates decoding errors without changing the server HTML.
 * Recover with `Effect.orElseSucceed` to supply fallback props; hydration
 * then adopts the nodes that still match.
 *
 * **Example** (Hydrating with the server's props)
 *
 * ```ts
 * import { HtmlHydrate, Html } from "effect/ui/html"
 * import { Effect, Layer, Schema } from "effect"
 * import { Renderer } from "effect/ui"
 *
 * const News = Html.component({
 *   name: "News",
 *   props: Schema.Struct({ items: Schema.Array(Schema.String) }),
 *   model: Schema.Struct({}),
 *   message: Schema.Never
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) =>
 *     h.ul.children(...h.props.items.map((item) => h.li.key(item).children(item)))
 * })
 *
 * // From `HtmlServer.renderToHtml(News, props, { includeProps: true })`.
 * declare const state: Renderer.State
 *
 * const app = HtmlHydrate.hydrate(
 *   News,
 *   HtmlHydrate.decodeProps(News, state),
 *   document.getElementById("news")!,
 *   state
 * )
 * Effect.runFork(Layer.launch(app))
 * ```
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const decodeProps = <Props>(
  component: { readonly props: Schema.Codec<Props, any> },
  state: Renderer.State
): Effect.Effect<Props, Schema.SchemaError> =>
  Effect.mapError(
    state["~props"] === undefined
      ? Effect.fail(
        new SchemaIssue.Forbidden({
          message: "the state has no ~props: render with includeProps: true"
        })
      )
      : jsonCodecOf(component.props).decode(state["~props"]),
    (issue) => new Schema.SchemaError(issue)
  ) as Effect.Effect<Props, Schema.SchemaError>
