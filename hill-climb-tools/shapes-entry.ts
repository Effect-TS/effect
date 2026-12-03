import { Effect, Exit, Schema, Scope } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"

const Msg = UiSchema.TaggedEnum({ Set: { kind: Schema.String, n: Schema.Number } })
const Def = Html.component({
  name: "Shapes",
  model: Schema.Struct({ kind: Schema.String, n: Schema.Number }),
  message: Msg
})
const classes = ["col-md-4", "col-md-3", "col-md-5"]
const row = (h: any, i: number, variant: number, attr?: string) =>
  (attr === undefined ? h.tr : h.tr.attr("data-id", attr)).key(String(i)).children(
    h.td.class("col-md-1").children(String(i)),
    h.td.class(classes[variant]).children(h.a.on("click", Msg.Set({ kind: "", n: 0 })).children("label " + i)),
    h.td.class("col-md-1").children(
      h.a.on("click", Msg.Set({ kind: "", n: 0 })).children(
        h.span.class("glyphicon", "glyphicon-remove").attr("aria-hidden", "true")
      )
    ),
    h.td.class("col-md-6")
  )
const variantOf: Record<string, (i: number) => number> = {
  unlike: (i) => i % 3,
  pairs: (i) => Math.floor(i / 2) % 2,
  triples: (i) => Math.floor(i / 3) % 2,
  varying: () => 0,
  uniform: () => 0
}
const App = Def.make({
  init: () => ({ kind: "uniform", n: 0 }),
  update: (_, m) => ({ kind: m.kind, n: m.n }),
  view: (h, { kind, n }) =>
    h.table.class("table").children(h.tbody.children(Array.from({ length: n }, (_, i) =>
      row(h, i, variantOf[kind]!(i), kind === "varying" ? String(i) : undefined)
    )))
})
const task = () => new Promise<void>((resolve) => {
  const c = new MessageChannel()
  c.port1.onmessage = () => resolve()
  c.port2.postMessage(0)
})
;(window as any).shapes = async (kind: string, n: number, warm: number, steps: number) => {
  const container = document.body.appendChild(document.createElement("div"))
  const scope = Effect.runSync(Scope.make())
  const root = await Effect.runPromise(Scope.provide(BrowserHost.mountEffect(App, {}, container), scope))
  for (let i = 0; i < 20 && container.querySelector("tbody") === null; i++) await task()
  const tbody = container.querySelector("tbody")!
  const times: Array<number> = []
  for (let i = 0; i < warm + steps; i++) {
    root.send(Msg.Set({ kind, n: 0 }))
    for (let j = 0; j < 20 && tbody.children.length !== 0; j++) await task()
    await task()
    const start = performance.now()
    root.send(Msg.Set({ kind, n }))
    await Promise.resolve()
    let end = performance.now()
    for (let j = 0; j < 50 && tbody.children.length !== n; j++) { await task(); end = performance.now() }
    if (tbody.children.length !== n) throw new Error("not rendered")
    if (i >= warm) times.push(end - start)
    await task()
  }
  await Effect.runPromise(Scope.close(scope, Exit.void))
  container.remove()
  times.sort((a, b) => a - b)
  return times[Math.floor(times.length / 2)]
}
