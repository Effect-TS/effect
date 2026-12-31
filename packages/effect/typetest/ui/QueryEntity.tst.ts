import { Schema } from "effect"
import { type Query, QueryEntity } from "effect/ui"
import { expect, it } from "tstyche"

it("retains composite identity and restricts updaters to selected non-key fields", () => {
  const schema = Schema.Struct({
    tenant: Schema.String,
    id: Schema.Number,
    name: Schema.String,
    copies: Schema.Number
  })
  const Album = QueryEntity.make("Album", { schema, key: ["tenant", "id"] })
  const Card = QueryEntity.pick(Album, "copies")
  expect<typeof Card.Type>().type.toBe<{ readonly tenant: string; readonly id: number; readonly copies: number }>()
  expect(QueryEntity.patch(Card, ["shop", 1], { copies: (n) => n - 1 })).type.toBe<Query.Patch>()
  expect(QueryEntity.record).type.not.toBeCallableWith(Card, [1, "shop"])
  expect(QueryEntity.patch).type.not.toBeCallableWith(Card, ["shop", 1], { id: () => 2 })
  expect(QueryEntity.patch).type.not.toBeCallableWith(Card, ["shop", 1], { copies: () => "two" })
  expect(QueryEntity.set).type.not.toBeCallableWith(Album, { tenant: "shop", id: 1, copies: 1 })
  expect(QueryEntity.make).type.not.toBeCallableWith("Album", { schema, key: "missing" })
})

it("requires every identity field to be present", () => {
  const schema = Schema.Struct({ tenant: Schema.String, id: Schema.optionalKey(Schema.String) })
  expect(QueryEntity.make).type.not.toBeCallableWith("Album", { schema, key: "id" })
  expect(QueryEntity.make).type.not.toBeCallableWith("Album", { schema, key: ["tenant", "id"] as const })
})
