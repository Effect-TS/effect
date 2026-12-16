import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import { Assert } from "effect/testing"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "vitest"

// Runs a command without blocking the Vitest worker, so concurrent sibling
// tests are not held up (and timed out) while it runs.
const run = (command: string, args: ReadonlyArray<string>, cwd: string) =>
  new Promise<{ readonly status: number | null; readonly stdout: string; readonly stderr: string }>(
    (resolve, reject) => {
      const child = spawn(command, args, { cwd })
      let stdout = ""
      let stderr = ""
      child.stdout.setEncoding("utf8").on("data", (data) => stdout += data)
      child.stderr.setEncoding("utf8").on("data", (data) => stderr += data)
      child.on("error", reject)
      child.on("close", (status) => resolve({ status, stdout, stderr }))
    }
  )

describe("Data", () => {
  describe("Class", () => {
    class Person extends Data.Class<{ readonly name: string; readonly age: number }> {}

    it("compares instances structurally", () => {
      const a = new Person({ name: "Bob", age: 25 })
      Assert.isTrue(Equal.equals(a, new Person({ name: "Bob", age: 25 })))
      Assert.isFalse(Equal.equals(a, new Person({ name: "Bob", age: 26 })))
    })

    it("supports .pipe()", () => {
      const p = new Person({ name: "C", age: 1 })
      const result = p.pipe((x) => x.name)
      Assert.strictEquals(result, "C")
    })

    it("allows classes without fields to be constructed without args", () => {
      class Empty extends Data.Class {}
      const e = new Empty()
      Assert.ok(e instanceof Empty)
    })

    it("copies own enumerable string and symbol keys only, as enumerable fields", () => {
      const sym = Symbol("sym")
      const args: any = { name: "E", age: 3, [sym]: "value" }
      Object.defineProperty(args, "hidden", { value: 1, enumerable: false })
      const p: any = new Person(args)
      Assert.strictEquals(p.name, "E")
      Assert.strictEquals(p.age, 3)
      Assert.strictEquals(p[sym], "value")
      Assert.equals(Object.keys(p), ["name", "age"])
      Assert.equals(Reflect.ownKeys(p), ["name", "age", sym])
    })

    it("keeps the class prototype when args has an own __proto__ key", () => {
      const args = JSON.parse(`{"name":"F","age":4,"__proto__":{"polluted":true}}`)
      const p = new Person(args)
      Assert.strictEquals(Object.getPrototypeOf(p), Person.prototype)
      Assert.strictEquals(Object.getOwnPropertyDescriptor(p, "__proto__")?.value, args.__proto__)
      Assert.strictEquals(p.name, "F")
    })
  })

  describe("TaggedClass", () => {
    class Foo extends Data.TaggedClass("Foo")<{ readonly value: number }> {}

    it("sets _tag to the provided tag and assigns fields", () => {
      const f = new Foo({ value: 42 })
      Assert.strictEquals(f._tag, "Foo")
      Assert.strictEquals(f.value, 42)
    })

    it("compares instances structurally, including _tag", () => {
      class Bar extends Data.TaggedClass("Bar")<{ readonly value: number }> {}
      const a = new Foo({ value: 1 })
      Assert.isTrue(Equal.equals(a, new Foo({ value: 1 })))
      Assert.isFalse(Equal.equals(a, new Bar({ value: 1 })))
    })

    it("allows tagged classes without fields to be constructed without args", () => {
      class Empty extends Data.TaggedClass("Empty") {}
      const e = new Empty()
      Assert.strictEquals(e._tag, "Empty")
    })

    it("supports .pipe()", () => {
      const f = new Foo({ value: 10 })
      const result = f.pipe((x) => x._tag)
      Assert.strictEquals(result, "Foo")
    })
  })

  describe("taggedEnum", () => {
    type Shape = Data.TaggedEnum<{
      Circle: { readonly radius: number }
      Rect: { readonly width: number; readonly height: number }
    }>
    const Shape = Data.taggedEnum<Shape>()

    it("constructors create tagged variants", () => {
      Assert.equals(Shape.Circle({ radius: 5 }), { _tag: "Circle", radius: 5 })
      Assert.equals(Shape.Rect({ width: 3, height: 4 }), { _tag: "Rect", width: 3, height: 4 })
    })

    it("$is only accepts values with the named tag", () => {
      const isCircle = Shape.$is("Circle")
      Assert.isTrue(isCircle(Shape.Circle({ radius: 1 })))
      Assert.isFalse(isCircle(Shape.Rect({ width: 1, height: 1 })))
      Assert.isFalse(isCircle(null))
      Assert.isFalse(isCircle(undefined))
      Assert.isFalse(isCircle("string"))
      Assert.isFalse(isCircle({}))
    })

    it("$match dispatches on _tag, data-last and data-first", () => {
      const cases = {
        Circle: ({ radius }: { readonly radius: number }) => radius * 2,
        Rect: ({ width, height }: { readonly width: number; readonly height: number }) => width * height
      }
      const measure = Shape.$match(cases)
      Assert.strictEquals(measure(Shape.Circle({ radius: 5 })), 10)
      Assert.strictEquals(measure(Shape.Rect({ width: 3, height: 4 })), 12)
      Assert.strictEquals(Shape.$match(Shape.Circle({ radius: 1 }), cases), 2)
      Assert.strictEquals(Shape.$match(Shape.Rect({ width: 2, height: 5 }), cases), 10)
    })

    it("constructs and matches variants without fields", () => {
      type Option = Data.TaggedEnum<{
        None: {}
        Some: { readonly value: number }
      }>
      const Option = Data.taggedEnum<Option>()
      const show = Option.$match({
        None: () => "none",
        Some: ({ value }) => `some(${value})`
      })
      Assert.strictEquals(Option.None()._tag, "None")
      Assert.strictEquals(show(Option.None()), "none")
      Assert.strictEquals(show(Option.Some({ value: 42 })), "some(42)")
    })

    it("declarations reference the named constructor types", async () => {
      const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
      const directory = mkdtempSync(join(packageRoot, "test", ".taggedEnum-declarations-"))
      try {
        writeFileSync(
          join(directory, "fixture.ts"),
          `import * as Data from "effect/Data"

export type Plain = Data.TaggedEnum<{
  CaseA: { readonly name: string; readonly count: number; readonly active: boolean }
  CaseB: { readonly message: string; readonly retry: boolean }
}>
export const Plain = Data.taggedEnum<Plain>()

export type TE<T> = Data.TaggedEnum<{
  A: { a: T }
  B: { b?: T }
}>
export interface TEDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: TE<this["A"]>
}
export const TE = Data.taggedEnum<TEDefinition>()
`
        )
        writeFileSync(
          join(directory, "tsconfig.json"),
          JSON.stringify({
            extends: join(packageRoot, "../../tsconfig.base.json"),
            compilerOptions: {
              composite: false,
              incremental: false,
              declaration: true,
              declarationMap: false,
              emitDeclarationOnly: true,
              // Only the emitted declarations are under test; skipping the
              // whole-program check makes the compile roughly 4x faster.
              noCheck: true,
              sourceMap: false,
              rootDir: packageRoot,
              outDir: join(directory, "out"),
              types: ["node"]
            },
            files: ["fixture.ts"]
          })
        )
        const repositoryRoot = join(packageRoot, "../..")
        const result = await run(
          join(repositoryRoot, "node_modules/.bin/tsc"),
          ["-p", join(directory, "tsconfig.json"), "--pretty", "false"],
          repositoryRoot
        )
        Assert.strictEquals(result.status, 0, `${result.stdout}${result.stderr}`)
        const declarations = readFileSync(
          join(directory, "out", relative(packageRoot, directory), "fixture.d.ts"),
          "utf8"
        )
        const [plain = "", ...rest] = declarations.match(/^export declare const .*$/gm) ?? []
        // the plain union alias is not preserved, only the named constructor
        Assert.match(plain, /^export declare const Plain: Data\.TaggedEnum\.Constructor</)
        Assert.equals(rest, [
          "export declare const TE: Data.TaggedEnum.GenericConstructor<TEDefinition>;"
        ])
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    }, 60_000)
  })

  describe("Error", () => {
    class MyError extends Data.Error<{ readonly code: number; readonly message: string }> {}

    it("is a globalThis.Error with a stack trace and the provided fields", () => {
      const e = new MyError({ code: 404, message: "not found" })
      Assert.ok(e instanceof globalThis.Error)
      Assert.ok(typeof e.stack === "string" && e.stack.length > 0)
      Assert.strictEquals(e.code, 404)
      Assert.strictEquals(e.message, "not found")
    })

    it("allows errors without fields to be constructed without args", () => {
      class Empty extends Data.Error {}
      const e = new Empty()
      Assert.ok(e instanceof globalThis.Error)
    })

    it("can be yielded in Effect.gen to fail", () =>
      Effect.gen(function*() {
        const exit = yield* Effect.exit(
          Effect.gen(function*() {
            return yield* new MyError({ code: 1, message: "boom" })
          })
        )
        Assert.ok(exit._tag === "Failure")
      }).pipe(Effect.runPromise))

    it("toJSON includes fields", () => {
      const e = new MyError({ code: 1, message: "test" })
      const json = (e as any).toJSON()
      Assert.strictEquals(json.code, 1)
      Assert.strictEquals(json.message, "test")
    })
  })

  describe("TaggedError", () => {
    class NotFound extends Data.TaggedError("NotFound")<{
      readonly resource: string
    }> {}

    it("is a globalThis.Error named after its _tag, with the provided fields", () => {
      const e = new NotFound({ resource: "/users" })
      Assert.ok(e instanceof globalThis.Error)
      Assert.strictEquals(e._tag, "NotFound")
      Assert.strictEquals(e.name, "NotFound")
      Assert.strictEquals(e.resource, "/users")
    })

    it("can be caught with Effect.catchTag", () =>
      Effect.gen(function*() {
        const result = yield* Effect.gen(function*() {
          return yield* new NotFound({ resource: "/test" })
        }).pipe(
          Effect.catchTag("NotFound", (e) => Effect.succeed(`caught: ${e.resource}`))
        )
        Assert.strictEquals(result, "caught: /test")
      }).pipe(Effect.runPromise))

    it("allows tagged errors without fields to be constructed without args", () => {
      class Boom extends Data.TaggedError("Boom") {}
      const e = new Boom()
      Assert.strictEquals(e._tag, "Boom")
      Assert.ok(e instanceof globalThis.Error)
    })

    it("different tags produce non-equal errors", () => {
      class Forbidden extends Data.TaggedError("Forbidden")<{ readonly resource: string }> {}
      const a = new NotFound({ resource: "x" })
      const b = new Forbidden({ resource: "x" })
      Assert.isFalse(Equal.equals(a, b))
    })
  })
})
