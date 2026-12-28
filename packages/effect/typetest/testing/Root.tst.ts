import { Arbitrary, Context, Effect, Layer, Schema } from "effect"
import { Test } from "effect/testing"
import { describe, expect, it } from "tstyche"

class Database extends Context.Service<Database, { readonly rows: Array<string> }>()("Database") {
  static readonly layer: Layer.Layer<Database> = Layer.sync(Database, () => ({ rows: [] }))
}

class Orders extends Context.Service<Orders, { readonly place: (item: string) => Effect.Effect<void> }>()("Orders") {
  static readonly layer: Layer.Layer<Orders, never, Database> = Layer.effect(
    Orders,
    Effect.map(Effect.service(Database), (db) => ({
      place: (item: string) => Effect.sync(() => void db.rows.push(item))
    }))
  )
}

class Billing extends Context.Service<Billing, { readonly charge: number }>()("Billing") {}

declare const billingLayer: Layer.Layer<Billing>
declare const ordersFromDbAndBilling: Layer.Layer<Orders, never, Database | Billing>
declare const dbFromBilling: Layer.Layer<Database, never, Billing>

const app: Layer.Layer<Orders, never, Database> = Orders.layer

describe("Test.root", () => {
  // U27
  it("takes specs that need nothing in a list or a block and returns a Root", () => {
    const fromList = Test.root([Test.test("t")(Effect.void)])
    expect(fromList).type.toBe<Test.Root>()
    expect(fromList).type.toBeAssignableTo<Test.Suite<never, never>>()
    expect(fromList).type.toBeAssignableTo<Test.Spec<never, never>>()

    const fromBlock = Test.root(function*() {
      yield* Test.test("t")(Effect.void)
    })
    expect(fromBlock).type.toBe<Test.Root>()

    const labeledList = Test.root("file")([Test.test("t")(Effect.void)])
    expect(labeledList).type.toBe<Test.Root>()

    const labeledBlock = Test.root("file")(function*() {
      yield* Test.test("t")(Effect.void)
    })
    expect(labeledBlock).type.toBe<Test.Root>()

    const selfProvided = Test.root({ label: "file", timeout: "1 second" })([
      Test.test({ label: "t", layer: Database.layer })(Effect.service(Database)),
      Test.suite({ label: "s", shared: Database.layer })([
        Test.beforeAll(Effect.service(Database)),
        Test.test("inner")(Effect.service(Database))
      ])
    ])
    expect(selfProvided).type.toBe<Test.Root>()

    const plainSuite = Test.suite("not a root")([Test.test("t")(Effect.void)])
    expect(plainSuite).type.not.toBeAssignableTo<Test.Root>()
  })

  // U28
  it("rejects a spec that still needs a service and a yielded Effect", () => {
    expect(Test.root).type.not.toBeCallableWith([Test.test("t")(Effect.service(Database))])
    expect(Test.root).type.not.toBeCallableWith(function*() {
      yield* Test.test("t")(Effect.service(Database))
    })
    expect(Test.root("file")).type.not.toBeCallableWith([Test.test("t")(Effect.service(Database))])
    expect(Test.root("file")).type.not.toBeCallableWith(function*() {
      yield* Test.test("t")(Effect.service(Database))
    })
    expect(Test.root({ layer: Database.layer })).type.not.toBeCallableWith([
      Test.test("t")(Effect.service(Billing))
    ])
    expect(Test.root({ shared: Database.layer })).type.not.toBeCallableWith([
      Test.test("t")(Effect.service(Billing))
    ])
    expect(Test.root({ shared: Database.layer })).type.not.toBeCallableWith([
      Test.suite("nested")([Test.test("t")(Effect.service(Billing))])
    ])

    expect(Test.root).type.not.toBeCallableWith(function*() {
      yield* Effect.void
    })
    expect(Test.root("file")).type.not.toBeCallableWith(function*() {
      yield* Effect.void
    })
    expect(Test.root({ shared: Database.layer })).type.not.toBeCallableWith(function*() {
      yield* Effect.service(Database)
    })
    expect(Test.root).type.not.toBeCallableWith([Effect.void])
    expect(Test.root("file")).type.not.toBeCallableWith([Effect.void])
  })

  it("rejects a spec whose requirements widened to any", () => {
    // as an overload that falls back to `any` makes them
    const widened = Effect.void as Effect.Effect<void, never, any>
    expect(Test.root).type.not.toBeCallableWith([Test.test("t")(widened)])
    expect(Test.root).type.not.toBeCallableWith(function*() {
      yield* Test.test("t")(widened)
    })
  })

  // U29
  it("provides layer to the tests of the file and shared to the whole file and to its layer", () => {
    const withLayer = Test.root({ label: "file", layer: Database.layer })([
      Test.test("top")(Effect.service(Database)),
      Test.suite("nested")([Test.test("inner")(Effect.service(Database))])
    ])
    expect(withLayer).type.toBe<Test.Root>()

    const withSharedAndLayerList = Test.root({ label: "shop", shared: Database.layer, layer: app })([
      Test.beforeAll(Effect.service(Database)),
      Test.beforeEach(Effect.service(Database)),
      Test.test("direct")(Effect.all([Effect.service(Database), Effect.service(Orders)])),
      Test.dynamic(
        Effect.map(Effect.service(Database), () => Test.test("made")(Effect.service(Orders)))
      ),
      Test.suite({ label: "nested", shared: Orders.layer })([
        Test.beforeAll(Effect.service(Orders)),
        Test.test("inner")(Effect.service(Orders))
      ])
    ])
    expect(withSharedAndLayerList).type.toBe<Test.Root>()

    const withSharedAndLayerBlock = Test.root({ label: "shop", shared: Database.layer, layer: app })(function*() {
      yield* Test.beforeAll(Effect.service(Database))
      yield* Test.beforeEach(Effect.service(Database))
      yield* Test.test("direct")(Effect.all([Effect.service(Database), Effect.service(Orders)]))
      yield* Test.dynamic(
        Effect.map(Effect.service(Database), () => Test.test("made")(Effect.service(Orders)))
      )
    })
    expect(withSharedAndLayerBlock).type.toBe<Test.Root>()
  })

  // U30
  it("rejects a root shared layer with requirements and a root layer needing what shared does not provide", () => {
    expect(Test.root).type.toBeCallableWith({ shared: Database.layer, layer: app })

    expect(Test.root).type.not.toBeCallableWith({ shared: app })
    expect(Test.root).type.not.toBeCallableWith({ layer: app })
    expect(Test.root).type.not.toBeCallableWith({ shared: billingLayer, layer: app })
    expect(Test.root).type.not.toBeCallableWith({ shared: Database.layer, layer: ordersFromDbAndBilling })
    expect(Test.root).type.not.toBeCallableWith({ shared: dbFromBilling, layer: billingLayer })
  })

  // U31
  it("rejects a hook or dynamic maker needing a service only the root's layer provides", () => {
    // Finding: `RootBody` has two overloaded call signatures (list and block), so TypeScript
    // reports TS2769 on the call expression (list) or `function*()` (block) rather than on the
    // offending child line; the diagnostic still identifies `Hook<Orders, void>` / `Spec<never, Orders>`
    // as not assignable to `Child<Database | Orders, Database>`.
    // @ts-expect-error Type 'Hook<Orders, void>' is not assignable to type 'Child<Database | Orders, Database>'
    Test.root({ shared: Database.layer, layer: app })([
      Test.beforeAll(Effect.asVoid(Effect.service(Orders))),
      Test.test("t")(Effect.service(Orders))
    ])

    // @ts-expect-error Type 'Spec<never, Orders>' is not assignable to type 'Child<Database | Orders, Database>'
    Test.root({ shared: Database.layer, layer: app })([
      Test.dynamic(Effect.map(Effect.service(Orders), () => Test.test("t")(Effect.void))),
      Test.test("t")(Effect.service(Orders))
    ])

    Test.root({ shared: Database.layer, layer: app })(
      // @ts-expect-error Type 'Hook<Orders, void>' is not assignable to type 'Child<Database | Orders, Database>'
      function*() {
        yield* Test.beforeAll(Effect.asVoid(Effect.service(Orders)))
        yield* Test.test("t")(Effect.service(Orders))
      }
    )

    const shopRoot = Test.root({ shared: Database.layer, layer: app })
    expect(shopRoot).type.not.toBeCallableWith([
      Test.beforeEach(Effect.service(Orders)),
      Test.test("t")(Effect.service(Orders))
    ])
    expect(shopRoot).type.not.toBeCallableWith([
      Test.suite("nested")([
        Test.afterAll(Effect.service(Orders)),
        Test.test("t")(Effect.service(Orders))
      ])
    ])
    expect(shopRoot).type.not.toBeCallableWith(function*() {
      yield* Test.dynamic(Effect.map(Effect.service(Orders), () => Test.test("t")(Effect.void)))
    })
  })

  // U32
  it("rejects a hook of the root that still needs a service", () => {
    expect(Test.root).type.not.toBeCallableWith([Test.beforeAll(Effect.service(Database))])
    expect(Test.root).type.not.toBeCallableWith(function*() {
      yield* Test.beforeAll(Effect.service(Database))
    })
    expect(Test.root("file")).type.not.toBeCallableWith([Test.beforeEach(Effect.service(Database))])
    expect(Test.root("file")).type.not.toBeCallableWith(function*() {
      yield* Test.afterAll(Effect.service(Database))
    })
    expect(Test.root({ shared: Database.layer })).type.not.toBeCallableWith([
      Test.beforeEach(Effect.service(Billing))
    ])
    expect(Test.root({ shared: Database.layer })).type.not.toBeCallableWith(function*() {
      yield* Test.aroundEach(Effect.service(Database), Effect.service(Billing))
    })
  })

  // U33
  it("type-checks a property test in a root's list", () => {
    const plainAndEffect = Test.root([
      Test.prop("tuple")([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a),
      Test.prop("record")(
        { n: Schema.Int, s: Arbitrary.schema(Schema.String) },
        ({ n, s }) => typeof n === "number" && typeof s === "string"
      ),
      Test.prop("effect")([Schema.Int], ([n]) => Effect.succeed(n === n)),
      Test.prop("generator")([Schema.Int], function*([n]) {
        yield* Effect.void
        return n === n
      })
    ])
    expect(plainAndEffect).type.toBe<Test.Root>()

    const withRootLayers = Test.root({ shared: Database.layer, layer: app })([
      Test.prop("uses layer")([Schema.Int], () => Effect.as(Effect.service(Orders), true)),
      Test.prop("uses both")(
        [Schema.Int],
        () => Effect.as(Effect.all([Effect.service(Database), Effect.service(Orders)]), true)
      ),
      Test.prop("uses shared")([Schema.Int], function*() {
        yield* Effect.service(Database)
        return true
      })
    ])
    expect(withRootLayers).type.toBe<Test.Root>()

    expect(Test.root).type.not.toBeCallableWith([
      Test.prop("unprovided")([Schema.Int], () => Effect.as(Effect.service(Billing), true))
    ])
  })
})
