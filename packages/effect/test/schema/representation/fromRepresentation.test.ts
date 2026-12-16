import { describe, it } from "@effect/vitest"
import { Brand, Schema, SchemaRepresentation } from "effect"
import { Assert } from "effect/testing"

const filterId = "acme/schema/minLength"

const minLengthReviver: SchemaRepresentation.FilterReviver<{ readonly minimum: number }> = {
  id: filterId,
  payloadSchema: Schema.Struct({ minimum: Schema.Number }),
  revive: ({ annotations, payload }) => minLengthCheck(payload.minimum, annotations)
}

function minLengthCheck(minimum: number, annotations?: Schema.Annotations.Filter) {
  return Schema.makeFilter<string>((value) => value.length >= minimum, {
    representation: { id: filterId, payload: { minimum } },
    ...annotations
  })
}

function revive(
  schema: Schema.Top,
  revivers: ReadonlyArray<SchemaRepresentation.AnyReviver> = []
): Schema.Top {
  return SchemaRepresentation.fromRepresentation(
    SchemaRepresentation.fromJson(SchemaRepresentation.toJson(SchemaRepresentation.toRepresentation(schema.ast))),
    { revivers }
  )
}

function assertRepresentationRoundtrip(
  schema: Schema.Top,
  revivers: ReadonlyArray<SchemaRepresentation.AnyReviver> = []
): Schema.Top {
  const expected = SchemaRepresentation.toJson(SchemaRepresentation.toRepresentation(schema.ast))
  const revived = SchemaRepresentation.fromRepresentation(SchemaRepresentation.fromJson(expected), { revivers })
  Assert.equals(SchemaRepresentation.toJson(SchemaRepresentation.toRepresentation(revived.ast)), expected)
  return revived
}

function errorFrom(run: () => unknown): Error {
  return Assert.throws(run, Error)
}

function filterJson(): Schema.Json {
  return SchemaRepresentation.toJson(
    SchemaRepresentation.toRepresentation(Schema.String.check(minLengthCheck(2)).ast)
  )
}

