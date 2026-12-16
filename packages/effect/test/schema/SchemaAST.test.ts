import { Effect, Schema, SchemaAST, SchemaGetter, SchemaParser, SchemaTransformation } from "effect"
import { Assert } from "effect/testing"
import { runInNewContext } from "node:vm"
import { describe, it } from "vitest"

describe("SchemaAST", () => {
  describe("mapOrSame", () => {
    it("returns the original array when no element changes", () => {
      const input = [{ value: 1 }, { value: 2 }]
      Assert.strictEquals(SchemaAST.mapOrSame(input, (value) => value), input)
    })

    it("returns all mapped elements when an element changes", () => {
      const first = { value: 1 }
      const second = { value: 2 }
      const third = { value: 3 }
      const replacement = { value: 4 }
      const input = [first, second, third]
      let calls = 0
      const output = SchemaAST.mapOrSame(input, (value) => {
        calls++
        return value === second ? replacement : value
      })

      Assert.equals(output, [first, replacement, third])
      Assert.strictEquals(output === input, false)
      Assert.strictEquals(calls, input.length)
    })
  })

  describe("AST updates", () => {
    it("keeps the same own fields with and without node metadata", () => {
      const annotations = { title: "Amount" }
      const checks: SchemaAST.Checks = [Schema.isGreaterThan(0)]
      const encoding = Schema.NumberFromString.ast.encoding
      const context = new SchemaAST.Context(true, false)
      const metadata = [annotations, checks, encoding, context] as const
      for (
        const [plain, annotated] of [
          [new SchemaAST.String(), new SchemaAST.String(...metadata)],
          [new SchemaAST.Number(), new SchemaAST.Number(...metadata)],
          [new SchemaAST.BigInt(), new SchemaAST.BigInt(...metadata)],
          [new SchemaAST.Literal(1), new SchemaAST.Literal(1, ...metadata)],
          [new SchemaAST.Arrays(false, [], []), new SchemaAST.Arrays(false, [], [], ...metadata)],
          [new SchemaAST.Objects([], []), new SchemaAST.Objects([], [], ...metadata)],
          [new SchemaAST.Union([]), new SchemaAST.Union([], undefined, ...metadata)]
        ] as const
      ) {
        Assert.equals(Object.keys(plain), Object.keys(annotated))
        for (const key of ["annotations", "checks", "encoding", "context"] as const) {
          Assert.isTrue(Object.hasOwn(plain, key))
          Assert.strictEquals(plain[key], undefined)
        }
        Assert.strictEquals(annotated.annotations, annotations)
        Assert.strictEquals(annotated.checks, checks)
        Assert.strictEquals(annotated.encoding, encoding)
        Assert.strictEquals(annotated.context, context)
      }
    })

    it("initializes structural node metadata as own fields before a subclass can intercept writes", () => {
      class Objects extends SchemaAST.Objects {}
      Object.defineProperty(Objects.prototype, "annotations", {
        set() {
          throw new Error("inherited setter")
        }
      })
      const annotations = { title: "Record" }
      const node = new Objects([], [], annotations)
      Assert.strictEquals(node instanceof Objects, true)
      Assert.strictEquals(node instanceof SchemaAST.Objects, true)
      Assert.isTrue(SchemaAST.isAST(node))
      Assert.strictEquals(node.toString(), "<Objects>")
      Assert.equals(Object.getOwnPropertyDescriptor(node, "annotations"), {
        value: annotations,
        configurable: true,
        enumerable: true,
        writable: true
      })
    })

    it("preserves the prototype, children and enumerable symbols when updating a frozen node", () => {
      const marker = Symbol("marker")
      class Objects extends SchemaAST.Objects {
        readonly [marker] = { value: "custom" }
      }
      const ast = Object.freeze(new Objects([new SchemaAST.PropertySignature("a", SchemaAST.string)], []))
      const checks: SchemaAST.Checks = [Schema.isMinProperties(1)]
      const updated = SchemaAST.replaceChecks(ast, checks)

      Assert.strictEquals(updated === ast, false)
      Assert.strictEquals(updated instanceof Objects, true)
      Assert.strictEquals(updated[marker], ast[marker])
      Assert.strictEquals(updated.propertySignatures, ast.propertySignatures)
      Assert.strictEquals(updated.indexSignatures, ast.indexSignatures)
      Assert.strictEquals(updated.checks, checks)
      Assert.strictEquals(ast.checks, undefined)
      Assert.equals(Schema.decodeUnknownSync(Schema.make<Schema.Codec<unknown>>(updated))({ a: "value" }), {
        a: "value"
      })
    })

    it("keeps identity for unchanged checks, encoding and context", () => {
      const ast = Schema.NumberFromString.check(Schema.isGreaterThan(0)).ast

      Assert.strictEquals(SchemaAST.replaceChecks(ast, ast.checks), ast)
      Assert.strictEquals(SchemaAST.replaceEncoding(ast, ast.encoding), ast)
      Assert.strictEquals(SchemaAST.replaceContext(ast, ast.context), ast)
    })

    it("removes encoding without changing the source or its checks", () => {
      const ast = Schema.NumberFromString.check(Schema.isGreaterThan(0)).ast
      const encoding = ast.encoding
      const updated = SchemaAST.replaceEncoding(ast, undefined)

      Assert.strictEquals(updated.encoding, undefined)
      Assert.strictEquals(updated.checks, ast.checks)
      Assert.strictEquals(ast.encoding, encoding)
      Assert.strictEquals(encoding === undefined, false)
      Assert.strictEquals(Schema.decodeUnknownSync(Schema.make<Schema.Codec<unknown>>(updated))(1), 1)
      Assert.throws(() => Schema.decodeUnknownSync(Schema.make<Schema.Codec<unknown>>(updated))(-1))
    })

    it("restores context owners without losing changes made to a contextual node", () => {
      const ast = Schema.Struct({ a: Schema.String }).ast
      const context = new SchemaAST.Context(true, false)
      const contextual = SchemaAST.replaceContext(ast, context)
      const checks: SchemaAST.Checks = [Schema.isMinProperties(1)]
      const checked = SchemaAST.replaceChecks(contextual, checks)
      const restored = SchemaAST.replaceContext(checked, undefined)

      Assert.strictEquals(SchemaAST.getContextOwner(contextual), ast)
      Assert.strictEquals(SchemaAST.replaceContext(contextual, undefined), ast)
      Assert.strictEquals(SchemaAST.getContextOwner(checked), checked)
      Assert.strictEquals(restored.checks, checks)
      Assert.strictEquals(restored.context, undefined)
      Assert.strictEquals(checked.context, context)
      Assert.strictEquals(ast.context, undefined)
    })

    it("shares prepared template data when merging annotations", () => {
      const ast = Schema.TemplateLiteral(["item-", Schema.String]).ast
      const annotated = SchemaAST.annotate(ast, { title: "Item" })
      const updated = SchemaAST.annotate(annotated, { description: "An item identifier" })

      Assert.strictEquals(updated.parts, ast.parts)
      Assert.strictEquals(updated.encodedParts, ast.encodedParts)
      Assert.strictEquals(updated.literals, ast.literals)
      Assert.strictEquals(updated.suffixLengths, ast.suffixLengths)
      Assert.equals(updated.annotations, { title: "Item", description: "An item identifier" })
      Assert.strictEquals(annotated.annotations?.description, undefined)
      Assert.strictEquals(Schema.decodeUnknownSync(Schema.make<Schema.Codec<unknown>>(updated))("item-a"), "item-a")
    })

    it("combines key flags on both sides of a transformation without changing the source", () => {
      const source = Schema.NumberFromString.ast
      const value = Effect.succeed(0)
      const annotated = SchemaAST.annotateKey(source, { title: "Amount" })
      const field = SchemaAST.withConstructorDefault(annotated, value)
      const optional = SchemaAST.optionalKey(field)
      const both = SchemaAST.mutableKey(optional)

      Assert.strictEquals(SchemaAST.optionalKey(field), optional)
      Assert.strictEquals(SchemaAST.optionalKey(both), both)
      Assert.strictEquals(SchemaAST.mutableKey(both), both)
      Assert.strictEquals(both.context?.constructorDefault, value)
      Assert.strictEquals(both.context?.annotations, annotated.context?.annotations)
      for (const side of [both, SchemaAST.getLastEncoding(both)]) {
        Assert.isTrue(SchemaAST.isOptional(side))
        Assert.isTrue(SchemaAST.isMutable(side))
      }
      Assert.isFalse(SchemaAST.isMutable(optional))
      Assert.isFalse(SchemaAST.isOptional(field))
      Assert.strictEquals(source.context, undefined)
      Assert.strictEquals(SchemaAST.getLastEncoding(source).context, undefined)
    })

    it("makes the encoded key optional when the decoded key is already optional", () => {
      const source = SchemaAST.replaceContext(Schema.NumberFromString.ast, new SchemaAST.Context(true, false))
      const optional = SchemaAST.optionalKey(source)

      Assert.isTrue(SchemaAST.isOptional(SchemaAST.getLastEncoding(optional)))
      Assert.isFalse(SchemaAST.isOptional(SchemaAST.getLastEncoding(source)))
    })

    it("restores the outer context without restoring an earlier encoding", () => {
      const source = Schema.NumberFromString.ast
      const optional = SchemaAST.optionalKey(source)
      const restored = SchemaAST.replaceContext(optional, source.context)
      const schema = Schema.make<Schema.Codec<unknown>>(
        new SchemaAST.Objects([new SchemaAST.PropertySignature("value", restored)], [])
      )

      Assert.strictEquals(restored.encoding, optional.encoding)
      Assert.isFalse(SchemaAST.isOptional(SchemaAST.toType(restored)))
      Assert.isTrue(SchemaAST.isOptional(SchemaAST.toEncoded(restored)))
      Assert.equals(Schema.decodeUnknownSync(schema)({ value: "1" }), { value: 1 })
      Assert.strictEquals(Schema.decodeUnknownExit(schema)({})._tag, "Failure")
    })

    it("shares the memoized suspended thunk when copying metadata", () => {
      let calls = 0
      const ast = new SchemaAST.Suspend(() => {
        calls++
        return SchemaAST.string
      })
      const annotated = SchemaAST.annotate(ast, { title: "Suspended string" })

      Assert.strictEquals(calls, 0)
      Assert.strictEquals(annotated.thunk, ast.thunk)
      Assert.strictEquals(annotated.thunk(), SchemaAST.string)
      Assert.strictEquals(ast.thunk(), SchemaAST.string)
      Assert.strictEquals(calls, 1)
      Assert.strictEquals(
        Assert.throws(() => SchemaAST.replaceChecks(annotated, [Schema.isMinLength(1)]), Error).message,
        "Cannot add checks to Suspend"
      )
    })
  })

  it("stores constructor defaults directly in the context", () => {
    const defaultValue = Effect.succeed("default")
    const ast = SchemaAST.withConstructorDefault(SchemaAST.string, defaultValue)
    Assert.strictEquals(ast.context?.constructorDefault, defaultValue)
  })

  describe("Suspend", () => {
    it("memoizes the thunk", () => {
      let calls = 0
      const ast = new SchemaAST.Suspend(() => {
        calls++
        return SchemaAST.string
      })

      Assert.strictEquals(calls, 0)
      Assert.strictEquals(ast.thunk(), SchemaAST.string)
      Assert.strictEquals(ast.thunk(), SchemaAST.string)
      Assert.strictEquals(calls, 1)
    })
  })

  it("isJson", () => {
    Assert.isTrue(SchemaAST.isJson(null))
    Assert.isFalse(SchemaAST.isJson(undefined))
    Assert.isTrue(SchemaAST.isJson(true))
    Assert.isTrue(SchemaAST.isJson(false))
    Assert.isTrue(SchemaAST.isJson("string"))
    Assert.isTrue(SchemaAST.isJson(1))
    Assert.isTrue(SchemaAST.isJson(1.5))
    Assert.isFalse(SchemaAST.isJson(1n))
    Assert.isFalse(SchemaAST.isJson(NaN))
    Assert.isFalse(SchemaAST.isJson(Infinity))
    Assert.isFalse(SchemaAST.isJson(-Infinity))
    Assert.isFalse(SchemaAST.isJson(Symbol.for("symbol")))
    Assert.isTrue(SchemaAST.isJson([]))
    Assert.isTrue(SchemaAST.isJson([1]))
    Assert.isFalse(SchemaAST.isJson(new Array(1)))
    Assert.isFalse(SchemaAST.isJson([1, undefined]))
    Assert.isFalse(SchemaAST.isJson([1, 1n]))
    let getterCalls = 0
    const arrayWithGetter = [0]
    Object.defineProperty(arrayWithGetter, "0", {
      enumerable: true,
      get() {
        getterCalls++
        return 1
      }
    })
    Assert.isTrue(SchemaAST.isJson(arrayWithGetter))
    Assert.strictEquals(getterCalls, 1)
    Assert.isTrue(SchemaAST.isJson({}))
    Assert.isTrue(SchemaAST.isJson({ a: 1 }))
    Assert.isFalse(SchemaAST.isJson({ a: undefined }))
    Assert.isFalse(SchemaAST.isJson({ a: 1, b: 1n }))
    Assert.isFalse(SchemaAST.isJson(new Map([["a", 1]])))
    Assert.isFalse(SchemaAST.isJson(new Set([1])))
    Assert.isFalse(SchemaAST.isJson(new Date(0)))
    Assert.isFalse(SchemaAST.isJson(/a/))
    Assert.isFalse(SchemaAST.isJson(new Uint8Array([1])))
    class A {
      readonly a = 1
    }
    Assert.isFalse(SchemaAST.isJson(new A()))
    const nullPrototype: Record<string, unknown> = Object.create(null)
    nullPrototype.a = { b: [1, true, null] }
    Assert.isTrue(SchemaAST.isJson(nullPrototype))
    const crossRealmRecord: unknown = runInNewContext("({ a: [1, true, null] })")
    Assert.isTrue(SchemaAST.isJson(crossRealmRecord))
    const crossRealmClass: unknown = runInNewContext("new (class A { a = 1 })()")
    Assert.isFalse(SchemaAST.isJson(crossRealmClass))
    // nested
    Assert.isTrue(SchemaAST.isJson({ a: { b: 1 } }))
    Assert.isTrue(SchemaAST.isJson({ a: [1, { b: "c" }] }))
    Assert.isFalse(SchemaAST.isJson({ a: { b: 1n } }))
    // circular reference
    const circular: Record<string, unknown> = {}
    circular.self = circular
    Assert.isFalse(SchemaAST.isJson(circular))
    // accepts DAGs
    const shared = { a: 1 }
    Assert.isTrue(SchemaAST.isJson({ x: shared, y: shared }))
    Assert.isTrue(SchemaAST.isJson([shared, { nested: shared }]))
    // Nested DAG
    const deeper = { parent: { left: shared, right: shared } }
    Assert.isTrue(SchemaAST.isJson(deeper))
  })

  it("isJson is stack safe", () => {
    let valid: unknown = null
    let invalid: unknown = undefined
    for (let i = 0; i < 25_000; i++) {
      valid = [valid]
      invalid = [invalid]
    }
    Assert.isTrue(SchemaAST.isJson(valid))
    Assert.isFalse(SchemaAST.isJson(invalid))
  })

  it("Schema.toCodecJson rejects non-JSON objects", () => {
    const encode = Schema.encodeUnknownExit(Schema.toCodecJson(Schema.Unknown))
    Assert.strictEquals(encode(new Map([["a", 1]]))._tag, "Failure")
  })

  it("isStringTree", () => {
    Assert.isTrue(SchemaAST.isStringTree(undefined))
    Assert.isTrue(SchemaAST.isStringTree("string"))
    Assert.isFalse(SchemaAST.isStringTree(null))
    Assert.isFalse(SchemaAST.isStringTree(true))
    Assert.isFalse(SchemaAST.isStringTree(false))
    Assert.isFalse(SchemaAST.isStringTree(1))
    Assert.isFalse(SchemaAST.isStringTree(1n))
    Assert.isFalse(SchemaAST.isStringTree(Symbol.for("symbol")))
    Assert.isTrue(SchemaAST.isStringTree([]))
    Assert.isTrue(SchemaAST.isStringTree(["a"]))
    Assert.isTrue(SchemaAST.isStringTree(["a", undefined]))
    Assert.isFalse(SchemaAST.isStringTree(["a", 1]))
    Assert.isTrue(SchemaAST.isStringTree(new Array(1)))
    const sparseWithInheritedValue = new Array(1)
    const arrayPrototype = Object.create(Array.prototype)
    arrayPrototype[0] = 1
    Object.setPrototypeOf(sparseWithInheritedValue, arrayPrototype)
    Assert.isFalse(SchemaAST.isStringTree(sparseWithInheritedValue))
    Assert.isTrue(SchemaAST.isStringTree({}))
    Assert.isTrue(SchemaAST.isStringTree({ a: "b" }))
    Assert.isTrue(SchemaAST.isStringTree({ a: undefined }))
    Assert.isFalse(SchemaAST.isStringTree({ a: "b", c: 1 }))
    Assert.isFalse(SchemaAST.isStringTree(new Map([["a", "b"]])))
    Assert.isFalse(SchemaAST.isStringTree(new Date(0)))
    class A {
      readonly a = "a"
    }
    Assert.isFalse(SchemaAST.isStringTree(new A()))
    // nested
    Assert.isTrue(SchemaAST.isStringTree({ a: { b: "c" } }))
    Assert.isTrue(SchemaAST.isStringTree({ a: ["b", { c: "d" }] }))
    Assert.isFalse(SchemaAST.isStringTree({ a: { b: 1 } }))
    // DAG
    const shared = { value: "a" }
    Assert.isTrue(SchemaAST.isStringTree({ left: shared, right: shared }))
    // circular reference
    const circular: Record<string, unknown> = {}
    circular.self = circular
    Assert.isFalse(SchemaAST.isStringTree(circular))
  })

  it("isStringTree is stack safe", () => {
    let valid: unknown = "value"
    let invalid: unknown = 1
    for (let i = 0; i < 25_000; i++) {
      valid = { value: valid }
      invalid = { value: invalid }
    }
    Assert.isTrue(SchemaAST.isStringTree(valid))
    Assert.isFalse(SchemaAST.isStringTree(invalid))
  })

  describe("toType", () => {
    it("preserves different key optionality on the decoded and encoded sides", () => {
      const value = Schema.NumberFromString.pipe(Schema.withDecodingDefaultKey(Effect.succeed("1")))
      const schema = Schema.Struct({ value })

      Assert.isFalse(SchemaAST.isOptional(SchemaAST.toType(value.ast)))
      Assert.isTrue(SchemaAST.isOptional(SchemaAST.toEncoded(value.ast)))
      Assert.equals(Schema.decodeUnknownSync(schema)({}), { value: 1 })
      Assert.equals(Schema.decodeUnknownSync(Schema.toEncoded(schema))({}), {})
      Assert.strictEquals(Schema.decodeUnknownExit(Schema.toType(schema))({})._tag, "Failure")
    })

    it("preserves declaration parsers when projecting contextual copies", () => {
      const ast = new SchemaAST.Declaration(
        [],
        () => () => Effect.succeed("decoded"),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => () => Effect.succeed("encoded")
      )
      const contextual = SchemaAST.optionalKey(ast)
      const decoded = SchemaAST.toType(contextual)
      const encoded = SchemaAST.toEncoded(contextual)

      Assert.isTrue(SchemaAST.isOptional(decoded))
      Assert.isTrue(SchemaAST.isOptional(encoded))
      Assert.strictEquals(Schema.decodeUnknownSync(Schema.make<Schema.Codec<string>>(decoded))("input"), "decoded")
      Assert.strictEquals(Schema.decodeUnknownSync(Schema.make<Schema.Codec<string>>(encoded))("input"), "encoded")
      Assert.strictEquals(
        Schema.decodeUnknownSync(Schema.make<Schema.Codec<string>>(SchemaAST.toType(SchemaAST.flip(contextual))))(
          "input"
        ),
        "encoded"
      )

      const flipped = Schema.flip(Schema.make<Schema.Codec<string>>(ast))
      const wire = Schema.toType(flipped)
      Assert.strictEquals(Schema.decodeUnknownSync(wire)("input"), "encoded")
      Assert.strictEquals(Schema.decodeUnknownSync(Schema.toEncoded(flipped))("input"), "decoded")
      Assert.strictEquals(Schema.toEncoded(wire).ast, wire.ast)
    })

    it("projects the type parameter of a contextual declaration", () => {
      const declaration = Schema.declareConstructor<number, string>()(
        [Schema.NumberFromString],
        ([value]) => {
          const parse = SchemaParser.decodeUnknownEffect(value)
          return (input, _ast, options) => parse(input, options)
        }
      )
      const contextual = SchemaAST.optionalKey(declaration.ast)
      const decoded = SchemaAST.toType(contextual)
      const encoded = SchemaAST.toEncoded(contextual)

      Assert.isTrue(SchemaAST.isOptional(decoded))
      Assert.isTrue(SchemaAST.isOptional(encoded))
      const decode = (ast: SchemaAST.AST) => Schema.decodeUnknownSync(Schema.make<Schema.Codec<unknown>>(ast))
      const decodeType = decode(decoded)
      Assert.strictEquals(decodeType(1), 1)
      Assert.throws(() => decodeType("1"))
      for (const ast of [encoded, SchemaAST.toType(SchemaAST.flip(contextual))]) {
        const decodeEncoded = decode(ast)
        Assert.strictEquals(decodeEncoded("1"), "1")
        Assert.throws(() => decodeEncoded(1))
      }
    })

    it("removes outer encoding and promotes checks when children are unchanged", () => {
      const encoding: SchemaAST.Encoding = [new SchemaAST.Link(SchemaAST.unknown, SchemaTransformation.passthrough())]
      const context = new SchemaAST.Context(true, false)
      const check = Schema.makeFilter((value: { readonly a: string }) => value.a.length > 1)
      const ast = Object.freeze(
        new SchemaAST.Objects(
          [new SchemaAST.PropertySignature("a", SchemaAST.string)],
          [],
          { title: "Object" },
          undefined,
          encoding,
          context,
          [check]
        )
      )
      const projected = SchemaAST.toType(ast)
      const schema = Schema.make<Schema.Codec<unknown>>(projected)

      Assert.strictEquals(projected.encoding, undefined)
      Assert.strictEquals(projected.encodingChecks, undefined)
      Assert.strictEquals(projected.checks?.[0], check)
      Assert.strictEquals(projected.propertySignatures, ast.propertySignatures)
      Assert.strictEquals(projected.annotations, ast.annotations)
      Assert.strictEquals(projected.context, context)
      Assert.strictEquals(ast.encoding, encoding)
      Assert.strictEquals(ast.encodingChecks?.[0], check)
      Assert.strictEquals(SchemaAST.toType(ast), projected)
      Assert.strictEquals(SchemaAST.toType(projected), projected)
      Assert.equals(Schema.decodeUnknownSync(schema)({ a: "ab" }), { a: "ab" })
      Assert.throws(() => Schema.decodeUnknownSync(schema)({ a: "a" }))
    })

    it("keeps only structural encoding checks when outer encoding and child encoding are removed", () => {
      const structural = Schema.isMinProperties(1)
      const encoded = Schema.makeFilter((value: { readonly a: string }) => value.a.length > 1)
      const decoded = Schema.makeFilter((value: { readonly a: number }) => value.a > 0)
      const encoding: SchemaAST.Encoding = [new SchemaAST.Link(SchemaAST.unknown, SchemaTransformation.passthrough())]
      const ast = new SchemaAST.Objects(
        [new SchemaAST.PropertySignature("a", Schema.NumberFromString.ast)],
        [],
        undefined,
        [decoded],
        encoding,
        undefined,
        [encoded.and(structural)]
      )
      const projected = SchemaAST.toType(ast)
      const schema = Schema.make<Schema.Codec<unknown>>(projected)

      Assert.strictEquals(projected.encoding, undefined)
      Assert.strictEquals(projected.encodingChecks, undefined)
      Assert.equals(projected.checks, [structural, decoded])
      Assert.strictEquals(projected.propertySignatures[0].type, SchemaAST.toType(Schema.NumberFromString.ast))
      Assert.strictEquals(ast.encoding, encoding)
      Assert.strictEquals(ast.propertySignatures[0].type, Schema.NumberFromString.ast)
      Assert.strictEquals(SchemaAST.toType(projected), projected)
      Assert.equals(Schema.decodeUnknownSync(schema)({ a: 1 }), { a: 1 })
      Assert.throws(() => Schema.decodeUnknownSync(schema)({ a: -1 }))
      Assert.throws(() => Schema.decodeUnknownSync(schema)({ a: "1" }))
    })

    it("preserves lazy recursive references when removing a suspended node's encoding", () => {
      let calls = 0
      const encoding: SchemaAST.Encoding = [new SchemaAST.Link(SchemaAST.unknown, SchemaTransformation.passthrough())]
      const ast: SchemaAST.Suspend = new SchemaAST.Suspend(
        () => {
          calls++
          return new SchemaAST.Objects([
            new SchemaAST.PropertySignature("value", Schema.NumberFromString.ast),
            new SchemaAST.PropertySignature("next", new SchemaAST.Union([SchemaAST.null, ast]))
          ], [])
        },
        undefined,
        undefined,
        encoding
      )
      const projected = SchemaAST.toType(ast)

      Assert.strictEquals(calls, 0)
      Assert.strictEquals(projected.encoding, undefined)
      Assert.strictEquals(ast.encoding, encoding)
      Assert.strictEquals(SchemaAST.toType(ast), projected)
      Assert.strictEquals(SchemaAST.toType(projected), projected)
      const body = projected.thunk()
      Assert.strictEquals(calls, 1)
      Assert.strictEquals(projected.thunk(), body)
      if (!SchemaAST.isObjects(body)) throw new Error("Expected Objects")
      const next = body.propertySignatures[1].type
      if (!SchemaAST.isUnion(next)) throw new Error("Expected Union")
      Assert.strictEquals(next.types[1], projected)
      const input = { value: 1, next: { value: 2, next: null } }
      Assert.equals(Schema.decodeUnknownSync(Schema.make<Schema.Codec<unknown>>(projected))(input), input)
      Assert.strictEquals(calls, 1)
    })

    it("is idempotent for suspended schemas", () => {
      const schema = Schema.suspend(() => Schema.Struct({ a: Schema.NumberFromString }))
      const ast = SchemaAST.toType(schema.ast)

      Assert.strictEquals(SchemaAST.toType(ast), ast)
    })

    it("toEncoded is idempotent for suspended schemas", () => {
      const schema = Schema.suspend(() => Schema.Struct({ a: Schema.NumberFromString }))
      for (const side of [schema, Schema.flip(schema)]) {
        const ast = SchemaAST.toEncoded(side.ast)
        Assert.strictEquals(SchemaAST.toEncoded(ast), ast)
      }
    })

    it("preserves annotations on a flipped suspended schema", () => {
      const schema = Schema.suspend(() => Schema.NumberFromString)
      const wire = Schema.toType(Schema.flip(schema).annotate({ identifier: "Wire" }))
      Assert.strictEquals(wire.ast.annotations?.identifier, "Wire")
      Assert.strictEquals(Schema.decodeUnknownSync(wire)("1"), "1")
    })

    it("keeps unused alternatives lazy when projecting a recursive union", () => {
      type Tree =
        | { readonly _tag: "Branch"; readonly kids: ReadonlyArray<Tree> }
        | { readonly _tag: "Leaf"; readonly value: string }
      let leafCalls = 0
      const tree: Schema.Codec<Tree> = Schema.Union([
        Schema.TaggedStruct("Branch", {
          kids: Schema.toEncoded(Schema.Array(Schema.suspend(() => tree)))
        }),
        Schema.TaggedStruct("Leaf", {
          value: Schema.suspend(() => {
            leafCalls++
            return Schema.String
          })
        })
      ]).annotate({ identifier: "Tree" })
      const encoded = Schema.toEncoded(tree)
      const branch: Tree = { _tag: "Branch", kids: [{ _tag: "Branch", kids: [] }] }
      Assert.equals(Schema.decodeUnknownSync(encoded)(branch), branch)
      Assert.strictEquals(leafCalls, 0)
      const document = Schema.toJsonSchemaDocument(encoded)
      Assert.equals(document.schema, { $ref: "#/$defs/Tree" })
      Assert.strictEquals(leafCalls, 1)
    })

    it("shares the encoded projection of an optional field with the type of its flip", () => {
      const field = Schema.optionalKey(Schema.Struct({ n: Schema.NumberFromString }))
      const encoded = Schema.toEncoded(field).ast

      Assert.isTrue(SchemaAST.isOptional(encoded))
      Assert.strictEquals(Schema.toType(Schema.flip(field)).ast, encoded)
    })

    it("projects type-side checks independently of earlier calls to toEncoded", () => {
      for (const projectFlippedFirst of [false, true]) {
        const schema = Schema.Struct({ n: Schema.suspend(() => Schema.Number) })
          .check(Schema.makeFilter(({ n }) => n > 0))
        const type = Schema.toType(schema)
        if (projectFlippedFirst) {
          const flipped = Schema.toEncoded(Schema.flip(schema))
          Assert.isFalse(Schema.is(flipped)({ n: -1 }))
        }
        const encoded = Schema.toEncoded(type)
        Assert.isTrue(Schema.is(encoded)({ n: -1 }))
        Assert.isFalse(Schema.is(type)({ n: -1 }))
        Assert.strictEquals(Schema.toType(Schema.flip(type)).ast, encoded.ast)
      }
    })

    it("preserves an encoded-side check when reprojecting the type of a flipped schema", () => {
      function acceptsNegative(projectEncodedFirst: boolean) {
        const schema = Schema.Struct({ n: Schema.suspend(() => Schema.Number) }).pipe(
          Schema.flip,
          Schema.check(Schema.makeFilter(({ n }) => n > 0)),
          Schema.flip
        )
        if (projectEncodedFirst) Schema.toEncoded(schema)
        const wire = Schema.toType(Schema.flip(schema))
        Assert.isFalse(Schema.is(wire)({ n: -1 }))
        return Schema.is(Schema.toEncoded(wire))({ n: -1 })
      }

      Assert.equals({
        withoutPriorCall: acceptsNegative(false),
        withPriorCall: acceptsNegative(true)
      }, { withoutPriorCall: false, withPriorCall: false })
    })

    it("toType reuses the encoded AST of a recursive schema", () => {
      interface Tree {
        readonly children: ReadonlyArray<Tree>
      }
      const Tree: Schema.Codec<Tree> = Schema.Struct({
        children: Schema.Array(Schema.suspend(() => Tree))
      })
      const encoded = Schema.toEncoded(Tree)

      Assert.strictEquals(Schema.toType(encoded).ast, encoded.ast)
    })

    it("preserves recursive references through an already encoded field", () => {
      interface Node {
        readonly kids: ReadonlyArray<Node>
      }
      const kids = Schema.toEncoded(Schema.Array(Schema.suspend((): Schema.Codec<Node> => Node)))
      const Node: Schema.Codec<Node> = Schema.Struct({ kids })
      const encoded = Schema.toEncoded(Node).ast
      if (!SchemaAST.isObjects(encoded)) throw new Error("Expected Objects")
      const field = encoded.propertySignatures[0].type
      if (!SchemaAST.isArrays(field)) throw new Error("Expected Arrays")
      const child = field.rest[0]
      if (!SchemaAST.isSuspend(child)) throw new Error("Expected Suspend")
      Assert.strictEquals(child.thunk(), encoded)
    })

    it("decodes shallow input through a deeply nested encoded suspended field", () => {
      for (const project of [Schema.toType, Schema.toEncoded]) {
        let payload: Schema.Codec<unknown> = Schema.Number
        // Project each level as it is built, so only resolving the suspended field can overflow.
        for (let i = 0; i < 5_000; i++) {
          payload = project(Schema.Array(payload))
        }
        const kids = Schema.toEncoded(Schema.Array(Schema.suspend(() => payload)))
        const schema = Schema.toEncoded(Schema.Struct({ kids }))
        const input = { kids: [[]] }

        Assert.equals(Schema.decodeUnknownSync(schema)(input), input)
      }
    })

    it("bounds property reads when many encoded suspended fields share one schema", () => {
      function countPropertyReads(references: number): number {
        let reads = 0
        const properties = Array.from({ length: 32 }, (_, i) => ({
          name: `p${i}`,
          get type() {
            reads++
            return SchemaAST.string
          }
        }))
        const shared = Schema.make<Schema.Codec<unknown>>(
          new SchemaAST.Objects(properties, [], {
            identifier: "Shared"
          })
        )
        const fields = Object.fromEntries(
          Array.from({ length: references }, (_, i) =>
            [
              `field${i}`,
              Schema.toEncoded(Schema.suspend(() => shared))
            ] as const)
        )
        const document = Schema.toJsonSchemaDocument(Schema.toEncoded(Schema.Struct(fields)))
        Assert.equals(Object.keys(document.definitions), ["Shared"])
        return reads
      }

      const singleReferenceReads = countPropertyReads(1)
      // Allow extra work for sharing, but a full scan per reference would exceed this bound.
      Assert.lessThanOrEqualTo(countPropertyReads(32), 2 * singleReferenceReads)
    })

    it("projects an already encoded suspended field when projecting its parent", () => {
      const child = Schema.Struct({ n: Schema.suspend(() => Schema.Number) }).pipe(
        Schema.flip,
        Schema.check(Schema.makeFilter(({ n }) => n > 0)),
        Schema.flip
      )
      const children = Schema.toEncoded(Schema.Array(Schema.suspend(() => child)))
      const parent = Schema.Struct({ children })
      const value = [{ n: -1 }]

      const decodeChildren = Schema.decodeUnknownSync(children)
      Assert.equals(decodeChildren([{ n: 1 }]), [{ n: 1 }])
      Assert.throws(() => decodeChildren(value))
      const decode = Schema.decodeUnknownSync(Schema.toEncoded(parent))
      Assert.equals(decode({ children: value }), { children: value })
      Assert.throws(() => decode({ children: [{ n: "wrong" }] }))
    })

    it("preserves parser direction at each level of a recursive encoded field", () => {
      interface EncodedNode {
        readonly value: string
        readonly kids: ReadonlyArray<EncodedNode>
      }
      const Node: Schema.Codec<{ readonly value: number; readonly kids: ReadonlyArray<EncodedNode> }, EncodedNode> =
        Schema.Struct({
          value: Schema.NumberFromString,
          kids: Schema.toEncoded(Schema.Array(Schema.suspend(() => Node)))
        })
      const encoded = Schema.toEncoded(Node)
      const node = (value: string, ...kids: Array<EncodedNode>): EncodedNode => ({ value, kids })
      const tree = node("1", node("2", node("3", node("4"))))
      const decode = Schema.decodeUnknownSync(encoded)
      Assert.equals(decode(tree), tree)
      Assert.throws(() => decode({ value: "1", kids: [{ value: 2, kids: [] }] }))
      Assert.greaterThan(Object.keys(Schema.toJsonSchemaDocument(encoded).definitions).length, 0)
    })

    it("does not restore a discarded encoding check deeper in a recursive field", () => {
      interface Node {
        readonly enabled: boolean
        readonly kids: ReadonlyArray<Node>
      }
      const Node: Schema.Codec<Node> = Schema.Struct({
        enabled: Schema.Boolean,
        kids: Schema.toEncoded(Schema.Array(Schema.suspend(() => Node)))
      }).pipe(Schema.flip, Schema.check(Schema.makeFilter((node) => node.enabled)), Schema.flip)
      const decode = Schema.decodeUnknownSync(Schema.toEncoded(Node))
      const disabled = { enabled: false, kids: [] }
      const tree = { enabled: true, kids: [{ enabled: false, kids: [disabled] }] }

      Assert.throws(() => decode(disabled))
      Assert.equals(decode(tree), tree)
    })

    it("promotes encodingChecks when contained type shape is preserved", () => {
      const schema = Schema.Struct({ a: Schema.String }).pipe(
        Schema.flip,
        Schema.check(Schema.makeFilter((o) => o.a.length > 1)),
        Schema.flip
      )

      const ast = SchemaAST.toType(schema.ast)

      Assert.isTrue(SchemaAST.isObjects(ast))
      Assert.strictEquals(ast.checks?.length, 1)
      Assert.strictEquals(ast.encodingChecks, undefined)
    })

    it("preserves annotations on decoded checks when promoting encoding checks", () => {
      const schema = Schema.Struct({}).check(Schema.makeFilter(() => true, { title: "Decoded" })).pipe(
        Schema.flip,
        Schema.check(Schema.makeFilter(() => true, { title: "Encoded" })),
        Schema.flip
      )

      Assert.strictEquals(Schema.resolveAnnotations(Schema.toType(schema))?.title, "Decoded")
    })

    it("reports promoted encoding check failures first", () => {
      const schema = Schema.Struct({}).check(Schema.makeFilter(() => "decoded failure")).pipe(
        Schema.flip,
        Schema.check(Schema.makeFilter(() => "encoded failure")),
        Schema.flip
      )

      Assert.match(
        Assert.throws(() => Schema.decodeUnknownSync(Schema.toType(schema))({}), Error).message,
        /^encoded failure$/
      )
    })

    it("toEncoded preserves parent checks when projecting checked children without transformations", () => {
      const schema = Schema.Struct({
        xs: Schema.Array(Schema.String).check(Schema.isMinLength(1))
      }).check(Schema.makeFilter((o) => o.xs[0] === "ok"))
      const encoded = Schema.toEncoded(schema)

      Assert.strictEquals(Schema.decodeUnknownExit(schema)({ xs: ["bad"] })._tag, "Failure")
      Assert.strictEquals(Schema.decodeUnknownExit(encoded)({ xs: ["bad"] })._tag, "Failure")
      Assert.equals(Schema.decodeUnknownSync(encoded)({ xs: ["ok"] }), { xs: ["ok"] })
    })

    it("toEncoded preserves union checks when projecting checked members without transformations", () => {
      const schema = Schema.Union([
        Schema.Array(Schema.String).check(Schema.isMinLength(1)),
        Schema.String
      ]).check(Schema.makeFilter((value) => typeof value === "string" || value[0] === "ok"))
      const encoded = Schema.toEncoded(schema)

      Assert.strictEquals(Schema.decodeUnknownExit(encoded)(["bad"])._tag, "Failure")
      Assert.equals(Schema.decodeUnknownSync(encoded)(["ok"]), ["ok"])
      Assert.strictEquals(Schema.decodeUnknownSync(encoded)("ok"), "ok")
    })

    it("toEncoded drops parent checks when a union member has a transformation", () => {
      const schema = Schema.Struct({
        a: Schema.Union([Schema.NumberFromString, Schema.Boolean])
      }).check(Schema.makeFilter((o) => typeof o.a === "boolean" || o.a > 0))
      const encoded = Schema.toEncoded(schema)

      Assert.strictEquals(Schema.decodeUnknownExit(schema)({ a: "-1" })._tag, "Failure")
      Assert.equals(Schema.decodeUnknownSync(encoded)({ a: "-1" }), { a: "-1" })
    })

    it.each([false, true])("treats suspended children as opaque (already evaluated: %s)", (evaluated) => {
      let calls = 0
      const suspended = Schema.suspend(() => {
        calls++
        return Schema.String
      })
      if (evaluated) Schema.decodeUnknownSync(suspended)("ok")
      const schema = Schema.Struct({ a: Schema.optionalKey(suspended) }).check(
        Schema.makeFilter((o) => o.a !== "bad"),
        Schema.isMinProperties(1)
      )
      const encoded = Schema.toEncoded(schema)

      Assert.strictEquals(calls, evaluated ? 1 : 0)
      Assert.strictEquals(Schema.decodeUnknownExit(encoded)({})._tag, "Failure")
      Assert.equals(Schema.decodeUnknownSync(encoded)({ a: "bad" }), { a: "bad" })
    })

    it("drops encodingChecks when contained type shape changes", () => {
      const schema = Schema.Struct({ a: Schema.FiniteFromString }).pipe(
        Schema.flip,
        Schema.check(Schema.makeFilter((o) => o.a.length > 1)),
        Schema.flip
      )

      const ast = SchemaAST.toType(schema.ast)

      Assert.isTrue(SchemaAST.isObjects(ast))
      Assert.strictEquals(ast.checks, undefined)
      Assert.strictEquals(ast.encodingChecks, undefined)
    })

    it("preserves structural checks when contained type shape changes", () => {
      const check = Schema.isMinProperties(1)
      const schema = Schema.Struct({ a: Schema.NumberFromString }).check(check)

      const ast = SchemaAST.toEncoded(schema.ast)

      Assert.isTrue(SchemaAST.isObjects(ast))
      Assert.strictEquals(ast.checks?.[0], check)
    })

    it("preserves structural checks when contained element shape changes", () => {
      const check = Schema.isMinLength(1)
      const schema = Schema.Array(Schema.NumberFromString).check(check)

      const ast = SchemaAST.toEncoded(schema.ast)

      Assert.isTrue(SchemaAST.isArrays(ast))
      Assert.strictEquals(ast.checks?.[0], check)
    })

    it("preserves structural checks when a declaration type parameter shape changes", () => {
      const check = Schema.isMinSize(1)
      const schema = Schema.ReadonlySet(Schema.NumberFromString).check(check)

      const ast = SchemaAST.toEncoded(schema.ast)

      Assert.isTrue(SchemaAST.isDeclaration(ast))
      Assert.strictEquals(ast.checks?.[0], check)
    })

    it("preserves only the structural members of a mixed filter group", () => {
      const structural = Schema.isMinProperties(1)
      const group = structural.and(Schema.makeFilter<object>(() => true))
      const schema = Schema.Struct({ a: Schema.NumberFromString }).check(group)

      const ast = SchemaAST.toEncoded(schema.ast)

      Assert.isTrue(SchemaAST.isObjects(ast))
      Assert.strictEquals(ast.checks?.length, 1)
      Assert.strictEquals(ast.checks?.[0], structural)
    })
  })

  describe("collectSentinels", () => {
    describe("Struct", () => {
      it("required tag", () => {
        const schema = Schema.Struct({
          _tag: Schema.Literal("a"),
          a: Schema.String
        })
        const ast = schema.ast
        Assert.equals(SchemaAST.collectSentinels(ast), [{ key: "_tag", literal: "a" }])
      })

      it("optional tag", () => {
        const schema = Schema.Struct({
          _tag: Schema.optionalKey(Schema.Literal("a")),
          a: Schema.String
        })
        const ast = schema.ast
        Assert.equals(SchemaAST.collectSentinels(ast), [])
      })
    })

    describe("Tuple", () => {
      it("required element", () => {
        const schema = Schema.Tuple([Schema.Literal("a"), Schema.Number])
        const ast = schema.ast
        Assert.equals(SchemaAST.collectSentinels(ast), [{ key: 0, literal: "a" }])
      })

      it("optional element", () => {
        const schema = Schema.Tuple([Schema.Number, Schema.optionalKey(Schema.Literal("a"))])
        const ast = schema.ast
        Assert.equals(SchemaAST.collectSentinels(ast), [])
      })
    })

    it("Declaration", () => {
      class A {
        readonly _tag = "A"
      }
      const schema = Schema.instanceOf(
        A,
        { "~sentinels": [{ key: "_tag", literal: "A" }] }
      )
      const ast = schema.ast
      Assert.equals(SchemaAST.collectSentinels(ast), [{ key: "_tag", literal: "A" }])
    })

    it("Class", () => {
      class A extends Schema.Class<A>("A")({
        type: Schema.Literal("A"),
        a: Schema.String
      }) {}
      const ast = A.ast
      Assert.equals(SchemaAST.collectSentinels(ast), [{ key: "type", literal: "A" }])
    })

    it("TaggedClass", () => {
      class A extends Schema.TaggedClass<A>()("A", {
        a: Schema.String
      }) {}
      const ast = A.ast
      Assert.equals(SchemaAST.collectSentinels(ast), [{ key: "_tag", literal: "A" }])
    })

    it("Error", () => {
      class E extends Schema.Error<E>("E")({
        type: Schema.Literal("E"),
        e: Schema.String
      }) {}
      const ast = E.ast
      Assert.equals(SchemaAST.collectSentinels(ast), [{ key: "type", literal: "E" }])
    })

    it("TaggedError", () => {
      class E extends Schema.TaggedError<E>()("E", {
        e: Schema.String
      }) {}
      const ast = E.ast
      Assert.equals(SchemaAST.collectSentinels(ast), [{ key: "_tag", literal: "E" }])
    })

    it("Union: the sentinels common to every member", () => {
      const shared = Schema.Union([
        Schema.Struct({ kind: Schema.Literal("a"), variant: Schema.Literal("x") }),
        Schema.Struct({ kind: Schema.Literal("a"), variant: Schema.Literal("y") })
      ])
      Assert.equals(SchemaAST.collectSentinels(shared.ast), [{ key: "kind", literal: "a" }])

      const disjoint = Schema.Union([
        Schema.Struct({ kind: Schema.Literal("a") }),
        Schema.Struct({ kind: Schema.Literal("b") })
      ])
      Assert.equals(SchemaAST.collectSentinels(disjoint.ast), [])

      // A suspended member stays opaque, so the intersection is conservative.
      const withSuspend = Schema.Union([
        Schema.Struct({ kind: Schema.Literal("a") }),
        Schema.suspend(() => Schema.Struct({ kind: Schema.Literal("a") }))
      ])
      Assert.equals(SchemaAST.collectSentinels(withSuspend.ast), [])
    })
  })

  describe("getCandidateIndex", () => {
    it("should exclude never", () => {
      const schema = Schema.Union([Schema.String, Schema.Never])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index("a", false), [0])
    })

    it("should exclude by type", () => {
      const schema = Schema.NullishOr(Schema.String)
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index("a", false), [0])
      Assert.equals(index(null, false), [1])
      Assert.equals(index(undefined, false), [2])
      Assert.equals(index(1, false), [])
    })

    it("should exclude by literals", () => {
      const schema = Schema.Union([
        Schema.UniqueSymbol(Symbol.for("a")),
        Schema.Literal("b"),
        Schema.String
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index(Symbol.for("a"), false), [0])
      Assert.equals(index("b", false), [1, 2])
      Assert.equals(index("c", false), [2])
      Assert.equals(index(1, false), [])
      Assert.equals(index(undefined, false), [])

      const reversed = Schema.Union([Schema.String, Schema.Literal("b")]).ast
      Assert.equals(SchemaAST.getCandidateIndex(reversed.types)("c", false), [0])
    })

    it("Literals", () => {
      const schema = Schema.Literals(["a", "b", "c"])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index("a", false), [0])
      Assert.equals(index("b", false), [1])
      Assert.equals(index("c", false), [2])
      Assert.equals(index("d", false), [])
      Assert.equals(index(null, false), [])
      Assert.equals(index(undefined, false), [])
    })

    it("literal-only union with a unique symbol", () => {
      const symbol = Symbol.for("a")
      const schema = Schema.Union([Schema.UniqueSymbol(symbol), Schema.Literal("b")])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index(symbol, false), [0])
      Assert.equals(index(Symbol("a"), false), [])
    })

    it("should preserve duplicate literal candidates in member order", () => {
      const schema = Schema.Union([
        Schema.Literal("a").transform("first"),
        Schema.Literal("a").transform("second"),
        Schema.Never
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index("a", false), [0, 1])
      Assert.equals(index("b", false), [])
    })

    it("String | Literals", () => {
      const schema = Schema.Union([Schema.String, Schema.Literals(["a", "b", "c"])])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index(undefined, false), [])
    })

    it("should handle tagged structs", () => {
      const schema = Schema.Union([
        Schema.Struct({ _tag: Schema.tag("a"), a: Schema.String }),
        Schema.Struct({ _tag: Schema.tag("b"), b: Schema.Number }),
        Schema.String
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index({}, false), [])
      Assert.equals(index({ _tag: "a" }, false), [0])
      Assert.equals(index({ _tag: "b" }, false), [1])
      Assert.equals(index({ _tag: "c" }, false), [])
      Assert.equals(index("", false), [2])
      Assert.equals(index(1, false), [])
    })

    it("constructor mode should keep tagged candidates only when an object discriminator is missing", () => {
      const schema = Schema.Union([
        Schema.Struct({ _tag: Schema.tag("a"), a: Schema.String }),
        Schema.Struct({ _tag: Schema.tag("b"), b: Schema.Number })
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)

      Assert.equals(index({}, true), [0, 1])
      Assert.equals(index({ _tag: undefined }, true), [0, 1])
      Assert.equals(index({ _tag: "a" }, true), [0])
      Assert.equals(index("a", true), [])
    })

    it("should handle function-valued declarations with sentinels", () => {
      const a = Schema.declare(
        (input): input is () => void => typeof input === "function",
        { "~sentinels": [{ key: "kind", literal: "a" }] }
      )
      const b = Schema.declare(
        (input): input is () => void => typeof input === "function",
        { "~sentinels": [{ key: "kind", literal: "b" }] }
      )
      const schema = Schema.Union([a, b])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      const input = Object.assign(() => {}, { kind: "a" })
      Assert.equals(index(input, false), [0])
    })

    it("should preserve duplicate candidates with a common discriminator", () => {
      const member = Schema.Struct({ kind: Schema.Literal("a"), value: Schema.String })
      const schema = Schema.Union([
        member,
        Schema.Struct({ kind: Schema.Literal("b"), value: Schema.Number }),
        member,
        Schema.Never
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index({ kind: "a" }, false), [0, 2])
      Assert.equals(index({ kind: "b" }, false), [1])
      Assert.equals(index({ kind: "c" }, false), [])
      Assert.equals(index({}, false), [])
      Assert.equals(index("a", false), [])
    })

    it("should protect cached common sentinel candidates from external mutation", () => {
      const schema = Schema.Union([
        Schema.Struct({ kind: Schema.Literal("a") }),
        Schema.Struct({ kind: Schema.Literal("b") })
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      const input = { kind: "a" }
      const candidates = index(input, false)
      Reflect.set(candidates, candidates.length, 1)
      Assert.equals(index(input, false), [0])
    })

    it("should reuse the candidates of a runtime type without literals", () => {
      const schema = Schema.NullOr(Schema.Struct({ a: Schema.Number }))
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      const candidates = index({ a: 1 }, false)
      Assert.equals(candidates, [0])
      Assert.strictEquals(index({ b: 2 }, false), candidates)
      Assert.isTrue(Object.isFrozen(candidates))
      Assert.equals(index(null, false), [1])
    })

    it("should reuse non-discriminated candidates of a tagged union", () => {
      const schema = Schema.Union([
        Schema.Struct({ _tag: Schema.tag("a"), a: Schema.String }),
        Schema.Struct({ b: Schema.Number }),
        Schema.String,
        Schema.Literal(1)
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      const strings = index("x", false)
      Assert.equals(strings, [2])
      Assert.strictEquals(index("y", false), strings)
      Assert.isTrue(Object.isFrozen(strings))
      const objects = index({ _tag: "c" }, false)
      Assert.equals(objects, [1])
      Assert.strictEquals(index({ _tag: "d" }, false), objects)
      Assert.isTrue(Object.isFrozen(objects))
      Assert.equals(index({ _tag: "a" }, false), [0, 1])
    })

    it("should handle candidates with different sentinel keys", () => {
      const schema = Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("a"),
          status: Schema.Literal("ready"),
          value: Schema.String
        }),
        Schema.Struct({ status: Schema.Literal("ready"), value: Schema.String })
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(
        index({ kind: "a", status: "ready", value: "value" }, false),
        [0, 1]
      )
      Assert.equals(
        index({ kind: "b", status: "ready", value: "value" }, false),
        [1]
      )
      Assert.equals(
        index({ kind: undefined, status: "ready", value: "value" }, false),
        [1]
      )
    })

    it("should handle tagged tuples", () => {
      const schema = Schema.Union([
        Schema.Tuple([Schema.Literal("a"), Schema.String]),
        Schema.Tuple([Schema.Literal("b"), Schema.Number]),
        Schema.String
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index([], false), [])
      Assert.equals(index(["a"], false), [0])
      Assert.equals(index(["b"], false), [1])
      Assert.equals(index(["c"], false), [])
      Assert.equals(index("", false), [2])
      Assert.equals(index(1, false), [])
    })

    it("should handle tagged tuples with unique symbol sentinels", () => {
      const a = Symbol.for("a")
      const b = Symbol.for("b")
      const schema = Schema.Union([
        Schema.Tuple([Schema.UniqueSymbol(a), Schema.String]),
        Schema.Tuple([Schema.UniqueSymbol(b), Schema.Number])
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index([a, "value"], false), [0])
      Assert.equals(index([b, 1], false), [1])
      Assert.equals(index([Symbol("a"), "value"], false), [])
    })

    it(`should deduplicate repeated declaration sentinels in "oneOf" mode`, () => {
      const member = Schema.declare(
        (input): input is object => typeof input === "object" && input !== null,
        {
          "~sentinels": [
            { key: "kind", literal: "a" },
            { key: "kind", literal: "a" }
          ]
        }
      )
      const schema = Schema.Union([member], { mode: "oneOf" })
      const input = { kind: "a" }
      Assert.strictEquals(Schema.decodeUnknownSync(schema)(input), input)
    })

    it("should dispatch a nested union member by its common sentinel", () => {
      const hosted = Schema.Union([
        Schema.Struct({ kind: Schema.Literal("a"), variant: Schema.Literal("x") }),
        Schema.Struct({ kind: Schema.Literal("a"), variant: Schema.Literal("y") })
      ])
      const flat = Schema.Struct({ kind: Schema.Literal("b") })
      const index = SchemaAST.getCandidateIndex(Schema.Union([hosted, flat]).ast.types)
      Assert.equals(index({ kind: "a" }, false), [0])
      Assert.equals(index({ kind: "b" }, false), [1])
    })

    it("should exclude members whose sentinel the input contradicts", () => {
      const schema = Schema.Union([
        Schema.Struct({ kind: Schema.Literal("a"), variant: Schema.Literal("x"), value: Schema.String }),
        Schema.Struct({ kind: Schema.Literal("a"), variant: Schema.Literal("y"), value: Schema.Number })
      ])
      const index = SchemaAST.getCandidateIndex(schema.ast.types)
      Assert.equals(index({ kind: "a", variant: "x" }, false), [0])
      Assert.equals(index({ kind: "a", variant: "z" }, false), [])
      Assert.equals(index({ kind: "a", variant: undefined }, false), [])
      // A missing sentinel key does not exclude: the member still owes the error.
      Assert.equals(index({ kind: "a" }, false), [0, 1])
      Assert.equals(index({ kind: "a", variant: undefined }, true), [0, 1])
    })
  })

  describe("getIndexSignatureKeys", () => {
    it("String", () => {
      const sym = Symbol.for("sym")
      const input: { readonly [x: PropertyKey]: number } = { a: 1, b: 2, [sym]: 3 }
      Assert.equals(SchemaAST.getIndexSignatureKeys(input, Schema.String.ast, SchemaAST.defaultParseOptions), [
        "a",
        "b"
      ])
    })

    it("String with checks", () => {
      const input = { a: 1, ab: 2, b: 3 }
      Assert.equals(
        SchemaAST.getIndexSignatureKeys(
          input,
          Schema.String.check(Schema.isPattern(/^a/)).ast,
          SchemaAST.defaultParseOptions
        ),
        ["a", "ab"]
      )
    })

    it("transformed String with decoded checks", () => {
      const schema = Schema.String.pipe(Schema.decode(SchemaTransformation.snakeToCamel())).check(
        Schema.isPattern(/^aB$/)
      )
      const input = { a_b: 1, x_y: 2 }
      Assert.equals(SchemaAST.getIndexSignatureKeys(input, schema.ast, SchemaAST.defaultParseOptions), [
        "a_b",
        "x_y"
      ])
    })

    it("TemplateLiteral", () => {
      const schema = Schema.TemplateLiteral(["a"])
      const input = { a: 1, ab: 2, b: 3 }
      Assert.equals(SchemaAST.getIndexSignatureKeys(input, schema.ast, SchemaAST.defaultParseOptions), ["a"])
    })

    it("TemplateLiteral with checked parts", () => {
      const schema = Schema.TemplateLiteral(["a", Schema.NonEmptyString])
      const input = { a: 1, ab: 2, b: 3 }
      Assert.equals(SchemaAST.getIndexSignatureKeys(input, schema.ast, SchemaAST.defaultParseOptions), ["ab"])
    })

    it("Symbol", () => {
      const a = Symbol.for("a")
      const b = Symbol.for("b")
      const input: { readonly [x: PropertyKey]: number } = { c: 1, [a]: 2, [b]: 3 }
      Assert.equals(SchemaAST.getIndexSignatureKeys(input, Schema.Symbol.ast, SchemaAST.defaultParseOptions), [a, b])
    })

    it("Number", () => {
      const input = { "1": 1, "1.5": 2, "-2": 3, a: 4, NaN: 5, x1: 6, "1x": 7 }
      Assert.equals(SchemaAST.getIndexSignatureKeys(input, Schema.Number.ast, SchemaAST.defaultParseOptions), [
        "1",
        "1.5",
        "-2",
        "NaN"
      ])
    })

    it("Number with checks", () => {
      const input = { "1": 1, "1.5": 2, "-2": 3, a: 4, NaN: 5 }
      Assert.equals(SchemaAST.getIndexSignatureKeys(input, Schema.Int.ast, SchemaAST.defaultParseOptions), [
        "1",
        "-2"
      ])
    })

    it("Union", () => {
      const schema = Schema.Union([Schema.Symbol, Schema.Number])
      const sym = Symbol.for("sym")
      const input: { readonly [x: PropertyKey]: number } = { "1": 1, b: 2, [sym]: 3 }
      Assert.equals(SchemaAST.getIndexSignatureKeys(input, schema.ast, SchemaAST.defaultParseOptions), [sym, "1"])
    })
  })

  describe("record", () => {
    it("treats Never parameters as no keys", () => {
      const ast = SchemaAST.record(Schema.Never.ast, Schema.Number.ast)
      Assert.equals(ast.propertySignatures, [])
      Assert.equals(ast.indexSignatures, [])
    })

    it("ignores Never arms in union parameters", () => {
      const ast = SchemaAST.record(Schema.Union([Schema.String, Schema.Never]).ast, Schema.Number.ast)
      const indexSignature = ast.indexSignatures[0]!

      Assert.equals(ast.propertySignatures, [])
      Assert.strictEquals(ast.indexSignatures.length, 1)
      Assert.strictEquals(indexSignature.parameter, Schema.String.ast)
      Assert.strictEquals(indexSignature.type, Schema.Number.ast)
    })
  })

  describe("Union options", () => {
    it("preserves the complete options object through recur and flip", () => {
      const unionOptions: SchemaAST.UnionOptions = { mode: "oneOf" }
      const union = new SchemaAST.Union([Schema.NumberFromString.ast, Schema.String.ast], unionOptions)
      Assert.strictEquals(union.recur(SchemaAST.toEncoded).options, unionOptions)
      Assert.strictEquals(union.flip(SchemaAST.flip).options, unionOptions)
    })
  })

  describe("IndexSignature", () => {
    it("accepts valid parameters on both type and encoded side", () => {
      Assert.doesNotThrow(() => new SchemaAST.IndexSignature(Schema.String.ast, Schema.Number.ast))
      Assert.doesNotThrow(() => new SchemaAST.IndexSignature(Schema.NumberFromString.ast, Schema.Number.ast))
      Assert.doesNotThrow(() =>
        new SchemaAST.IndexSignature(
          Schema.Union([Schema.String, Schema.NumberFromString]).ast,
          Schema.Number.ast
        )
      )
    })

    it("rejects invalid type side parameters", () => {
      Assert.strictEquals(
        Assert.throws(() => new SchemaAST.IndexSignature(Schema.Literal("a").ast, Schema.Number.ast), Error).message,
        "Invalid index signature parameter Literal"
      )
    })

    it("rejects invalid encoded side parameters", () => {
      const StringFromBoolean = Schema.Boolean.pipe(
        Schema.decodeTo(Schema.String, {
          decode: SchemaGetter.transform((b: boolean) => globalThis.String(b)),
          encode: SchemaGetter.transform((s: string) => s === "true")
        })
      )
      Assert.strictEquals(
        Assert.throws(() => new SchemaAST.IndexSignature(StringFromBoolean.ast, Schema.Number.ast), Error).message,
        "Invalid index signature parameter String"
      )
      Assert.strictEquals(
        Assert.throws(() =>
          new SchemaAST.IndexSignature(
            Schema.Union([Schema.String, StringFromBoolean]).ast,
            Schema.Number.ast
          ), Error).message,
        "Invalid index signature parameter Union"
      )

      const UnionFromBoolean = Schema.Boolean.pipe(
        Schema.decodeTo(Schema.Union([Schema.String, Schema.Number]), {
          decode: SchemaGetter.transform((b: boolean): string | number => b ? "true" : 0),
          encode: SchemaGetter.transform((_value: string | number) => true)
        })
      )
      Assert.strictEquals(
        Assert.throws(() => new SchemaAST.IndexSignature(UnionFromBoolean.ast, Schema.Number.ast), Error).message,
        "Invalid index signature parameter Union"
      )
    })
  })
})
