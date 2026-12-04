import { assert } from "@effect/vitest"

import { Clock, Config, Context, Data, Effect, Exit, Layer, LogLevel, Option, Schema } from "effect"

import { Test, TestClock, TestLogger } from "effect/testing"

// -----------------------------------------------------------------------------
// The app: a shop whose `Orders` service checks carts out against a database,
// a payment gateway and a mailer
// -----------------------------------------------------------------------------

interface Product {
  readonly sku: string
  readonly name: string
  readonly price: number
  readonly stock: number
}

interface Line {
  readonly sku: string
  readonly quantity: number
}

interface Order {
  readonly id: number
  readonly customer: string
  readonly lines: ReadonlyArray<Line>
  readonly total: number
  readonly paymentId: string
  readonly placedAt: number
  readonly status: "paid" | "refunded"
}

class ProductNotFound extends Data.TaggedError("ProductNotFound")<{ readonly sku: string }> {}

class OutOfStock extends Data.TaggedError("OutOfStock")<{ readonly sku: string; readonly available: number }> {}

class PaymentDeclined extends Data.TaggedError("PaymentDeclined")<{ readonly customer: string }> {}

class OrderNotFound extends Data.TaggedError("OrderNotFound")<{ readonly id: number }> {}

class RefundWindowClosed extends Data.TaggedError("RefundWindowClosed")<{ readonly id: number }> {}

// The database of the app, as its SQL client would be
class Database extends Context.Service<Database, {
  readonly seed: (products: ReadonlyArray<Product>) => Effect.Effect<void>
  readonly restock: (products: ReadonlyArray<Product>) => Effect.Effect<void>
  readonly products: Effect.Effect<ReadonlyArray<Product>>
  readonly product: (sku: string) => Effect.Effect<Option.Option<Product>>
  readonly reserve: (sku: string, quantity: number) => Effect.Effect<boolean>
  readonly release: (sku: string, quantity: number) => Effect.Effect<void>
  readonly insertOrder: (order: Omit<Order, "id">) => Effect.Effect<Order>
  readonly order: (id: number) => Effect.Effect<Option.Option<Order>>
  readonly markRefunded: (id: number) => Effect.Effect<void>
}>()("app/Database") {
  // In memory here; the app would connect to a real database, which a suite
  // would share in the same way
  static readonly layer = Layer.sync(Database, () => {
    const products = new Map<string, Product>()
    const orders = new Map<number, Order>()
    return Database.of({
      seed: (seeded) => Effect.sync(() => seeded.forEach((product) => products.set(product.sku, product))),
      restock: (stocked) =>
        Effect.sync(() =>
          stocked.forEach(({ sku, stock }) => {
            const product = products.get(sku)
            if (product !== undefined) products.set(sku, { ...product, stock })
          })
        ),
      products: Effect.sync(() => [...products.values()]),
      product: (sku) => Effect.sync(() => Option.fromUndefinedOr(products.get(sku))),
      reserve: (sku, quantity) =>
        Effect.sync(() => {
          const product = products.get(sku)
          if (product === undefined || product.stock < quantity) return false
          products.set(sku, { ...product, stock: product.stock - quantity })
          return true
        }),
      release: (sku, quantity) =>
        Effect.sync(() => {
          const product = products.get(sku)
          if (product !== undefined) products.set(sku, { ...product, stock: product.stock + quantity })
        }),
      insertOrder: (order) =>
        Effect.sync(() => {
          const inserted = { ...order, id: orders.size + 1 }
          orders.set(inserted.id, inserted)
          return inserted
        }),
      order: (id) => Effect.sync(() => Option.fromUndefinedOr(orders.get(id))),
      markRefunded: (id) =>
        Effect.sync(() => {
          const order = orders.get(id)
          if (order !== undefined) orders.set(id, { ...order, status: "refunded" })
        })
    })
  })
}

class Payments extends Context.Service<Payments, {
  readonly charge: (customer: string, amount: number) => Effect.Effect<string, PaymentDeclined>
  readonly refund: (paymentId: string) => Effect.Effect<void>
}>()("app/Payments") {}

class Mailer extends Context.Service<Mailer, {
  readonly send: (to: string, subject: string) => Effect.Effect<void>
}>()("app/Mailer") {}

