import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Schema, Stream } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { OpenRpc, Rpc, RpcGroup, RpcMiddleware, RpcTest } from "effect/rpc"

class OrderNotFound extends Schema.TaggedError<OrderNotFound>()("OrderNotFound", { id: Schema.String }) {}

class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}

class Auth extends RpcMiddleware.Service<Auth>()("Auth", { error: Unauthorized }) {}

const Orders = RpcGroup.make(
  Rpc.make("GetOrder", { payload: { id: Schema.String }, success: Schema.String, error: OrderNotFound })
    .annotate(OpenRpc.Description, "Look up an order")
    .annotate(Tool.Readonly, true),
  Rpc.make("ListOrders", { success: Schema.Array(Schema.String) }).middleware(Auth)
)

const OrderTools = Toolkit.fromRpcGroup(Orders)

describe("Toolkit", () => {
  describe("fromRpcGroup", () => {
    it("keeps descriptions and annotations", () => {
      const { GetOrder, ListOrders } = Toolkit.fromRpcGroup(Orders.annotate(OpenRpc.Description, "Orders")).tools

      assert.strictEqual(Tool.getDescription(GetOrder), "Look up an order")
      assert.strictEqual(Tool.getDescription(ListOrders), "Orders")
      assert.isTrue(Context.get(GetOrder.annotations, Tool.Readonly))
      assert.isFalse(Context.get(ListOrders.annotations, Tool.Readonly))
    })

    it("uses empty parameters for rpcs without a payload", () => {
      const { Undefined } = Toolkit.fromRpcGroup(
        RpcGroup.make(Rpc.make("Undefined", { payload: Schema.Undefined }))
      ).tools

      assert.strictEqual(OrderTools.tools.ListOrders.parametersSchema, Tool.EmptyParams)
      assert.strictEqual(Undefined.parametersSchema, Tool.EmptyParams)
    })

    it("rejects streaming rpcs", () => {
      const group: RpcGroup.RpcGroup<any> = RpcGroup.make(Rpc.make("Watch", { success: Schema.String, stream: true }))

      assert.throws(() => Toolkit.fromRpcGroup(group), "Streaming RPCs are not supported as tools: Watch")
    })

    it.effect("calls the rpcs through a client", () =>
      Effect.gen(function*() {
        const client = yield* RpcTest.makeClient(Orders)
        const { handle } = yield* OrderTools.pipe(Effect.provide(OrderTools.toLayer({
          GetOrder: (payload) => client.GetOrder(payload),
          ListOrders: () => client.ListOrders()
        })))

        const [order] = yield* Stream.runCollect(yield* handle("GetOrder", { id: "1" }))
        const notFound = yield* handle("GetOrder", { id: "2" }).pipe(Effect.flatMap(Stream.runDrain), Effect.flip)
        const unauthorized = yield* handle("ListOrders", {}).pipe(Effect.flatMap(Stream.runDrain), Effect.flip)

        assert.strictEqual(order.result, "Order 1")
        assert.deepStrictEqual(notFound, new OrderNotFound({ id: "2" }))
        assert.deepStrictEqual(unauthorized, new Unauthorized())
        const encoded = Schema.encodeUnknownSync(OrderTools.tools.ListOrders.failureSchema)(unauthorized)
        assert.deepStrictEqual(encoded, { _tag: "Unauthorized" })
      }).pipe(
        Effect.provide(Orders.toLayer({
          GetOrder: ({ id }) => id === "1" ? Effect.succeed("Order 1") : Effect.fail(new OrderNotFound({ id })),
          ListOrders: () => Effect.succeed([])
        })),
        Effect.provideService(Auth, () => Effect.fail(new Unauthorized()))
      ))
  })
})
