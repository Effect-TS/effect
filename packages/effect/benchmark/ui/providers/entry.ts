import { Effect, Exit, Schema, Scope } from "effect"
import { Component, UiSchema, type View } from "effect/ui"
import { BrowserHost, Html, HtmlHydrate, HtmlServer } from "effect/ui/html"

// One owner of shared state, one reader tree, and two ways to put the owner above the readers:
// rendered in the root's view, or hosted on the root with `Component.withProviders`. See run.mjs.

const counts = { app: 0, closure: 0, list: 0, reader: 0, plain: 0, provider: 0, props: 0 }

const Row = Schema.Struct({ id: Schema.String, label: Schema.String })
type Row = typeof Row.Type

const ProviderMessage = UiSchema.TaggedEnum({
  Touch: {},
  Open: { id: Schema.String }
})

/** The owner. It shares `open` and `tenant`, so `Touch` changes its Model but not what it shares. */
const Provider = Component.define({
  name: "Provider",
  props: Schema.Struct({ tenant: Schema.optional(Schema.String) }),
  model: Schema.Struct({ open: Schema.NullOr(Schema.String), touches: Schema.Number }),
  message: ProviderMessage,
  shares: {
    value: ({ model, props }) => ({ open: model.open, tenant: props.tenant ?? "none" }),
    receives: ["Touch", "Open"]
  }
}).make({
  init: () => ({ open: null, touches: 0 }),
  update: ($, message) => {
    counts.provider++
    return ProviderMessage.match(message, {
      Touch: () => ({ ...$.model, touches: $.model.touches + 1 }),
      Open: ({ id }) => ({ ...$.model, open: $.model.open === id ? null : id })
    })
  }
})

/** Sends to the Provider. It reads nothing, so no Provider update renders it. */
const Poker = Html.component({ name: "Poker", model: Schema.Null, message: ProviderMessage }).make({
  init: () => null,
  update: ($, message) => $.send(Provider, message),
  view: (h) =>
    h.div(
      h.button.class("poke-touch").on("click", ProviderMessage.Touch()).children("touch"),
      h.button.class("poke-open").on("click", ProviderMessage.Open({ id: "r0" })).children("open")
    )
})

/** A row that reads the Provider. */
const ReaderRow = Html.component({
  name: "Reader",
  props: Schema.Struct({ row: Row }),
  model: Schema.Null,
  message: Schema.Never,
  reads: { provider: Provider }
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    counts.reader++
    return h.li.class("row").attrs({
      "data-open": h.reads.provider.open === h.props.row.id ? "" : undefined,
      "data-tenant": h.reads.provider.tenant
    }).children(h.span(h.props.row.label))
  }
})

/** The same row without the read. */
const PlainRow = Html.component({
  name: "Plain",
  props: Schema.Struct({ row: Row }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    counts.plain++
    return h.li.class("row").children(h.span(h.props.row.label))
  }
})

const AppProps = Schema.Struct({
  count: Schema.Number,
  /** Every `readEvery`th row reads the Provider; the others are plain rows. */
  readEvery: Schema.Number
})
const AppModel = Schema.Struct({ rows: Schema.Array(Row), ticks: Schema.Number, tenant: Schema.String })
type AppModel = typeof AppModel.Type
const AppMessage = UiSchema.TaggedEnum({ Tick: {}, Tenant: { tenant: Schema.String } })
type AppMessage = typeof AppMessage.Type

const app = { name: "App", props: AppProps, model: AppModel, message: AppMessage } as const
const init = ($: { readonly props: typeof AppProps.Type }): AppModel => ({
  rows: Array.from({ length: $.props.count }, (_, i) => ({ id: "r" + i, label: "Row " + i })),
  ticks: 0,
  tenant: "a"
})
const update = ($: { readonly model: AppModel }, message: AppMessage): AppModel =>
  AppMessage.match(message, {
    Tick: () => ({ ...$.model, ticks: $.model.ticks + 1 }),
    Tenant: ({ tenant }) => ({ ...$.model, tenant })
  })

