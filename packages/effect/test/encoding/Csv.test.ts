import { assert, describe, it } from "@effect/vitest"
import { type Array as Arr, type Channel, Effect, Result, Schema, SchemaGetter, SchemaIssue, Stream } from "effect"
import { Csv } from "effect/encoding"

const run = <I, A, E>(
  input: ReadonlyArray<I>,
  channel: Channel.Channel<Arr.NonEmptyReadonlyArray<A>, E, unknown, Arr.NonEmptyReadonlyArray<I>, never, unknown>
) => Stream.fromArray(input).pipe(Stream.pipeThroughChannel(channel), Stream.runCollect)

const issuePaths = (error: Schema.SchemaError) =>
  SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map((issue) => issue.path)

const Person = Schema.Struct({ name: Schema.String, age: Schema.FiniteFromString }).pipe(
  Schema.encodeKeys({ name: "Full Name", age: "Age (years)" })
)

describe("Csv", () => {
  it("identifies Csv errors", () => {
    assert.isTrue(Csv.isCsvError(new Csv.CsvError({ kind: "Syntax", message: "boom", record: 1, line: 1 })))
    assert.isFalse(Csv.isCsvError({ _tag: "CsvError" }))
    assert.isFalse(Csv.isCsvError(null))
  })

  it.effect("decodes records split at every chunk boundary", () =>
    Effect.gen(function*() {
      const text = "﻿a,\"b,\r\nc\"\r\n\"d\"\"e\",\n\nf\rg\n"
      for (let i = 0; i <= text.length; i++) {
        const input = [text.slice(0, i), text.slice(i)]
        assert.deepStrictEqual(yield* run(input, Csv.decodeString()), [
          ["a", "b,\r\nc"],
          ["d\"e", ""],
          [""],
          ["f"],
          ["g"]
        ])
        assert.deepStrictEqual(yield* run(input, Csv.decodeString({ ignoreEmptyLines: true })), [
          ["a", "b,\r\nc"],
          ["d\"e", ""],
          ["f"],
          ["g"]
        ])
      }
      assert.deepStrictEqual(yield* run(["a;\"b;c\""], Csv.decodeString({ delimiter: ";" })), [["a", "b;c"]])
    }))

  it.effect("decodes only unquoted null markers as null", () =>
    Effect.gen(function*() {
      const text = ",\"\",,a\r\n\n\"\",\n,\"\""
      for (let i = 0; i <= text.length; i++) {
        assert.deepStrictEqual(
          yield* run([text.slice(0, i), text.slice(i)], Csv.decodeString({ nullMarker: "" })),
          [[null, "", null, "a"], [null], ["", null], [null, ""]]
        )
      }
      const channel = Csv.decodeString({ headers: true, nullMarker: "\\N" })
      assert.deepStrictEqual(yield* run(["\\N,b,\n\"\\N\",,\\N"], channel), [{ "\\N": "\\N", b: "", "": null }])
      assert.strictEqual((yield* Effect.flip(run(["\\N,\"\\N\"\n1,2"], channel))).kind, "Header")
    }))

  it.effect("only escapes quotes with the configured character", () =>
    Effect.gen(function*() {
      const channel = Csv.decodeString({ escape: "\\" })
      // Chunks end with a literal backslash, then with an escape split from its quote.
      assert.deepStrictEqual(yield* run(["\"C:\\", "dir \\", "\"a\\\"\""], channel), [["C:\\dir \"a\""]])
      assert.strictEqual((yield* Effect.flip(run(["\"a\"\"b\""], channel))).kind, "Syntax")
    }))

  it.effect("reports syntax errors with record, line and column", () =>
    Effect.gen(function*() {
      for (
        const [text, record, line, column] of [
          ["a,b\n\"x\ny\",c\"d\n", 2, 2, 2],
          ["a\n\nb,\"c\"x", 3, 3, 2],
          ["a,\"b", 1, 1, 2]
        ] as const
      ) {
        const error = yield* Effect.flip(run([text], Csv.decodeString()))
        assert.deepStrictEqual([error.kind, error.record, error.line, error.column], ["Syntax", record, line, column])
      }
    }))

  it.effect("limits record size across chunks", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* run(["ab", "c", "\n"], Csv.decodeString({ maxRecordSize: 3 })), [["abc"]])
      const boundaryError = yield* Effect.flip(run(["ab", "c", "d\n"], Csv.decodeString({ maxRecordSize: 3 })))
      assert.deepStrictEqual([boundaryError.kind, boundaryError.record, boundaryError.line], ["RecordSize", 1, 1])
      const error = yield* Effect.flip(run("abc\nabcd\n".split(""), Csv.decodeString({ maxRecordSize: 3 })))
      assert.deepStrictEqual([error.kind, error.record, error.line], ["RecordSize", 2, 2])
      const large = "a".repeat(1_048_577)
      assert.strictEqual((yield* Effect.flip(run([large], Csv.decodeString()))).kind, "RecordSize")
      assert.deepStrictEqual(yield* run([large], Csv.decodeString({ maxRecordSize: Infinity })), [[large]])
    }))

  it.effect("decodes header records with fresh state per run", () =>
    Effect.gen(function*() {
      const channel = Csv.decodeString({ headers: true })
      assert.deepStrictEqual(yield* run(["a,__proto__\n1,2\n"], channel), [
        Object.fromEntries([["a", "1"], ["__proto__", "2"]])
      ])
      assert.deepStrictEqual(yield* run(["b\n3"], channel), [{ b: "3" }])
      assert.deepStrictEqual(yield* run([], channel), [])
      assert.deepStrictEqual(yield* run(["a,b\n"], channel), [])
      for (const [text, record] of [["a,a\n1,2", 1], ["a,b\n1,2\n3", 3]] as const) {
        const error = yield* Effect.flip(run([text], channel))
        assert.deepStrictEqual(
          [error.kind, error.record, Object.hasOwn(error, "column"), error.column],
          ["Header", record, true, undefined]
        )
      }
    }))

  it("rejects invalid options at construction", () => {
    for (const delimiter of ["", ";;", "\"", "\n", "\r"]) {
      assert.throws(() => Csv.decodeString({ delimiter }))
      assert.throws(() => Csv.encodeString({ delimiter }))
    }
    for (const escape of ["xx", ",", "\n"]) {
      assert.throws(() => Csv.decodeString({ escape }))
    }
    for (const nullMarker of ["a,b", "\"\"", "\n"]) {
      assert.throws(() => Csv.decodeString({ nullMarker }))
    }
    assert.throws(() => Csv.decodeString({ maxRecordSize: 0 }))
    assert.throws(() => Csv.encodeString({ headers: true }))
    const Tuple = Schema.Tuple([Schema.String])
    assert.throws(() => Csv.encodeSchemaString(Tuple)({ headers: true }))
    const Tags = Schema.Struct({ tags: Schema.Array(Schema.String) })
    assert.throws(() => Csv.decodeSchemaString(Tags)({ headers: true }), /column "tags".*not a string/)
    assert.throws(() => Csv.encodeSchemaString(Tags)(), /column "tags".*not a string/)
    const Count = Schema.Struct({ n: Schema.Number })
    assert.throws(
      () => Csv.decodeSchemaString(Count)({ headers: true, disableCodecs: true }),
      /column "n".*not a string/
    )
    const Lazy = Schema.suspend(() => Tags)
    assert.throws(() => Csv.encodeSchemaString(Lazy)({ columns: ["tags"] }), /column "tags".*not a string/)
    const Tagged = Schema.Union([
      Schema.Struct({ kind: Schema.Literal("one"), tags: Schema.String }),
      Schema.Struct({ kind: Schema.Literal("many"), tags: Schema.Array(Schema.String) })
    ])
    assert.throws(() => Csv.encodeSchemaString(Tagged)({ columns: ["kind", "tags"] }), /column "tags".*not a string/)
  })

  it.effect("encodes rows and header records", () =>
    Effect.gen(function*() {
      const rows = [[""], ["a,b", "c\"d", "e\nf", "g\rh"], ["", " x "]]
      const text = (yield* run(rows, Csv.encodeString())).join("")
      assert.strictEqual(text, "\"\"\r\n\"a,b\",\"c\"\"d\",\"e\nf\",\"g\rh\"\r\n, x \r\n")
      assert.deepStrictEqual(yield* run([text], Csv.decodeString()), rows)
      assert.deepStrictEqual(yield* run([["a;b", "c,d"]], Csv.encodeString({ delimiter: ";", newline: "\n" })), [
        "\"a;b\";c,d\n"
      ])
      for (const delimiter of ["]", "[", "^", "-", "\\"]) {
        assert.deepStrictEqual(yield* run([["a" + delimiter + "b", "c"]], Csv.encodeString({ delimiter })), [
          "\"a" + delimiter + "b\"" + delimiter + "c\r\n"
        ])
      }
      const records = [{ a: "1", b: "2", c: "ignored" }, { a: undefined }, {}]
      assert.strictEqual(
        (yield* run(records, Csv.encodeString({ columns: ["b", "a"], headers: true }))).join(""),
        "b,a\r\n2,1\r\n,\r\n,\r\n"
      )
    }))

  it.effect("decodes and encodes UTF-8 bytes", () =>
    Effect.gen(function*() {
      const bytes = new TextEncoder().encode("\"Zoë\",東京\r\n\"a,b\",é\r\n")
      const rows = yield* Stream.fromArray(Array.from(bytes, (byte) => Uint8Array.of(byte))).pipe(
        Stream.pipeThroughChannel(Csv.decode()),
        Stream.runCollect
      )
      assert.deepStrictEqual(rows, [["Zoë", "東京"], ["a,b", "é"]])
      const encoded = yield* Stream.fromArray(rows).pipe(Stream.pipeThroughChannel(Csv.encode()), Stream.runCollect)
      const decoder = new TextDecoder()
      assert.strictEqual(
        encoded.map((chunk) => decoder.decode(chunk, { stream: true })).join("") + decoder.decode(),
        "Zoë,東京\r\n\"a,b\",é\r\n"
      )
      const boms = new TextEncoder().encode("\uFEFF\uFEFFa\n")
      assert.deepStrictEqual(yield* run([boms.subarray(0, 2), boms.subarray(2, 4), boms.subarray(4)], Csv.decode()), [[
        "\uFEFFa"
      ]])
    }))

  it.effect("resumes from the position after any row", () =>
    Effect.gen(function*() {
      const encoder = new TextEncoder()
      const bytes = Uint8Array.of(
        ...encoder.encode("\uFEFFé,\"x\r\ny\rz\"\r\n\n"),
        0xFF,
        ...encoder.encode("\r東")
      )
      const rows: ReadonlyArray<Csv.PositionedRow> = [
        { cells: ["é", "x\r\ny\rz"], record: 1, line: 1, next: { offset: 16, record: 2, line: 4 } },
        { cells: [""], record: 2, line: 4, next: { offset: 17, record: 3, line: 5 } },
        { cells: ["\uFFFD"], record: 3, line: 5, next: { offset: 19, record: 4, line: 6 } },
        { cells: ["東"], record: 4, line: 6, next: { offset: 22, record: 5, line: 6 } }
      ]
      for (const ignoreEmptyLines of [false, true]) {
        const expected = ignoreEmptyLines ? rows.filter((row) => row.record !== 2) : rows
        for (let i = 0; i <= bytes.length; i++) {
          const input = [bytes.subarray(0, i), bytes.subarray(i)]
          assert.deepStrictEqual(yield* run(input, Csv.decodeWithPosition({ ignoreEmptyLines })), expected)
        }
        for (let i = 0; i < expected.length; i++) {
          const from = expected[i].next
          assert.deepStrictEqual(
            yield* run([bytes.subarray(from.offset)], Csv.decodeWithPosition({ ignoreEmptyLines, from })),
            expected.slice(i + 1)
          )
        }
      }
    }))

  it.effect("distinguishes nulls from empty strings before and after resuming", () =>
    Effect.gen(function*() {
      const bytes = new TextEncoder().encode("Zoë,,\"\"\r\nAna,\"\",")
      const rows = yield* run([bytes], Csv.decodeWithPosition({ nullMarker: "" }))
      assert.deepStrictEqual(rows, [
        { cells: ["Zoë", null, ""], record: 1, line: 1, next: { offset: 10, record: 2, line: 2 } },
        { cells: ["Ana", "", null], record: 2, line: 2, next: { offset: 17, record: 3, line: 2 } }
      ])
      const from = rows[0].next
      assert.deepStrictEqual(
        yield* run([bytes.subarray(from.offset)], Csv.decodeWithPosition({ from, nullMarker: "" })),
        [rows[1]]
      )
    }))

  it.effect("keeps a BOM character and error locations when resuming", () =>
    Effect.gen(function*() {
      const rows: Array<Csv.PositionedRow> = []
      const error = yield* Stream.make(new TextEncoder().encode("\uFEFFb\n\"c\"x")).pipe(
        Stream.pipeThroughChannel(Csv.decodeWithPosition({ from: { offset: 2, record: 2, line: 2 } })),
        Stream.runForEach((row) => Effect.sync(() => rows.push(row))),
        Effect.flip
      )
      assert.deepStrictEqual(rows, [
        { cells: ["\uFEFFb"], record: 2, line: 2, next: { offset: 7, record: 3, line: 3 } }
      ])
      assert.deepStrictEqual([error.kind, error.record, error.line], ["Syntax", 3, 3])
    }))

  it.effect("decodes schemas and rebases issue paths onto record numbers", () =>
    Effect.gen(function*() {
      const text = "Full Name,Age (years)\nAlice,32\n\nBob,oops\nCarol,x\n"
      const channel = Csv.decodeSchemaString(Person)
      const options = { headers: true, ignoreEmptyLines: true } as const
      assert.deepStrictEqual(yield* run(["Full Name,Age (years)\nAlice,32\n"], channel(options)), [
        { name: "Alice", age: 32 }
      ])
      const first = yield* Effect.flip(run([text], channel(options)))
      assert.instanceOf(first, Schema.SchemaError)
      assert.deepStrictEqual(issuePaths(first as Schema.SchemaError), [[4, "age"]])
      const all = yield* Effect.flip(run([text], channel(options, { errors: "all" })))
      assert.deepStrictEqual(issuePaths(all as Schema.SchemaError), [[4, "age"], [5, "age"]])
    }))

  it.effect("reports invalid records with their position without failing", () =>
    Effect.gen(function*() {
      const schema = Schema.Struct({ name: Schema.String, age: Schema.FiniteFromString })
      const describeRecord = ({ line, record, result }: Csv.RecordResult<typeof schema.Type>) => [
        record,
        line,
        Result.isSuccess(result)
          ? result.success
          : Schema.isSchemaError(result.failure)
          ? issuePaths(result.failure)
          : result.failure.message
      ]
      const encoder = new TextEncoder()
      const records = yield* Stream.fromArrays(
        [encoder.encode("name,age\nAlice,32\nBob\n\"Dan\n")],
        [encoder.encode("Smith\",42\nCarol,unknown\n")]
      ).pipe(
        Stream.pipeThroughChannel(Csv.decodeSchemaResult(schema)({ headers: true })),
        Stream.runCollect
      )
      assert.deepStrictEqual(records.map(describeRecord), [
        [2, 2, { name: "Alice", age: 32 }],
        [3, 3, "Expected 2 cells, got 1"],
        [4, 4, { name: "Dan\nSmith", age: 42 }],
        [5, 6, [["age"]]]
      ])

      const emitted: Array<unknown> = []
      const error = yield* Stream.make("name,age\nBob\nAlice,32\n\"Eve\"x,1\n").pipe(
        Stream.pipeThroughChannel(Csv.decodeSchemaStringResult(schema)({ headers: true })),
        Stream.runForEach((record) => Effect.sync(() => emitted.push(describeRecord(record)))),
        Effect.flip
      )
      assert.strictEqual(error.kind, "Syntax")
      assert.deepStrictEqual(emitted, [
        [2, 2, "Expected 2 cells, got 1"],
        [3, 3, { name: "Alice", age: 32 }]
      ])
    }))

  it.effect("encodes schemas with derived columns", () =>
    Effect.gen(function*() {
      const people = [{ name: "Alice", age: 32 }]
      assert.deepStrictEqual(yield* run(people, Csv.encodeSchemaString(Person)({ headers: true })), [
        "Full Name,Age (years)\r\n",
        "Alice,32\r\n"
      ])
      assert.deepStrictEqual(yield* run(people, Csv.encodeSchemaString(Person)()), ["Alice,32\r\n"])
      assert.deepStrictEqual(
        yield* run(people, Csv.encodeSchemaString(Person)({ columns: ["Age (years)"], headers: true })),
        ["Age (years)\r\n", "32\r\n"]
      )
      const Note = Schema.Struct({ name: Schema.String, note: Schema.optional(Schema.String) })
      assert.deepStrictEqual(yield* run([{ name: "A" }], Csv.encodeSchemaString(Note)()), ["A,\r\n"])
      const Positive = Schema.Struct({ n: Schema.NumberFromString.pipe(Schema.check(Schema.isGreaterThan(0))) })
      const error = yield* Effect.flip(run([{ n: 1 }, { n: -1 }], Csv.encodeSchemaString(Positive)()))
      assert.deepStrictEqual(issuePaths(error), [[2, "n"]])
    }))

  it.effect("converts non-string columns with the StringTree codec", () =>
    Effect.gen(function*() {
      const Entry = Schema.Struct({
        n: Schema.Number,
        b: Schema.Boolean,
        d: Schema.Date,
        score: Schema.optional(Schema.Number),
        note: Schema.String
      })
      const text = "n,b,d,score,note\r\n1,true,1970-01-01T00:00:00.000Z,,\r\n"
      const entries = yield* run([text], Csv.decodeSchemaString(Entry)({ headers: true }))
      assert.deepStrictEqual(entries, [{ n: 1, b: true, d: new Date(0), note: "" }])
      assert.strictEqual((yield* run(entries, Csv.encodeSchemaString(Entry)({ headers: true }))).join(""), text)
      const Lazy = Schema.suspend(() => Schema.Struct({ score: Schema.optional(Schema.Number) }))
      assert.deepStrictEqual(yield* run(["score\n\"\"\n"], Csv.decodeSchemaString(Lazy)({ headers: true })), [{}])
    }))

  it.effect("decodes empty header cells according to the selected union member", () =>
    Effect.gen(function*() {
      const Entry = Schema.Union([
        Schema.Struct({ kind: Schema.Literal("score"), cell: Schema.optional(Schema.Number) }),
        Schema.Struct({ kind: Schema.Literal("text"), cell: Schema.String })
      ])
      const text = "kind,cell\nscore,\nscore,12\ntext,\n"
      assert.deepStrictEqual(yield* run([text], Csv.decodeSchemaString(Entry)({ headers: true })), [
        { kind: "score" },
        { kind: "score", cell: 12 },
        { kind: "text", cell: "" }
      ])
    }))

  it.effect("omits empty union member cells before checking index signatures", () =>
    Effect.gen(function*() {
      const Score = Schema.StructWithRest(
        Schema.Struct({ kind: Schema.Literal("score"), cell: Schema.optionalKey(Schema.Number) }),
        [Schema.Record(Schema.TemplateLiteral(["cell", Schema.String]), Schema.Number)]
      )
      const Text = Schema.Struct({ kind: Schema.Literal("text"), cell: Schema.String })
      const Entry = Schema.Union([Score, Text], { mode: "oneOf" })
      const text = "kind,cell\nscore,\n"
      assert.deepStrictEqual(yield* run([text], Csv.decodeSchemaString(Entry)({ headers: true })), [
        { kind: "score" }
      ])
    }))

  it.effect("round trips tuple schemas by position", () =>
    Effect.gen(function*() {
      const TuplePerson = Schema.Tuple([Schema.String, Schema.NumberFromString]).pipe(
        Schema.decodeTo(Schema.Struct({ name: Schema.String, age: Schema.Number }), {
          decode: SchemaGetter.transform(([name, age]) => ({ name, age })),
          encode: SchemaGetter.transform(({ name, age }) => [name, age] as const)
        })
      )
      const text = yield* run([{ name: "Alice", age: 32 }], Csv.encodeSchemaString(TuplePerson)())
      assert.deepStrictEqual(text, ["Alice,32\r\n"])
      assert.deepStrictEqual(yield* run(text, Csv.decodeSchemaString(TuplePerson)()), [{ name: "Alice", age: 32 }])
    }))

  it.effect("emits completed records before decoding errors in the same chunk", () =>
    Effect.gen(function*() {
      const beforeError = Effect.fnUntraced(function*(
        text: string,
        channel: ReturnType<typeof Csv.decodeString<never>> = Csv.decodeString()
      ) {
        const values: Array<unknown> = []
        const error = yield* Stream.make(text).pipe(
          Stream.pipeThroughChannel(channel),
          Stream.runForEach((value) => Effect.sync(() => values.push(value))),
          Effect.flip
        )
        return [error.kind, values]
      })

      assert.deepStrictEqual(yield* beforeError("a,b\nc,d\n\"e\"x\n"), [
        "Syntax",
        [["a", "b"], ["c", "d"]]
      ])
      assert.deepStrictEqual(yield* beforeError("a,b\nc,d\ne\n\"f\"x\n", Csv.decodeString({ headers: true })), [
        "Header",
        [{ a: "c", b: "d" }]
      ])
      assert.deepStrictEqual(yield* beforeError("a,b\n\"c"), ["Syntax", [["a", "b"]]])
    }))

  it.effect("fails with upstream errors without flushing a partial record", () =>
    Effect.gen(function*() {
      const error = yield* Stream.make("\"unfinished").pipe(
        Stream.concat(Stream.fail("upstream")),
        Stream.pipeThroughChannel(Csv.decodeString<string>()),
        Stream.runCollect,
        Effect.flip
      )
      assert.strictEqual(error, "upstream")
    }))
})
