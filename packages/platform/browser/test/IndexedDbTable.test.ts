import { IndexedDb, IndexedDbTable } from "@effect/platform-browser"
import { describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { Assert } from "effect/testing"

describe("IndexedDbTable", () => {
  it("make", () => {
    class Table extends IndexedDbTable.make({
      name: "todo",
      schema: Schema.Struct({
        id: Schema.Number,
        title: Schema.String,
        completed: Schema.Boolean
      }),
      keyPath: "id"
    }) {}

    Assert.strictEquals(Table.tableName, "todo")
    Assert.strictEquals(Table.autoIncrement, false)
    Assert.equals(Table.tableSchema.fields.id, Schema.Number)
    Assert.equals(Table.tableSchema.fields.title, Schema.String)
    Assert.equals(Table.tableSchema.fields.completed, Schema.Boolean)
    Assert.strictEquals(Table.keyPath, "id")
  })

  it("autoIncrement", () => {
    class Table1 extends IndexedDbTable.make({
      name: "todo",
      schema: Schema.Struct({
        id: IndexedDb.AutoIncrement,
        title: Schema.String
      }),
      keyPath: "id",
      autoIncrement: true
    }) {}

    class Table2 extends IndexedDbTable.make({
      name: "todo",
      schema: Schema.Struct({
        id: IndexedDb.AutoIncrement,
        title: Schema.String
      }),
      keyPath: "id",
      autoIncrement: false
    }) {}

    Assert.strictEquals(Table1.tableName, "todo")
    Assert.strictEquals(Table1.autoIncrement, true)
    Assert.equals(
      Table1.tableSchema.fields.id,
      IndexedDb.AutoIncrement
    )
    Assert.equals(Table1.tableSchema.fields.title, Schema.String)
    Assert.strictEquals(Table1.keyPath, "id")

    Assert.strictEquals(Table2.tableName, "todo")
    Assert.strictEquals(Table2.autoIncrement, false)
    Assert.equals(
      Table2.tableSchema.fields.id,
      IndexedDb.AutoIncrement
    )
    Assert.equals(Table2.tableSchema.fields.title, Schema.String)
    Assert.strictEquals(Table2.keyPath, "id")
  })

  it("multiple keyPath", () => {
    const Table = IndexedDbTable.make({
      name: "todo",
      schema: Schema.Struct({
        id: Schema.Number,
        title: Schema.String,
        completed: Schema.Boolean
      }),
      keyPath: ["id", "title"]
    })

    Assert.strictEquals(Table.tableName, "todo")
    Assert.strictEquals(Table.autoIncrement, false)
    Assert.equals(Table.tableSchema.fields.id, Schema.Number)
    Assert.equals(Table.tableSchema.fields.title, Schema.String)
    Assert.equals(Table.tableSchema.fields.completed, Schema.Boolean)
    Assert.equals(Table.keyPath, ["id", "title"])
  })

  it("no keyPath", () => {
    const Table = IndexedDbTable.make({
      name: "todo",
      schema: Schema.Struct({
        id: Schema.Number,
        title: Schema.String,
        completed: Schema.Boolean
      })
    })

    Assert.strictEquals(Table.tableName, "todo")
    Assert.strictEquals(Table.autoIncrement, false)
    Assert.equals(Table.tableSchema.fields.id, Schema.Number)
    Assert.equals(Table.tableSchema.fields.title, Schema.String)
    Assert.equals(Table.tableSchema.fields.completed, Schema.Boolean)
    Assert.equals(Table.keyPath, undefined)
  })
})