const REFUND_WINDOW = 30 * 24 * 60 * 60 * 1000

class Orders extends Context.Service<Orders, {
  readonly checkout: (
    customer: string,
    lines: ReadonlyArray<Line>
  ) => Effect.Effect<Order, ProductNotFound | OutOfStock | PaymentDeclined>
  readonly refund: (id: number) => Effect.Effect<void, OrderNotFound | RefundWindowClosed>
}>()("app/Orders") {
  static readonly layer = Layer.effect(
    Orders,
    Effect.gen(function*() {
      const db = yield* Database
      const payments = yield* Payments
      const mailer = yield* Mailer
      const currency = yield* Config.String("SHOP_CURRENCY").pipe(Config.withDefault("USD"))

      const releaseAll = (lines: ReadonlyArray<Line>) =>
        Effect.forEach(lines, ({ quantity, sku }) => db.release(sku, quantity), { discard: true })

      const checkout = Effect.fn("Orders.checkout")(function*(customer: string, lines: ReadonlyArray<Line>) {
        let total = 0
        for (const { quantity, sku } of lines) {
          const product = yield* db.product(sku)
          if (Option.isNone(product)) return yield* new ProductNotFound({ sku })
          total += product.value.price * quantity
        }
        const reserved: Array<Line> = []
        for (const line of lines) {
          if (!(yield* db.reserve(line.sku, line.quantity))) {
            yield* releaseAll(reserved)
            const available = Option.match(yield* db.product(line.sku), {
              onNone: () => 0,
              onSome: (product) => product.stock
            })
            return yield* new OutOfStock({ sku: line.sku, available })
          }
          reserved.push(line)
        }
        const paymentId = yield* payments.charge(customer, total).pipe(Effect.tapError(() => releaseAll(reserved)))
        const order = yield* db.insertOrder({
          customer,
          lines,
          total,
          paymentId,
          placedAt: yield* Clock.currentTimeMillis,
          status: "paid"
        })
        yield* mailer.send(customer, `Order #${order.id} confirmed: ${total} ${currency}`)
        yield* Effect.logInfo(`order ${order.id} placed`)
        return order
      })

      const refund = Effect.fn("Orders.refund")(function*(id: number) {
        const found = yield* db.order(id)
        if (Option.isNone(found)) return yield* new OrderNotFound({ id })
        const order = found.value
        if ((yield* Clock.currentTimeMillis) - order.placedAt > REFUND_WINDOW) {
          return yield* new RefundWindowClosed({ id })
        }
        yield* payments.refund(order.paymentId)
        yield* releaseAll(order.lines)
        yield* db.markRefunded(id)
        yield* mailer.send(order.customer, `Order #${id} refunded: ${order.total} ${currency}`)
      })

      return Orders.of({ checkout, refund })
    })
  )
}

// -----------------------------------------------------------------------------
// Fakes the tests run the app with
// -----------------------------------------------------------------------------

// What the fake gateway charged and refunded
class Ledger extends Context.Service<Ledger, {
  readonly charges: Effect.Effect<ReadonlyArray<{ readonly customer: string; readonly amount: number }>>
  readonly refunds: Effect.Effect<ReadonlyArray<string>>
}>()("test/Ledger") {}

// A gateway that declines every card of a customer named `declined@…`
const fakePayments = Layer.effectContext(Effect.sync(() => {
  const charges: Array<{ readonly customer: string; readonly amount: number }> = []
  const refunds: Array<string> = []
  return Context.make(
    Payments,
    Payments.of({
      charge: (customer, amount) =>
        customer.startsWith("declined@")
          ? Effect.fail(new PaymentDeclined({ customer }))
          : Effect.sync(() => {
            charges.push({ customer, amount })
            return `pay_${charges.length}`
          }),
      refund: (paymentId) => Effect.sync(() => void refunds.push(paymentId))
    })
  ).pipe(Context.add(Ledger, { charges: Effect.sync(() => [...charges]), refunds: Effect.sync(() => [...refunds]) }))
}))

// What the fake mailer sent
class Outbox extends Context.Service<Outbox, {
  readonly sent: Effect.Effect<ReadonlyArray<{ readonly to: string; readonly subject: string }>>
}>()("test/Outbox") {}

