// Counts async_hooks contexts the runtime captures per operation, which is one per
// fiber suspension. Node only: HC_OUT=tmp/hc node hill-climb-tools/async-captures.mjs "<case>"

import { createHook } from "node:async_hooks"
const { cases } = await import(new URL(`../${process.env.HC_OUT ?? "tmp/hc"}/cases.js`, import.meta.url).href)
const c = cases.find((c) => c.name.includes(process.argv[2]))
const inst = await c.make()
await inst.run()
let n = 0
const h = createHook({ init(id, type) { if (type === "effect/Fiber") n++ } }).enable()
const R = 20
for (let i = 0; i < R; i++) await inst.run()
h.disable()
console.log(c.name, "ops", c.operations, "captures/op", (n / (R * c.operations)).toFixed(3))
await inst.dispose?.()
