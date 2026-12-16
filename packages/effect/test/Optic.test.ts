import { Optic, Option, Result, Schema, SchemaIssue } from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

const addOne = (n: number) => n + 1

function getFailure<A>(result: Result.Result<A, SchemaIssue.Issue>): SchemaIssue.Issue {
  Assert.isFailure(result)
  return result.failure
}

function assertFailureMessage<A>(result: Result.Result<A, SchemaIssue.Issue>, message: string) {
  Assert.strictEquals(SchemaIssue.defaultFormatter(getFailure(result)), message)
}

function assertFailureIssue<A>(result: Result.Result<A, SchemaIssue.Issue>, issue: SchemaIssue.Issue) {
  Assert.strictEquals(getFailure(result), issue)
}

function assertPointerFailure<A>(
  result: Result.Result<A, SchemaIssue.Issue>,
  path: ReadonlyArray<PropertyKey>
): SchemaIssue.Issue {
  const failure = getFailure(result)
  Assert.isTrue(failure._tag === "Pointer")
  Assert.equals(failure.path, path)
  return failure.issue
}

function assertMissingKeyFailure<A>(result: Result.Result<A, SchemaIssue.Issue>, key: PropertyKey) {
  Assert.isTrue(assertPointerFailure(result, [key])._tag === "MissingKey")
}