const memoryMailer = Layer.effectContext(Effect.sync(() => {
  const sent: Array<{ readonly to: string; readonly subject: string }> = []
  return Context.make(Mailer, Mailer.of({ send: (to, subject) => Effect.sync(() => void sent.push({ to, subject })) }))
    .pipe(Context.add(Outbox, { sent: Effect.sync(() => [...sent]) }))
}))

// -----------------------------------------------------------------------------
// The tests
// -----------------------------------------------------------------------------

const catalog: ReadonlyArray<Product> = [
  { sku: "mug", name: "Mug", price: 12, stock: 10 },
  { sku: "tee", name: "T-shirt", price: 25, stock: 3 },
  { sku: "cap", name: "Cap", price: 18, stock: 0 }
]

const stockOf = (sku: string) =>
  Effect.map(Database.use((db) => db.product(sku)), Option.match({ onNone: () => 0, onSome: (p) => p.stock }))

const sentSubjects = Effect.map(Outbox.use((outbox) => outbox.sent), (sent) => sent.map(({ subject }) => subject))

const DAY = 24 * 60 * 60 * 1000

// The app, with fakes of its own, on the database the root shares: it is the
// root's layer, so every run of every test gets a fresh one
const app = Layer.provideMerge(Orders.layer, Layer.mergeAll(fakePayments, memoryMailer))