const AppDef = Html.component(app)
type H = Component.Helper<typeof AppDef>
type Rows = (h: H, model: AppModel) => View.Content<AppMessage, Component.Shared<"Provider">>

/** A normal component between the root and the rows: it skips when its props are equal. */
const List = Html.component({
  name: "List",
  props: Schema.Struct({ rows: Schema.Array(Row), readEvery: Schema.Number }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    counts.list++
    return h.ul.children(h.props.rows.map((item, index) =>
      index % h.props.readEvery === 0
        ? ReaderRow(h, { key: item.id, props: { row: item } })
        : PlainRow(h, { key: item.id, props: { row: item } })
    ))
  }
})

// The two shapes of the tree under the root.
const shapes: Record<"boundary" | "flat", Rows> = {
  /** root -> List -> rows: the rows sit behind a component that skips. */
  boundary: (h, model) => List(h, { key: "list", props: { rows: model.rows, readEvery: h.props.readEvery } }),
  /** root -> rows: the rows are written straight into the root's view. */
  flat: (h, model) =>
    h.ul.children(model.rows.map((item, index) =>
      index % h.props.readEvery === 0
        ? ReaderRow(h, { key: item.id, props: { row: item } })
        : PlainRow(h, { key: item.id, props: { row: item } })
    ))
}

const content = (h: H, model: AppModel, rows: Rows) =>
  h.div(
    h.span.class("ticks").children(String(model.ticks)),
    Poker(h, { key: "poke" }),
    rows(h, model)
  )

/** The root without an owner in its view: `withProviders` hosts one on it. */
const bare = (rows: Rows) =>
  AppDef.make({
    init,
    update,
    view: (h, model) => {
      counts.app++
      return content(h, model, rows)
    }
  })

/** The root with the owner rendered in its view, around everything else. */
const wrapped = (rows: Rows, derived: boolean) =>
  AppDef.make({
    init,
    update,
    view: (h, model) => {
      counts.app++
      return Provider(h, {
        key: "provider",
        props: derived ? { tenant: model.tenant } : {},
        view: () => {
          counts.closure++
          return content(h, model, rows)
        }
      })
    }
  })

const derive = (_: typeof AppProps.Type, model: AppModel) => {
  counts.props++
  return { tenant: model.tenant }
}

const make = (shape: "boundary" | "flat") => {
  const rows = shapes[shape]
  return {
    ["tree-" + shape]: wrapped(rows, false),
    ["hosted-" + shape]: Component.withProviders(bare(rows), [Provider]),
    ["tree-props-" + shape]: wrapped(rows, true),
    ["hosted-props-" + shape]: Component.withProviders(bare(rows), [[Provider, derive]])
  }
}
const variants: Record<string, ReturnType<typeof wrapped>> = {
  ...make("boundary"),
  ...make("flat")
} as never

// -- what a figure is --------------------------------------------------------------------------
// Wall-clock time on an otherwise idle page, from just before the message is sent (or the mount
// starts) to the first microtask after the render flush, as in ../headless-rows. Layout and paint
// are not included.
const task = () =>
  new Promise<void>((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => resolve()
    channel.port2.postMessage(0)
  })
let hops = 0
const settle = async (done: () => boolean, label: string): Promise<number> => {
  await Promise.resolve()
  let end = performance.now()
  if (done()) return end
  for (let i = 0; i < 200; i++) {
    await task()
    hops++
    end = performance.now()
    if (done()) return end
  }
  throw new Error("bench: the change never showed: " + label)
}
const check = (condition: boolean, message: string) => {
  if (!condition) throw new Error("bench check failed: " + message)
}
const median = (values: Array<number>) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]

// The smallest step `performance.now()` takes here, in milliseconds.
const resolution = (): number => {
  let least = Infinity
  for (let i = 0; i < 50; i++) {
    const from = performance.now()
    let to = performance.now()
    while (to === from) to = performance.now()
    least = Math.min(least, to - from)
  }
  return least
}

