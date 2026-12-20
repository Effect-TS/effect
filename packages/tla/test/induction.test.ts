import { prove } from "#tla"
import { add, induct, residual, Term } from "#tla/induction"
import { Evaluator, Sources } from "#tla/symbolic"
import { expect, it } from "vitest"

it("checks both sides of a symbolic guard over unbounded integers", () => {
  const x = new Term("x")
  const y = new Term("y")
  const paths = induct((p) => {
    p.assume(0, x)
    p.assume(0, y)
    if (p.le(x, y)) p.prove("monotone", add(x, 1), add(y, 1))
    else p.prove("discrete", add(y, 1), x)
  })
  expect(paths).toHaveLength(2)
  expect(() =>
    induct((p) => {
      p.assume(1_000_000_000, x)
      p.prove("finite bound", x, 1_000_000_000)
    })
  ).toThrow(/Unproved finite bound/)
})

it("keeps recursively invoked callbacks attached to the original cell", () => {
  const sources = new Sources(
    new Map([[
      "root.ts",
      `
    export const counters = () => {
      let total = 0
      const update = (repeat: boolean) => {
        total++
        if (repeat) update(false)
        return total
      }
      return update
    }
  `
    ]])
  )
  const [path] = induct((path) => {
    const vm = new Evaluator(sources, {
      path,
      globals: {},
      runtime: new Map(),
      loop() {
        throw new Error("unexpected loop")
      },
      read(obj, k) {
        return obj[k]
      },
      write(obj, k, v) {
        obj[k] = v
      }
    })
    const make = vm.exported("root.ts", "counters")
    const first = make()
    const second = make()
    path.check("independent activations", first(true) === 2 && second(false) === 1 && first(false) === 3)
  })
  const writes = path.operations.filter((op) => op.startsWith("<<\"store\""))
  expect(writes).toHaveLength(4)
  const cells = writes.map((op) => op.split(", ")[1])
  expect(cells[0]).toBe(cells[1])
  expect(cells[0]).not.toBe(cells[2])
  expect(cells[0]).toBe(cells[3])
})

it("interprets a leading super call and rejects a replacement receiver", () => {
  const construct = (body: string) =>
    induct((path) => {
      const vm = new Evaluator(
        new Sources(
          new Map([[
            "root.ts",
            `
      class Base {
        constructor(value) { this.value = value; ${body} }
      }
      export class Child extends Base {
        constructor(value = "fallback") { super(value); this.saved = this.value }
      }
    `
          ]])
        ),
        {
          path,
          globals: {},
          runtime: new Map(),
          loop() {
            throw new Error("unexpected loop")
          },
          read(obj, k) {
            return obj[k]
          },
          write(obj, k, v) {
            obj[k] = v
          }
        }
      )
      const Child = vm.exported("root.ts", "Child")
      path.check("default parameter", new Child().saved === "fallback")
      expect(new Child(null).saved).toBeNull()
      expect(new Child(42).saved).toBe(42)
    })
  construct("")
  expect(() => construct("return {}")).toThrow(/Unsupported/)
})

it.each(["captured read", "closure", "observer", "return", "postcondition"])(
  "rejects a stale %s in the residual transition relation",
  (fault) => {
    const paths = induct((path) => {
      const env = {}
      const other = {}
      const fn = () => {}
      const worker = {}
      path.step("bind", env, "open", false)
      path.step("closure", fn, "source.ts:1", env)
      path.step("store", worker, "observer", fn)
      path.step("store", env, "open", true)
      path.step("notify", worker, fault === "observer" ? other : fn, {})
      path.step("call", fn, {}, fault === "closure" ? other : env)
      path.step("load", env, "open", fault !== "captured read")
      path.step("return", fault === "return" ? other : fn, undefined)
      path.expect("remains open", env, "open", fault !== "postcondition")
    })
    expect(() => residual(paths, "test")).toThrow(/Unproved state transition/)
  }
)

it("fails a transition proof if the generated heap update drops stores", { timeout: 60_000 }, async () => {
  const paths = induct((path) => {
    const x = new Term("x")
    path.assume(0, x)
    path.prove("nonnegative", 0, x)
  })
  const [transitions] = residual(paths, "test").batches
  const source = transitions.replace("THEN Store(m,op) ELSE m", "THEN m ELSE m")
  expect(source).not.toBe(transitions)
  const result = await prove({ source, workers: 1 })
  expect(result.obligations.some((o) => o.status === "failed")).toBe(true)
})