export default Test.root({
  label: "Shop",
  // one database for the whole file, as a test container would be: built
  // once, on the live clock, and shared by every test and hook beneath
  shared: Database.layer,
  // a fresh app for every run of every test, on that run's test clock
  layer: app,
  tags: ["shop"],
  timeout: "5 seconds"
})(function*() {
  // the catalog, once: it sees the database
  yield* Test.beforeAll(Database.use((db) => db.seed(catalog)))

  // the tests share the database, so each starts from the catalog's stock
  yield* Test.beforeEach(Database.use((db) => db.restock(catalog)))

  // no test may log a warning or worse
  yield* Test.afterEach(function*() {
    const entries = yield* TestLogger.entries
    const warning = entries.find((entry) => LogLevel.isGreaterThanOrEqualTo(entry.level as LogLevel.LogLevel, "Warn"))
    if (warning !== undefined) return yield* Effect.fail(`logged: ${warning.message}`)
  })

  // nor charge a customer without telling them: it sees the fakes of the run
  yield* Test.afterEach(function*() {
    const charges = yield* Ledger.use((ledger) => ledger.charges)
    const confirmed = (yield* sentSubjects).filter((subject) => subject.includes("confirmed"))
    if (charges.length !== confirmed.length) {
      return yield* Effect.fail(`${charges.length} charges, ${confirmed.length} confirmations`)
    }
  })

  yield* Test.suite("checkout")(function*() {
    yield* Test.test("charges the customer, takes the stock and sends a confirmation")(
      function*() {
        const orders = yield* Orders
        const order = yield* orders.checkout("ada@example.com", [{ sku: "mug", quantity: 2 }, {
          sku: "tee",
          quantity: 1
        }])
        assert.strictEqual(order.total, 49)
        assert.deepStrictEqual(yield* Ledger.use((ledger) => ledger.charges), [{
          customer: "ada@example.com",
          amount: 49
        }])
        assert.deepStrictEqual([yield* stockOf("mug"), yield* stockOf("tee")], [8, 2])
        assert.deepStrictEqual(yield* sentSubjects, [`Order #${order.id} confirmed: 49 USD`])
      }
    )

    yield* Test.test("an unknown product fails it before anything is charged")(function*() {
      const error = yield* Effect.flip((yield* Orders).checkout("ada@example.com", [{ sku: "hat", quantity: 1 }]))
      assert.deepStrictEqual(error, new ProductNotFound({ sku: "hat" }))
      assert.deepStrictEqual(yield* Ledger.use((ledger) => ledger.charges), [])
    })

    // cases of a table, a test each
    const short = [
      { label: "a sold-out product", lines: [{ sku: "cap", quantity: 1 }], sku: "cap", available: 0 },
      {
        label: "more than is left, after another line took its stock",
        lines: [{ sku: "mug", quantity: 1 }, { sku: "tee", quantity: 4 }],
        sku: "tee",
        available: 3
      }
    ]

    for (const example of short) {
      yield* Test.test(`fails with OutOfStock for ${example.label}, and puts back what it took`)(
        function*() {
          const error = yield* Effect.flip((yield* Orders).checkout("ada@example.com", example.lines))
          assert.deepStrictEqual(error, new OutOfStock({ sku: example.sku, available: example.available }))
          assert.strictEqual(yield* stockOf("mug"), 10)
          assert.deepStrictEqual(yield* sentSubjects, [])
        }
      )
    }

    yield* Test.test("a declined payment puts the stock back and sends nothing")(function*() {
      const error = yield* Effect.flip(
        (yield* Orders).checkout("declined@example.com", [{ sku: "tee", quantity: 3 }])
      )
      assert.deepStrictEqual(error, new PaymentDeclined({ customer: "declined@example.com" }))
      assert.strictEqual(yield* stockOf("tee"), 3)
      assert.deepStrictEqual(yield* sentSubjects, [])
    })

    yield* Test.prop({ label: "never sells more than is in stock", tags: ["property"], runs: 50 })({
      quantity: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }))
    }, function*({ quantity }) {
      const before = yield* stockOf("tee")
      const exit = yield* Effect.exit((yield* Orders).checkout("ada@example.com", [{ sku: "tee", quantity }]))
      const after = yield* stockOf("tee")
      return after >= 0 && (Exit.isSuccess(exit) ? after === before - quantity : after === before)
    })

    // a known bug, kept as a test that is expected to fail until it is fixed
    yield* Test.test({ label: "refuses an empty cart", failing: true })(function*() {
      const exit = yield* Effect.exit((yield* Orders).checkout("ada@example.com", []))
      assert.isTrue(Exit.isFailure(exit))
    })
  })

  yield* Test.suite("refunds")(function*() {
    // buys two T-shirts, lets `days` pass, and asks for a refund
    const refundAfter = Effect.fnUntraced(function*(days: number) {
      const orders = yield* Orders
      const order = yield* orders.checkout("grace@example.com", [{ sku: "tee", quantity: 2 }])
      yield* TestClock.adjust(days * DAY)
      return yield* Effect.exit(orders.refund(order.id))
    })

    yield* Test.test("within 30 days refunds the payment, puts the stock back and tells the customer")(function*() {
      assert.isTrue(Exit.isSuccess(yield* refundAfter(30)))
      assert.deepStrictEqual(yield* Ledger.use((ledger) => ledger.refunds), ["pay_1"])
      assert.strictEqual(yield* stockOf("tee"), 3)
      assert.match((yield* sentSubjects)[1], /refunded: 50 USD/)
    })

    yield* Test.test("after 30 days is refused, and keeps the order as it was")(function*() {
      const exit = yield* refundAfter(31)
      assert.isTrue(Exit.isFailure(exit))
      assert.deepStrictEqual(yield* Ledger.use((ledger) => ledger.refunds), [])
      assert.strictEqual(yield* stockOf("tee"), 1)
    })
  })

  // the app reads its currency from the environment: the option sets it for
  // every test beneath, and a test could override it, one variable at a time
  yield* Test.suite({ label: "in euros", env: { SHOP_CURRENCY: "EUR" } })(function*() {
    yield* Test.test("confirms in the currency of the environment")(function*() {
      const order = yield* (yield* Orders).checkout("linus@example.com", [{ sku: "mug", quantity: 1 }])
      assert.deepStrictEqual(yield* sentSubjects, [`Order #${order.id} confirmed: 12 EUR`])
    })
  })

  // a test for every product the database has in stock, known only once the
  // run reaches it: it sees the database the `beforeAll` seeded
  yield* Test.dynamic("sells every product in stock")(function*() {
    const products = yield* Database.use((db) => db.products)
    return products.filter((product) => product.stock > 0).map((product) =>
      Test.test({ label: product.name })(function*() {
        const before = yield* stockOf(product.sku)
        yield* (yield* Orders).checkout("ada@example.com", [{ sku: product.sku, quantity: 1 }])
        assert.strictEqual(yield* stockOf(product.sku), before - 1)
      })
    )
  })
})