describe("SchemaRepresentation.fromRepresentation", () => {
  it("revives Null", () => {
    assertRepresentationRoundtrip(Schema.Null)
  })

  it("revives Undefined", () => {
    assertRepresentationRoundtrip(Schema.Undefined)
  })

  it("revives Void", () => {
    assertRepresentationRoundtrip(Schema.Void)
  })

  it("revives Never", () => {
    assertRepresentationRoundtrip(Schema.Never)
  })

  it("revives Unknown", () => {
    assertRepresentationRoundtrip(Schema.Unknown)
  })

  it("revives Any", () => {
    assertRepresentationRoundtrip(Schema.Any)
  })

  it("revives String", () => {
    assertRepresentationRoundtrip(Schema.String)
  })

  it("revives a string with content without parsing its value", () => {
    const schema = revive(Schema.fromJsonString(Schema.Boolean)) as Schema.Codec<unknown>

    Assert.strictEquals(Schema.decodeUnknownSync(schema)("not JSON"), "not JSON")
    Assert.isFalse(Schema.is(schema)(true))
  })

  it("revives Number", () => {
    assertRepresentationRoundtrip(Schema.Number)
  })

  it("revives Boolean", () => {
    assertRepresentationRoundtrip(Schema.Boolean)
  })

  it("revives BigInt", () => {
    assertRepresentationRoundtrip(Schema.BigInt)
  })

  it("revives Symbol", () => {
    assertRepresentationRoundtrip(Schema.Symbol)
  })

  it("revives ObjectKeyword", () => {
    assertRepresentationRoundtrip(Schema.ObjectKeyword)
  })

  it("revives Literal without changing its type", () => {
    for (
      const [literal, differentType] of [
        ["1", 1n],
        ["true", true],
        [1, "1"],
        [1n, "1"],
        [true, "true"]
      ] as const
    ) {
      const schema = assertRepresentationRoundtrip(Schema.Literal(literal))
      Assert.isTrue(Schema.is(schema)(literal))
      Assert.isFalse(Schema.is(schema)(differentType))
    }
  })

  it("revives UniqueSymbol", () => {
    const symbol = Symbol.for("acme/schema/symbol")
    const schema = assertRepresentationRoundtrip(Schema.UniqueSymbol(symbol))
    Assert.isTrue(Schema.is(schema)(symbol))
    Assert.isFalse(Schema.is(schema)(Symbol.for("acme/schema/other")))
  })

  it("revives Enum", () => {
    const schema = assertRepresentationRoundtrip(Schema.Enum({ A: "a", One: 1 }))
    Assert.isTrue(Schema.is(schema)("a"))
    Assert.isTrue(Schema.is(schema)(1))
    Assert.isFalse(Schema.is(schema)("other"))
  })

  it("rejects non-finite numeric Enum values", () => {
    Assert.strictEquals(
      Assert.throws(() =>
        SchemaRepresentation.fromRepresentation({
          representation: {
            _tag: "Enum",
            enums: [["NumberNaN", Number.NaN]],
            checks: []
          },
          references: {}
        }, { revivers: [] }), Error).message,
      "A numeric enum value must be finite, got NaN"
    )
  })

  it("revives TemplateLiteral", () => {
    const schema = assertRepresentationRoundtrip(Schema.TemplateLiteral(["prefix-", Schema.String]))
    Assert.isTrue(Schema.is(schema)("prefix-value"))
    Assert.isFalse(Schema.is(schema)("value"))
  })

  it("revives a reference in TemplateLiteral as a concrete part", () => {
    const schema = assertRepresentationRoundtrip(
      Schema.TemplateLiteral(["prefix-", Schema.String.annotate({ identifier: "Part" })])
    )
    Assert.strictEquals(schema.ast._tag, "TemplateLiteral")
    if (schema.ast._tag === "TemplateLiteral") {
      Assert.strictEquals(schema.ast.parts[1]._tag, "String")
    }
    Assert.isTrue(Schema.is(schema)("prefix-value"))
  })

  it("revives nested references in a TemplateLiteral union", () => {
    const schema = assertRepresentationRoundtrip(
      Schema.TemplateLiteral([
        "prefix-",
        Schema.Union([
          Schema.Literal("a").annotate({ identifier: "A" }),
          Schema.Literal("b").annotate({ identifier: "B" })
        ]).annotate({ identifier: "Part" })
      ])
    )
    Assert.isTrue(Schema.is(schema)("prefix-a"))
    Assert.isTrue(Schema.is(schema)("prefix-b"))
    Assert.isFalse(Schema.is(schema)("prefix-c"))
  })

  it("revives Tuple", () => {
    assertRepresentationRoundtrip(Schema.Tuple([Schema.String, Schema.optionalKey(Schema.Number)]))
  })

  it("revives Array", () => {
    assertRepresentationRoundtrip(Schema.Array(Schema.String))
  })

  it("revives TupleWithRest", () => {
    assertRepresentationRoundtrip(
      Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Number, Schema.Boolean])
    )
  })

  it("revives Struct", () => {
    assertRepresentationRoundtrip(Schema.Struct({
      required: Schema.String,
      optional: Schema.optionalKey(Schema.Number),
      mutable: Schema.mutableKey(Schema.Boolean)
    }))
  })

  it("revives Record", () => {
    assertRepresentationRoundtrip(Schema.Record(Schema.String, Schema.Number))
  })

  it("revives a reference used as a Record key", () => {
    const schema = assertRepresentationRoundtrip(
      Schema.Record(Schema.String.annotate({ identifier: "Key" }), Schema.Number)
    )
    Assert.strictEquals(schema.ast._tag, "Objects")
    if (schema.ast._tag === "Objects") {
      Assert.strictEquals(schema.ast.indexSignatures[0].parameter._tag, "String")
    }
    Assert.equals(Schema.decodeUnknownSync(schema as Schema.Codec<unknown>)({ a: 1 }), { a: 1 })
  })

  it("revives StructWithRest", () => {
    assertRepresentationRoundtrip(
      Schema.StructWithRest(Schema.Struct({ value: Schema.Number }), [Schema.Record(Schema.Symbol, Schema.String)])
    )
  })

  it("revives Union", () => {
    const schema = assertRepresentationRoundtrip(Schema.Union([Schema.String, Schema.Number]))
    Assert.isTrue(Schema.is(schema)("value"))
    Assert.isTrue(Schema.is(schema)(1))
    Assert.isFalse(Schema.is(schema)(true))
  })

  it("revives Union options through live and JSON representation roundtrips", () => {
    const representation = {
      _tag: "Union",
      types: [{ _tag: "String", checks: [] }, { _tag: "Number", checks: [] }],
      options: { mode: "oneOf" },
      checks: []
    } as const satisfies SchemaRepresentation.Representation
    const document = { representation, references: {} }
    const revived = SchemaRepresentation.fromRepresentation(document, { revivers: [] })
    Assert.strictEquals(revived.ast._tag, "Union")
    if (revived.ast._tag === "Union") Assert.equals(revived.ast.options, representation.options)
    const fromJson = SchemaRepresentation.fromRepresentation(
      SchemaRepresentation.fromJson(SchemaRepresentation.toJson(document)),
      { revivers: [] }
    )
    Assert.strictEquals(fromJson.ast._tag, "Union")
    if (fromJson.ast._tag === "Union") Assert.equals(fromJson.ast.options, representation.options)
  })

  it("revives an empty Union as Never", () => {
    const schema = SchemaRepresentation.fromRepresentation({
      representation: { _tag: "Union", types: [], options: { mode: "anyOf" }, checks: [] },
      references: {}
    }, { revivers: [] })
    Assert.isFalse(Schema.is(schema)(undefined))
    Assert.isFalse(Schema.is(schema)(null))
  })

  it("revives Suspend", () => {
    interface Category {
      readonly name: string
      readonly children: ReadonlyArray<Category>
    }
    const Category: Schema.Codec<Category> = Schema.Struct({
      name: Schema.String,
      children: Schema.Array(Schema.suspend((): Schema.Codec<Category> => Category))
    }).annotate({ identifier: "Category" })
    const schema = revive(Category) as Schema.Codec<unknown>
    Assert.strictEquals(schema.ast._tag, "Objects")
    if (schema.ast._tag === "Objects") {
      const children = schema.ast.propertySignatures.find((property) => property.name === "children")
      Assert.defined(children)
      Assert.strictEquals(children.type._tag, "Arrays")
      if (children.type._tag === "Arrays") {
        Assert.strictEquals(children.type.rest[0]._tag, "Suspend")
      }
    }
    Assert.equals(
      Schema.decodeUnknownSync(schema)({
        name: "root",
        children: [{ name: "child", children: [] }]
      }),
      {
        name: "root",
        children: [{ name: "child", children: [] }]
      }
    )
    Assert.strictEquals(SchemaRepresentation.toRepresentation(schema.ast).representation._tag, "Reference")
  })

  it("restores node annotations", () => {
    const schema = revive(Schema.String.annotate({ title: "Name" }))
    Assert.strictEquals(schema.ast.annotations?.title, "Name")
  })

  it("restores node annotations before checks", () => {
    const schema = assertRepresentationRoundtrip(
      Schema.String
        .annotate({ title: "node" })
        .check(minLengthCheck(2, { description: "check" })),
      [minLengthReviver]
    )

    Assert.strictEquals(schema.ast.annotations?.title, "node")
    Assert.strictEquals(schema.ast.checks?.[0].annotations?.description, "check")
    Assert.strictEquals(schema.ast.checks?.[0].annotations?.title, undefined)
  })

  it("restores tuple element annotations", () => {
    const schema = revive(Schema.Tuple([Schema.String.annotateKey({ description: "element" })]))
    const representation = SchemaRepresentation.toRepresentation(schema.ast).representation
    Assert.strictEquals(representation._tag, "Arrays")
    if (representation._tag === "Arrays") {
      Assert.strictEquals(representation.elements[0].annotations?.description, "element")
    }
  })

  it("restores property annotations", () => {
    const schema = revive(Schema.Struct({ value: Schema.String.annotateKey({ description: "property" }) }))
    const representation = SchemaRepresentation.toRepresentation(schema.ast).representation
    Assert.strictEquals(representation._tag, "Objects")
    if (representation._tag === "Objects") {
      Assert.strictEquals(representation.propertySignatures[0].annotations?.description, "property")
    }
  })

  it("restores checks added by fromBrand", () => {
    type Int = number & Brand.Brand<"Int">
    const Int = Brand.check<Int>(Schema.isInt())
    type Positive = number & Brand.Brand<"Positive">
    const Positive = Brand.check<Positive>(Schema.isGreaterThan(0))
    const schema = Schema.Number.pipe(
      Schema.fromBrand("Int", Int),
      Schema.fromBrand("Positive", Positive)
    )

    const restored = assertRepresentationRoundtrip(schema, [
      SchemaRepresentation.isIntReviver,
      SchemaRepresentation.isGreaterThanReviver
    ])
    Assert.isTrue(Schema.is(restored)(1))
    Assert.isFalse(Schema.is(restored)(1.2))
    Assert.isFalse(Schema.is(restored)(-1))
  })

  it("restores a node representation annotation without schema dependencies", () => {
    assertRepresentationRoundtrip(Schema.String.annotate({
      representation: { id: "acme/schema/String", payload: null }
    }))
  })

  it("restores a node representation annotation with schema dependencies", () => {
    assertRepresentationRoundtrip(Schema.String.annotate({
      representation: {
        id: "acme/schema/String",
        payload: null,
        schemas: [Schema.Number.ast]
      }
    }))
  })

  it("revives a Filter", () => {
    const schema = assertRepresentationRoundtrip(
      Schema.String.check(minLengthCheck(2, { description: "at least two" }).abort()),
      [minLengthReviver]
    )
    Assert.strictEquals(Schema.decodeUnknownResult(schema as Schema.Codec<unknown>)("a")._tag, "Failure")
    Assert.strictEquals(schema.ast.checks?.[0]._tag, "Filter")
    Assert.isTrue(schema.ast.checks?.[0]._tag === "Filter" && schema.ast.checks[0].aborted)
    Assert.strictEquals(schema.ast.checks?.[0].annotations?.description, "at least two")
  })

  it("revives a FilterGroup without an identity from its children", () => {
    const group = Schema.makeFilterGroup([minLengthCheck(2), minLengthCheck(3)], { description: "both" })
    const schema = assertRepresentationRoundtrip(Schema.String.check(group), [minLengthReviver])
    Assert.strictEquals(Schema.decodeUnknownResult(schema as Schema.Codec<unknown>)("ab")._tag, "Failure")
    Assert.strictEquals(schema.ast.checks?.[0].annotations?.description, "both")
  })

  it("uses an identified FilterGroup reviver instead of its persisted children", () => {
    const groupId = "acme/schema/group"
    const document = SchemaRepresentation.fromJson({
      representation: {
        _tag: "String",
        checks: [{
          _tag: "FilterGroup",
          representation: { id: groupId, payload: null },
          checks: [{
            _tag: "Filter",
            representation: { id: filterId, payload: { minimum: 1 } },
            aborted: false
          }]
        }]
      },
      references: {}
    })
    const reviver: SchemaRepresentation.FilterGroupReviver<null> = {
      id: groupId,
      payloadSchema: Schema.Null,
      revive: () => Schema.makeFilterGroup([Schema.makeFilter<string>((value) => value !== "blocked")])
    }
    const schema = SchemaRepresentation.fromRepresentation(document, { revivers: [reviver] }) as Schema.Codec<unknown>
    Assert.strictEquals(Schema.decodeUnknownSync(schema)("allowed"), "allowed")
    Assert.strictEquals(Schema.decodeUnknownResult(schema)("blocked")._tag, "Failure")
  })

  it("revives a Declaration", () => {
    const id = "acme/schema/Box"
    const Box = Schema.declare<{ readonly value: string }>(
      (input): input is { readonly value: string } =>
        typeof input === "object" && input !== null && typeof (input as any).value === "string",
      { representation: { id, payload: { label: "Box" } } }
    )
    const reviver: SchemaRepresentation.DeclarationReviver<{ readonly label: string }> = {
      id,
      payloadSchema: Schema.Struct({ label: Schema.String }),
      revive: ({ annotations, payload }) =>
        Schema.declare<{ readonly value: string }>(
          (input): input is { readonly value: string } =>
            typeof input === "object" && input !== null && typeof (input as any).value === "string",
          { ...annotations, representation: { id, payload } }
        )
    }
    const schema = assertRepresentationRoundtrip(Box, [reviver]) as Schema.Codec<unknown>
    Assert.equals(Schema.decodeUnknownSync(schema)({ value: "ok" }), { value: "ok" })
  })

  it("reports a missing reviver", () => {
    Assert.strictEquals(
      errorFrom(() =>
        SchemaRepresentation.fromRepresentation(SchemaRepresentation.fromJson(filterJson()), { revivers: [] })
      )
        .message,
      `Missing reviver for ${filterId}\n  at ["representation"]["checks"][0]["representation"]`
    )
  })

  it("rejects duplicate reviver IDs", () => {
    Assert.strictEquals(
      errorFrom(() =>
        SchemaRepresentation.fromRepresentation({
          representation: { _tag: "String", checks: [] },
          references: {}
        }, { revivers: [minLengthReviver, minLengthReviver] })
      ).message,
      `Duplicate reviver for ${filterId}\n  at ["revivers"][1]["id"]`
    )
  })

  it("rejects an invalid reviver payload", () => {
    const json = filterJson() as any
    json.representation.checks[0].representation.payload = { minimum: "two" }
    Assert.strictEquals(
      errorFrom(() =>
        SchemaRepresentation.fromRepresentation(SchemaRepresentation.fromJson(json), {
          revivers: [minLengthReviver]
        })
      ).message,
      `Invalid representation payload for ${filterId}\n  at ["representation"]["checks"][0]["representation"]["payload"]`
    )
  })

  it("preserves a reviver exception by identity", () => {
    const cause = new Error("boom")
    const reviver = {
      ...minLengthReviver,
      revive: () => {
        throw cause
      }
    }
    Assert.strictEquals(
      errorFrom(() =>
        SchemaRepresentation.fromRepresentation(SchemaRepresentation.fromJson(filterJson()), {
          revivers: [reviver]
        })
      ),
      cause
    )
  })

  it("requires a representation identity on a Filter", () => {
    Assert.strictEquals(
      errorFrom(() =>
        SchemaRepresentation.fromRepresentation(
          {
            representation: { _tag: "String", checks: [{ _tag: "Filter", aborted: false }] },
            references: {}
          },
          { revivers: [] }
        )
      ).message,
      `Missing representation annotation\n  at ["representation"]["checks"][0]["representation"]`
    )
  })

  it("requires a representation identity on a Declaration", () => {
    Assert.strictEquals(
      errorFrom(() =>
        SchemaRepresentation.fromRepresentation(
          {
            representation: { _tag: "Declaration", typeParameters: [], checks: [] },
            references: {}
          },
          { revivers: [] }
        )
      ).message,
      `Missing representation annotation\n  at ["representation"]["representation"]`
    )
  })

  it("reports an invalid reference", () => {
    Assert.strictEquals(
      errorFrom(() =>
        SchemaRepresentation.fromRepresentation({
          representation: { _tag: "Reference", $ref: "Missing" },
          references: {}
        }, { revivers: [] })
      ).message,
      `Invalid reference Missing\n  at ["representation"]["$ref"]`
    )
  })
})