describe("Optic", () => {
  it("replace should throw an error if the object has a non-Object constructor or null prototype", () => {
    {
      class A {
        readonly x: number
        constructor(x: number) {
          this.x = x
        }
      }
      const optic = Optic.id<A>().key("x")
      Assert.strictEquals(
        Assert.throws(() => optic.replace(2, new A(1)), Error).message,
        "Cannot clone object with non-Object constructor or null prototype"
      )
    }

    // null prototype is allowed
    {
      type S = { readonly a: number }
      const obj = Object.create(null)
      obj.a = 1
      const optic = Optic.id<S>().key("a")
      Assert.equals(optic.replace(2, obj), { a: 2 })
    }
  })

  it("preserves __proto__ as an own property", () => {
    const value = { polluted: true }
    const optics: ReadonlyArray<readonly [Optic.Optional<any, any>, object]> = [
      [Optic.id<Record<string, unknown>>().key("__proto__"), {}],
      [Optic.id<Record<string, unknown>>().optionalKey("__proto__"), {}],
      [Optic.id<Record<string, unknown>>().at("__proto__"), { ["__proto__"]: 0 }]
    ]

    for (const [optic, source] of optics) {
      const out = optic.replace(value, source)
      Assert.strictEquals(Object.getPrototypeOf(out), Object.prototype)
      Assert.isTrue(Object.hasOwn(out, "__proto__"))
      Assert.strictEquals(out["__proto__"], value)
    }
  })

  it("id", () => {
    const iso = Optic.id<number>()

    Assert.strictEquals(iso.get(1), 1)
    Assert.strictEquals(iso.set(1), 1)
    Assert.strictEquals(iso.modify(addOne)(1), 2)
  })

  describe("standalone functions", () => {
    const lens = Optic.id<{ readonly value: number }>().key("value")
    const optional = Optic.id<Record<string, number>>().at("value")
    const prism = Optic.some<number>()
    const traversal = Optic.id<ReadonlyArray<number>>().forEach((item) => item)

    it("supports data-first usage", () => {
      Assert.strictEquals(Optic.get({ value: 1 }, lens), 1)
      Assert.success(Optic.getResult({ value: 1 }, optional), 1)
      Assert.some(Optic.set(1, prism), 1)
      Assert.equals(Optic.replace({ value: 1 }, lens, 2), { value: 2 })
      Assert.success(Optic.replaceResult({ value: 1 }, optional, 2), { value: 2 })
      Assert.equals(Optic.modify({ value: 1 }, lens, addOne), { value: 2 })
      Assert.equals(Optic.getAll([1, 2, 3], traversal), [1, 2, 3])
      Assert.equals(Optic.modifyAll([1, 2, 3], traversal, addOne), [2, 3, 4])
    })

    it("supports data-last usage", () => {
      Assert.strictEquals(Optic.get(lens)({ value: 1 }), 1)
      Assert.success(Optic.getResult(optional)({ value: 1 }), 1)
      Assert.some(Optic.set(prism)(1), 1)
      Assert.equals(Optic.replace(lens, 2)({ value: 1 }), { value: 2 })
      Assert.success(Optic.replaceResult(optional, 2)({ value: 1 }), { value: 2 })
      Assert.equals(Optic.modify(lens, addOne)({ value: 1 }), { value: 2 })
      Assert.equals(Optic.getAll(traversal)([1, 2, 3]), [1, 2, 3])
      Assert.equals(Optic.modifyAll(traversal, addOne)([1, 2, 3]), [2, 3, 4])
    })
  })

  describe("compose", () => {
    it("sets through composed isos without reading a source", () => {
      const value = Optic.makeIso<{ readonly value: number }, number>(
        (s) => s.value,
        (value) => ({ value })
      )
      const text = Optic.makeIso<number, string>(
        String,
        Number
      )
      const optic = value.compose(text)

      Assert.equals(optic.set("2"), { value: 2 })
      Assert.equals(optic.replace("2", { value: 1 }), { value: 2 })
    })

    it("sets through composed prisms without reading a source", () => {
      const value = Optic.makePrism<{ readonly value: number }, number>(
        (s) => Result.succeed(s.value),
        (value) => ({ value })
      )
      const text = Optic.makePrism<number, string>(
        (n) => Result.succeed(String(n)),
        Number
      )
      const optic = value.compose(text)

      Assert.equals(optic.set("2"), { value: 2 })
    })

    it("preserves capabilities and behavior across every optic kind", () => {
      const optics = {
        Iso: Optic.makeIso<number, number>((n) => n, (n) => n),
        Lens: Optic.makeLens<number, number>((n) => n, (n) => n),
        Prism: Optic.makePrism<number, number>(Result.succeed, (n) => n),
        Optional: Optic.makeOptional<number, number>(Result.succeed, (n) => Result.succeed(n))
      } as const
      const expected = {
        Iso: { Iso: "Iso", Lens: "Lens", Prism: "Prism", Optional: "Optional" },
        Lens: { Iso: "Lens", Lens: "Lens", Prism: "Optional", Optional: "Optional" },
        Prism: { Iso: "Prism", Lens: "Optional", Prism: "Prism", Optional: "Optional" },
        Optional: { Iso: "Optional", Lens: "Optional", Prism: "Optional", Optional: "Optional" }
      } as const

      for (const left of Object.keys(optics) as Array<keyof typeof optics>) {
        for (const right of Object.keys(optics) as Array<keyof typeof optics>) {
          const optic: any = optics[left].compose(optics[right] as any)
          const kind = expected[left][right]

          Assert.strictEquals("get" in optic, kind === "Iso" || kind === "Lens")
          Assert.strictEquals("set" in optic, kind === "Iso" || kind === "Prism")
          Assert.success(optic.getResult(1), 1)
          Assert.success(optic.replaceResult(2, 1), 2)
        }
      }
    })

    it("preserves optional setter failures", () => {
      const issue = new SchemaIssue.InvalidValue({ message: "cannot replace" })
      const optic = Optic.makeOptional<number, number>(
        Result.succeed,
        () => Result.fail(issue)
      ).compose(Optic.makeIso<number, number>((n) => n, (n) => n))

      assertFailureIssue(optic.replaceResult(2, 1), issue)
      Assert.strictEquals(optic.replace(2, 1), 1)
      Assert.strictEquals(optic.modify(addOne)(1), 1)
    })

    it("composes identity in both directions", () => {
      const value = Optic.makeIso<number, string>(String, Number)
      const left = Optic.id<number>().compose(value)
      const right = value.compose(Optic.id<string>())
      const identity = Optic.id<number>().compose(Optic.id<number>())

      Assert.strictEquals(left.get(1), "1")
      Assert.strictEquals(right.get(1), "1")
      Assert.strictEquals(left.set("2"), 2)
      Assert.strictEquals(right.set("2"), 2)
      Assert.strictEquals(identity.get(1), 1)
      Assert.strictEquals(identity.set(2), 2)
    })

    it("is independent of composition grouping", () => {
      const wrapped = Optic.makeIso<{ readonly value: number }, number>(
        (s) => s.value,
        (value) => ({ value })
      )
      const text = Optic.makeIso<number, string>(String, Number)
      const chars = Optic.makeIso<string, ReadonlyArray<string>>(
        (s) => [...s],
        (chars) => chars.join("")
      )
      const left = wrapped.compose(text).compose(chars)
      const right = wrapped.compose(text.compose(chars))

      Assert.equals(left.get({ value: 12 }), ["1", "2"])
      Assert.equals(right.get({ value: 12 }), ["1", "2"])
      Assert.equals(left.set(["3", "4"]), { value: 34 })
      Assert.equals(right.set(["3", "4"]), { value: 34 })
    })
  })

  describe("key", () => {
    describe("Struct", () => {
      it("required key", () => {
        type S = { readonly a: number }
        const optic = Optic.id<S>().key("a")

        Assert.strictEquals(optic.get({ a: 1 }), 1)
        Assert.equals(optic.replace(2, { a: 1 }), { a: 2 })
        Assert.equals(optic.modify(addOne)({ a: 1 }), { a: 2 })
      })

      it("nested required keys", () => {
        type S = {
          readonly a: {
            readonly b: number
          }
        }
        const optic = Optic.id<S>().key("a").key("b")

        Assert.strictEquals(optic.get({ a: { b: 1 } }), 1)
        Assert.equals(optic.replace(2, { a: { b: 1 } }), { a: { b: 2 } })
        Assert.equals(optic.modify(addOne)({ a: { b: 1 } }), { a: { b: 2 } })
      })

      it("optional key (with undefined)", () => {
        type S = { readonly a?: number | undefined }
        const optic = Optic.id<S>().key("a")
        const f = (n: number | undefined) => n !== undefined ? n + 1 : undefined

        Assert.strictEquals(optic.get({ a: 1 }), 1)
        Assert.isUndefined(optic.get({}))
        Assert.isUndefined(optic.get({ a: undefined }))
        Assert.equals(optic.replace(2, { a: 1 }), { a: 2 })
        Assert.equals(optic.replace(2, {}), { a: 2 })
        Assert.equals(optic.replace(2, { a: undefined }), { a: 2 })
        Assert.equals(optic.replace(undefined, { a: 1 }), { a: undefined })
        Assert.equals(optic.replace(undefined, {}), { a: undefined })
        Assert.equals(optic.modify(f)({ a: 1 }), { a: 2 })
        Assert.equals(optic.modify(f)({}), { a: undefined })
        Assert.equals(optic.modify(f)({ a: undefined }), { a: undefined })
      })
    })

    describe("Tuple", () => {
      it("required element", () => {
        type S = readonly [number]
        const optic = Optic.id<S>().key(0)

        Assert.strictEquals(optic.get([1]), 1)
        Assert.equals(optic.replace(2, [1]), [2])
        Assert.equals(optic.modify(addOne)([1]), [2])
      })

      it("nested required element", () => {
        type S = readonly [string, readonly [number]]
        const optic = Optic.id<S>().key(1).key(0)

        Assert.strictEquals(optic.get(["a", [1]]), 1)
        Assert.equals(optic.replace(2, ["a", [1]]), ["a", [2]])
        Assert.equals(optic.modify(addOne)(["a", [1]]), ["a", [2]])
      })

      it("optional element (with undefined)", () => {
        type S = readonly [number, (number | undefined)?]
        const optic = Optic.id<S>().key(1)
        const f = (n: number | undefined) => n !== undefined ? n + 1 : undefined

        Assert.strictEquals(optic.get([1, 2]), 2)
        Assert.isUndefined(optic.get([1]))
        Assert.isUndefined(optic.get([1, undefined]))
        Assert.equals(optic.replace(2, [1, 2]), [1, 2])
        Assert.equals(optic.replace(2, [1]), [1, 2])
        Assert.equals(optic.replace(2, [1, undefined]), [1, 2])
        Assert.equals(optic.replace(undefined, [1, 2]), [1, undefined])
        Assert.equals(optic.replace(undefined, [1]), [1, undefined])
        Assert.equals(optic.modify(f)([1, 2]), [1, 3])
        Assert.equals(optic.modify(f)([1]), [1, undefined])
        Assert.equals(optic.modify(f)([1, undefined]), [1, undefined])
      })
    })

    it("Mixed structs and tuples", () => {
      type S = {
        readonly a: readonly [number]
      }
      const optic = Optic.id<S>().key("a").key(0)

      Assert.strictEquals(optic.get({ a: [1] }), 1)
      Assert.equals(optic.replace(2, { a: [1] }), { a: [2] })
      Assert.equals(optic.modify(addOne)({ a: [1] }), { a: [2] })
    })
  })

  describe("optionalKey", () => {
    describe("Struct", () => {
      it("exact optional key (without undefined)", () => {
        type S = { readonly a?: number }
        const optic = Optic.id<S>().optionalKey("a")
        const f = (n: number | undefined) => n !== undefined ? n + 1 : undefined

        Assert.strictEquals(optic.get({ a: 1 }), 1)
        Assert.isUndefined(optic.get({}))
        Assert.equals(optic.replace(2, { a: 1 }), { a: 2 })
        Assert.equals(optic.replace(2, {}), { a: 2 })
        Assert.equals(optic.replace(undefined, { a: 1 }), {})
        Assert.equals(optic.replace(undefined, {}), {})
        Assert.equals(optic.modify(f)({ a: 1 }), { a: 2 })
        Assert.equals(optic.modify(f)({}), {})
      })
    })

    it("Record", () => {
      type S = { [x: string]: number }
      const optic = Optic.id<S>().optionalKey("a")
      const f = (n: number | undefined) => n !== undefined ? n + 1 : undefined

      Assert.strictEquals(optic.get({ a: 1, b: 2 }), 1)
      Assert.isUndefined(optic.get({ b: 2 }))
      Assert.equals(optic.replace(2, { a: 1, b: 2 }), { a: 2, b: 2 })
      Assert.equals(optic.replace(2, { b: 2 }), { a: 2, b: 2 })
      Assert.equals(optic.replace(undefined, { a: 1 }), {})
      Assert.equals(optic.replace(undefined, { b: 2 }), { b: 2 })
      Assert.equals(optic.modify(f)({ a: 1 }), { a: 2 })
      Assert.equals(optic.modify(f)({ b: 2 }), { b: 2 })
    })

    describe("Tuple", () => {
      it("exact optional element (without undefined)", () => {
        type S = readonly [number, number?]
        const optic = Optic.id<S>().optionalKey(1)
        const f = (n: number | undefined) => n !== undefined ? n + 1 : undefined

        Assert.strictEquals(optic.get([1, 2]), 2)
        Assert.isUndefined(optic.get([1]))
        Assert.equals(optic.replace(3, [1, 2]), [1, 3])
        Assert.equals(optic.replace(3, [1]), [1, 3])
        Assert.equals(optic.replace(undefined, [1, 2]), [1])
        Assert.equals(optic.replace(undefined, [1]), [1])
        Assert.equals(optic.modify(f)([1, 2]), [1, 3])
        Assert.equals(optic.modify(f)([1]), [1])
      })

      it("string index", () => {
        type S = readonly [number, number?, number?]
        const optic = Optic.id<S>().optionalKey("1")

        Assert.equals(optic.replace(undefined, [1, 2, 3]), [1, 3])
      })
    })

    it("Array", () => {
      type S = ReadonlyArray<number>
      const optic = Optic.id<S>().optionalKey(1)
      const f = (n: number | undefined) => n !== undefined ? n + 1 : undefined

      Assert.strictEquals(optic.get([1, 2, 3]), 2)
      Assert.isUndefined(optic.get([1]))
      Assert.equals(optic.replace(4, [1, 2, 3]), [1, 4, 3])
      Assert.equals(optic.replace(4, [1]), [1, 4])
      Assert.equals(optic.replace(undefined, [1, 2]), [1])
      Assert.equals(optic.replace(undefined, [1, 2, 3]), [1, 3])
      Assert.equals(optic.replace(undefined, [1]), [1])
      Assert.equals(optic.modify(f)([1, 2]), [1, 3])
      Assert.equals(optic.modify(f)([1, 2, 4]), [1, 3, 4])
      Assert.equals(optic.modify(f)([1]), [1])
    })
  })

  describe("check", () => {
    it("single check", () => {
      type S = number
      const optic = Optic.id<S>().check(Schema.isGreaterThan(0))
      Assert.success(optic.getResult(1), 1)
      assertFailureMessage(optic.getResult(0), `Expected a value greater than 0`)
      Assert.strictEquals(optic.set(1), 1)
      Assert.strictEquals(optic.set(0), 0)
      Assert.equals(optic.modify(addOne)(1), 2)
      Assert.equals(optic.modify(addOne)(0), 0)
    })

    it("multiple checks", () => {
      type S = number
      const optic = Optic.id<S>().check(Schema.isInt(), Schema.isGreaterThan(0))
      Assert.success(optic.getResult(1), 1)
      assertFailureMessage(optic.getResult(0), `Expected a value greater than 0`)
      assertFailureMessage(optic.getResult(1.1), `Expected an integer`)
      assertFailureMessage(
        optic.getResult(-1.1),
        `Expected an integer
Expected a value greater than 0`
      )
      Assert.equals(optic.modify(addOne)(1), 2)
      Assert.equals(optic.modify(addOne)(0), 0)
      Assert.equals(optic.modify(addOne)(1.1), 1.1)
      Assert.equals(optic.modify(addOne)(-1.1), -1.1)
    })

    it("combines checks across successive calls", () => {
      const optic = Optic.id<number>()
        .check(Schema.isInt())
        .check(Schema.isGreaterThan(0))

      assertFailureMessage(
        optic.getResult(-1.1),
        `Expected an integer
Expected a value greater than 0`
      )
    })
  })

  it("refine", () => {
    type B = { readonly _tag: "b"; readonly b: number }
    type S = { readonly _tag: "a"; readonly a: string } | B
    const optic = Optic.id<S>().refine(
      (s: S): s is B => s._tag === "b",
      { expected: `"b" tag` }
    ).key("b")

    Assert.success(optic.getResult({ _tag: "b", b: 1 }), 1)
    assertFailureMessage(optic.getResult({ _tag: "a", a: "value" }), `Expected "b" tag`)
    Assert.equals(optic.modify(addOne)({ _tag: "a", a: "value" }), { _tag: "a", a: "value" })
    Assert.equals(optic.modify(addOne)({ _tag: "b", b: 1 }), { _tag: "b", b: 2 })
  })

  it("tag", () => {
    type S = { readonly _tag: "a"; readonly a: string } | { readonly _tag: "b"; readonly b: number }
    const optic = Optic.id<S>().tag("b").key("b")

    Assert.success(optic.getResult({ _tag: "b", b: 1 }), 1)
    assertFailureMessage(optic.getResult({ _tag: "a", a: "value" }), `Expected "b" tag`)
    Assert.equals(optic.modify(addOne)({ _tag: "a", a: "value" }), { _tag: "a", a: "value" })
    Assert.equals(optic.modify(addOne)({ _tag: "b", b: 1 }), { _tag: "b", b: 2 })
  })

  describe("at", () => {
    it("Record", () => {
      type S = { [x: string]: number }
      const optic = Optic.id<S>().at("a")

      Assert.success(optic.getResult({ a: 1, b: 2 }), 1)
      assertMissingKeyFailure(optic.getResult({ b: 2 }), "a")
      Assert.success(optic.replaceResult(2, { a: 1, b: 2 }), { a: 2, b: 2 })
      assertMissingKeyFailure(optic.replaceResult(2, { b: 2 }), "a")
      Assert.equals(optic.replace(2, { a: 1, b: 2 }), { a: 2, b: 2 })
      Assert.equals(optic.replace(2, { b: 2 }), { b: 2 })
    })

    it("Array", () => {
      type S = ReadonlyArray<number>
      const optic = Optic.id<S>().at(0)

      Assert.success(optic.getResult([1, 2]), 1)
      assertMissingKeyFailure(optic.getResult([]), 0)
      Assert.success(optic.replaceResult(3, [1, 2]), [3, 2])
      assertMissingKeyFailure(optic.replaceResult(2, []), 0)
      Assert.equals(optic.replace(3, [1, 2]), [3, 2])
      Assert.equals(optic.replace(2, []), [])
    })
  })

  it("key & check", () => {
    type S = { readonly a: number }
    const optic = Optic.id<S>().key("a").check(Schema.isGreaterThan(0))
    Assert.success(optic.getResult({ a: 1 }), 1)
    assertFailureMessage(optic.getResult({ a: 0 }), `Expected a value greater than 0`)
    Assert.success(optic.replaceResult(2, { a: 1 }), { a: 2 })
    assertFailureMessage(optic.replaceResult(2, { a: 0 }), `Expected a value greater than 0`)
    Assert.equals(optic.replace(2, { a: 1 }), { a: 2 })
    Assert.equals(optic.replace(2, { a: 0 }), { a: 0 })
  })

  describe("pick", () => {
    it("Struct", () => {
      type S = { readonly a: string; readonly b: number; readonly c: boolean }
      const optic = Optic.id<S>().pick(["a", "c"])

      Assert.equals(optic.replace({ a: "a2", c: false }, { a: "a", b: 1, c: true }), { a: "a2", b: 1, c: false })
    })

    it("deletes optional fields omitted from the replacement", () => {
      type S = { readonly a?: string; readonly b: number }
      const optic = Optic.id<S>().pick(["a"])

      Assert.equals(optic.replace({}, { a: "a", b: 1 }), { b: 1 })
    })
  })

  describe("omit", () => {
    it("Struct", () => {
      type S = { readonly a: string; readonly b: number; readonly c: boolean }
      const optic = Optic.id<S>().omit(["b"])

      Assert.equals(optic.replace({ a: "a2", c: false }, { a: "a", b: 1, c: true }), { a: "a2", b: 1, c: false })
    })

    it("deletes optional fields omitted from the replacement", () => {
      type S = { readonly a?: string; readonly b: number }
      const optic = Optic.id<S>().omit(["b"])

      Assert.equals(optic.replace({}, { a: "a", b: 1 }), { b: 1 })
    })
  })

  describe("forEach", () => {
    it("Array", () => {
      type Post = { title: string; likes: number }
      type S = { user: { posts: ReadonlyArray<Post> } }

      const _like = Optic.id<S>().key("user").key("posts").forEach((post) =>
        post.key("likes").check(Schema.isGreaterThan(0))
      )

      const addLike = _like.modify((likes) => likes.map((l) => l + 1))

      Assert.equals(
        addLike({ user: { posts: [{ title: "a", likes: 0 }, { title: "b", likes: 1 }, { title: "c", likes: 0 }] } }),
        {
          user: { posts: [{ title: "a", likes: 0 }, { title: "b", likes: 2 }, { title: "c", likes: 0 }] }
        }
      )
    })

    it("Record", () => {
      const optic = Optic.entries<number>().forEach((entry) => entry.key(1).check(Schema.isGreaterThan(0)))

      Assert.equals(
        optic.modify((entries) => entries.map((value) => value + 1))({ a: 0, b: 1, c: 0 }),
        { a: 0, b: 2, c: 0 }
      )
    })

    it("fails when the replacement count does not match", () => {
      const optic = Optic.id<ReadonlyArray<number>>().forEach((element) => element)

      assertFailureMessage(
        optic.replaceResult([2], [1, 2]),
        "each: replacement length mismatch: 1 !== 2"
      )
    })

    it("fails when an inner setter fails", () => {
      const issue = new SchemaIssue.InvalidValue({ message: "cannot replace" })
      const optic = Optic.id<ReadonlyArray<number>>().forEach(() =>
        Optic.makeOptional<number, number>(
          Result.succeed,
          () => Result.fail(issue)
        )
      )

      Assert.strictEquals(assertPointerFailure(optic.replaceResult([2], [1]), [0]), issue)
    })
  })

  describe("modifyAll", () => {
    it("Array", () => {
      type Post = { title: string; likes: number }
      type S = { user: { posts: ReadonlyArray<Post> } }

      const _like = Optic.id<S>().key("user").key("posts").forEach((post) =>
        post.key("likes").check(Schema.isGreaterThan(0))
      )

      const addLike = _like.modifyAll((like) => like + 1)

      Assert.equals(
        addLike({ user: { posts: [{ title: "a", likes: 0 }, { title: "b", likes: 1 }, { title: "c", likes: 0 }] } }),
        {
          user: { posts: [{ title: "a", likes: 0 }, { title: "b", likes: 2 }, { title: "c", likes: 0 }] }
        }
      )
    })

    it("returns the original source when the traversal fails", () => {
      type S = { readonly values?: ReadonlyArray<number> }
      const issue = new SchemaIssue.InvalidValue({ message: "missing values" })
      const optic: Optic.Traversal<S, number> = Optic.makeOptional(
        (s) => s.values === undefined ? Result.fail(issue) : Result.succeed(s.values),
        (values, s) => s.values === undefined ? Result.fail(issue) : Result.succeed({ ...s, values })
      )
      const source: S = {}

      Assert.strictEquals(optic.modifyAll(addOne)(source), source)
    })
  })

  it("notUndefined", () => {
    const optic = Optic.id<number | undefined>().notUndefined()
    Assert.success(optic.getResult(1), 1)
    assertFailureMessage(optic.getResult(undefined), "Expected a value other than `undefined`")

    Assert.equals(optic.replace(2, undefined), 2)
    Assert.equals(optic.replace(2, 1), 2)
  })

  it("getAll", () => {
    type S = {
      readonly a: ReadonlyArray<number>
    }
    const optic = Optic.id<S>().key("a").forEach((a) => a.check(Schema.isGreaterThan(0)))
    const getAll = Optic.getAll(optic)
    Assert.equals(getAll({ a: [1, 2, 3] }), [1, 2, 3])
    Assert.equals(getAll({ a: [1, -2, 3] }), [1, 3])
  })

  it("getAll returns an empty array when the traversal fails", () => {
    const focusIssue = new SchemaIssue.InvalidValue({ message: "cannot focus" })
    const replaceIssue = new SchemaIssue.InvalidValue({ message: "cannot replace" })
    const optic: Optic.Traversal<number, number> = Optic.makeOptional<number, ReadonlyArray<number>>(
      () => Result.fail(focusIssue),
      () => Result.fail(replaceIssue)
    )

    Assert.equals(Optic.getAll(optic)(1), [])
  })

  it("replace copies only objects and arrays along the focused path", () => {
    type Task = { id: number; done: boolean; title: string }
    type Project = { id: number; name: string; tasks: Array<Task> }
    type State = { user: { id: string; name: string }; settings: { theme: "light" | "dark" }; projects: Array<Project> }

    const s1: State = {
      user: { id: "u1", name: "Ada" },
      settings: { theme: "light" },
      projects: [
        { id: 1, name: "Alpha", tasks: [{ id: 1, done: false, title: "T1" }] },
        { id: 2, name: "Beta", tasks: [{ id: 2, done: false, title: "T2" }] }
      ]
    }

    // build an optic to projects[1].tasks[0].done
    const _done = Optic.id<State>()
      .key("projects").key(1)
      .key("tasks").key(0)
      .key("done")

    // Real update -> copy only the path
    const s2 = _done.replace(true, s1)
    Assert.isTrue(s2 !== s1, "root should change on real update")
    Assert.isTrue(s2.user === s1.user, "unrelated branch reused")
    Assert.isTrue(s2.settings === s1.settings, "unrelated branch reused")
    Assert.isTrue(s2.projects !== s1.projects, "parent array on the path should be new")
    Assert.isTrue(s2.projects[0] === s1.projects[0], "sibling project reused")
    Assert.isTrue(s2.projects[1] !== s1.projects[1], "changed project replaced")
    Assert.isTrue(s2.projects[1].tasks !== s1.projects[1].tasks, "parent array of changed element should be new")
    Assert.isTrue(s2.projects[1].tasks[0] !== s1.projects[1].tasks[0], "changed task replaced")
    Assert.isTrue(s2.projects[1].tasks[0].done === true, "value updated")
  })

  it("fromChecks", () => {
    const optic = Optic.id<number>().compose(Optic.fromChecks(Schema.isGreaterThan(0), Schema.isInt()))
    Assert.success(optic.getResult(1), 1)
    assertFailureMessage(optic.getResult(0), `Expected a value greater than 0`)
    assertFailureMessage(optic.getResult(1.1), `Expected an integer`)
  })

  describe("Option", () => {
    it("some", () => {
      const optic = Optic.id<Option.Option<number>>().compose(Optic.some())
      Assert.success(optic.getResult(Option.some(1)), 1)
      assertFailureMessage(optic.getResult(Option.none()), `Expected a Some value`)
      Assert.some(optic.set(2), 2)
    })

    it("none", () => {
      const optic = Optic.id<Option.Option<number>>().compose(Optic.none())
      Assert.success(optic.getResult(Option.none()), undefined)
      assertFailureMessage(optic.getResult(Option.some(1)), `Expected a None value`)
      Assert.isNone(optic.set(undefined))
    })
  })

  describe("Result", () => {
    it("success", () => {
      const optic = Optic.id<Result.Result<number, string>>().compose(Optic.success())
      Assert.success(optic.getResult(Result.succeed(1)), 1)
      assertFailureMessage(optic.getResult(Result.fail("error")), `Expected a Result.Success value`)
      Assert.success(optic.set(2), 2)
    })

    it("failure", () => {
      const optic = Optic.id<Result.Result<number, string>>().compose(Optic.failure())
      Assert.success(optic.getResult(Result.fail("error")), "error")
      assertFailureMessage(optic.getResult(Result.succeed(1)), `Expected a Result.Failure value`)
      Assert.failure(optic.set("new error"), "new error")
    })
  })
})