type Counts = typeof counts
const since = (before: Counts, repeats: number): Counts => {
  const out = { ...counts }
  for (const key of Object.keys(out) as Array<keyof Counts>) out[key] = (out[key] - before[key]) / repeats
  return out
}

type Op = "open" | "touch" | "tick" | "tenant"

const pass = async (
  name: string,
  count: number,
  readEvery: number,
  repeats: number,
  warmups: number,
  cycles: number,
  order: ReadonlyArray<Op>
) => {
  const App = variants[name]
  check(App !== undefined, "no variant " + name)
  const derived = name.includes("props")
  const readers = Math.ceil(count / readEvery)
  const props = { count, readEvery }
  hops = 0
  const container = document.body.appendChild(document.createElement("div"))
  const rows = () => container.querySelectorAll("li.row")
  const opened = () => container.querySelectorAll("li.row[data-open]").length
  const tenants = (tenant: string) => container.querySelectorAll("li.row[data-tenant=\"" + tenant + "\"]").length
  const ticks = () => container.querySelector(".ticks")!.textContent

  // Mount and unmount, `cycles` times. The last mount stays for the updates.
  const mounts: Array<number> = []
  const unmounts: Array<number> = []
  let before = { ...counts }
  let scope = Effect.runSync(Scope.make())
  let start = 0
  let root: { readonly send: (message: AppMessage) => void }
  for (let cycle = 0;; cycle++) {
    before = { ...counts }
    scope = Effect.runSync(Scope.make())
    start = performance.now()
    root = await Effect.runPromise(Scope.provide(BrowserHost.mountEffect(App, props, container), scope)) as never
    mounts.push((await settle(() => rows().length === count, name + " mount")) - start)
    if (cycle === cycles - 1) break
    await task()
    start = performance.now()
    await Effect.runPromise(Scope.close(scope, Exit.void))
    unmounts.push(performance.now() - start)
    check(rows().length === 0, "unmounted")
    await task()
  }
  const mountCounts = since(before, 1)
  const mountHops = hops
  hops = 0
  check(tenants(derived ? "a" : "none") === readers, "every reader read the Provider at mount")

  // Each operation runs `warmups` times unmeasured first, so none is timed colder than another: an in-view
  // Provider's `touch` runs the code `tick` runs, and a hosted one's doesn't.
  const measure = async (
    go: (index: number) => void,
    done: (index: number) => boolean,
    label: string
  ) => {
    const times: Array<number> = []
    let from = { ...counts }
    for (let i = -warmups; i < repeats; i++) {
      if (i === 0) from = { ...counts }
      start = performance.now()
      go(i)
      const time = (await settle(() => done(i), name + " " + label)) - start
      if (i >= 0) times.push(time)
    }
    return { samples: [...times], ms: median(times), counts: since(from, repeats) }
  }

  const pokeOpen = container.querySelector<HTMLButtonElement>("button.poke-open")!
  const pokeTouch = container.querySelector<HTMLButtonElement>("button.poke-touch")!
  let was = 0
  let sent = 0
  let shown: string | null = null
  const ops: Record<Op, () => ReturnType<typeof measure>> = {
    // A Provider message that changes what it shares: every reader renders, one row's attribute changes.
    open: () =>
      measure(() => {
        was = opened()
        pokeOpen.click()
      }, () =>
        opened() !== was, "open"),
    // A Provider message that changes its Model but not what it shares.
    touch: () =>
      measure(() => {
        sent = counts.provider
        pokeTouch.click()
      }, () =>
        counts.provider === sent + 1, "touch"),
    // A root message the Provider has nothing to do with.
    tick: () =>
      measure(() => {
        shown = ticks()
        root.send(AppMessage.Tick())
      }, () =>
        ticks() !== shown, "tick"),
    // A root message that changes the props the Provider derives from the root's Model.
    tenant: () =>
      measure(
        (i) => root.send(AppMessage.Tenant({ tenant: "t" + (i + warmups) })),
        (i) => tenants("t" + (i + warmups)) === readers,
        "tenant"
      )
  }
  const ran: Partial<Record<Op, Awaited<ReturnType<typeof measure>>>> = {}
  for (const op of order) {
    if (op !== "tenant" || derived) ran[op] = await ops[op]()
  }
  const { open, tenant, tick, touch } = ran
  const updateHops = hops
  check(updateHops === 0, name + ": an update showed later than the first microtask")
  check(open === undefined || open.counts.reader === readers, name + ": open renders every reader once")
  check(touch === undefined || touch.counts.reader === 0, name + ": touch renders no reader")
  check(tick === undefined || tick.counts.reader === 0, name + ": tick renders no reader")
  check(tenant === undefined || tenant.counts.reader === readers, name + ": tenant renders every reader once")

  start = performance.now()
  await Effect.runPromise(Scope.close(scope, Exit.void))
  unmounts.push(performance.now() - start)
  container.remove()

  // Server render once, then hydrate that HTML `cycles` times.
  const rendered = await Effect.runPromise(HtmlServer.renderToHtml(App, props) as Effect.Effect<any>)
  const hydrates: Array<number> = []
  for (let cycle = 0; cycle < cycles; cycle++) {
    const target = document.body.appendChild(document.createElement("div"))
    target.innerHTML = rendered.html
    check(target.querySelectorAll("li.row").length === count, "the server rendered every row")
    const firstRow = target.querySelector("li.row")!
    const hydrateScope = Effect.runSync(Scope.make())
    await task()
    start = performance.now()
    const hydrated = await Effect.runPromise(
      Scope.provide(HtmlHydrate.hydrateEffect(App, props, target, rendered.state), hydrateScope)
    )
    await Effect.runPromise(hydrated.adopted)
    hydrates.push(performance.now() - start)
    check(target.querySelector("li.row") === firstRow, "adopted")
    // Live after hydration: a Provider message reaches the first row.
    target.querySelector<HTMLButtonElement>("button.poke-open")!.click()
    await settle(() => firstRow.hasAttribute("data-open"), name + " hydrated open")
    await Effect.runPromise(Scope.close(hydrateScope, Exit.void))
    target.remove()
  }

  return {
    readers,
    resolution: resolution(),
    mount: median(mounts),
    unmount: median(unmounts),
    hydrate: median(hydrates),
    open: open?.ms,
    touch: touch?.ms,
    tick: tick?.ms,
    tenant: tenant?.ms,
    samples: { open: open?.samples, touch: touch?.samples, tick: tick?.samples, tenant: tenant?.samples },
    counts: {
      mount: mountCounts,
      open: open?.counts,
      touch: touch?.counts,
      tick: tick?.counts,
      tenant: tenant?.counts
    },
    mountHops,
    updateHops
  }
}

// For --profile: mount once, then repeat one operation.
let live:
  | { readonly container: HTMLElement; readonly root: { readonly send: (message: AppMessage) => void } }
  | undefined
;(window as any).prepare = async (name: string, count: number, readEvery: number) => {
  const container = document.body.appendChild(document.createElement("div"))
  const root = await Effect.runPromise(
    Scope.provide(
      BrowserHost.mountEffect(variants[name], { count, readEvery }, container),
      Effect.runSync(Scope.make())
    )
  )
  await task()
  live = { container, root: root as never }
}
;(window as any).step = async (op: "open" | "touch" | "tick" | "tenant", times: number) => {
  const { container, root } = live!
  const pokeOpen = container.querySelector<HTMLButtonElement>("button.poke-open")!
  const pokeTouch = container.querySelector<HTMLButtonElement>("button.poke-touch")!
  for (let i = 0; i < times; i++) {
    if (op === "open") pokeOpen.click()
    else if (op === "touch") pokeTouch.click()
    else if (op === "tick") root.send(AppMessage.Tick())
    else root.send(AppMessage.Tenant({ tenant: "t" + i }))
    await Promise.resolve()
  }
}
;(window as any).variants = Object.keys(variants)
;(window as any).bench = pass
