import { Arbitrary, Context, Effect, Layer, Schema, type Scope } from "effect"
import { Test, type TestAnnotation, TestClock, TestConsole, TestLogger, TestProperty, TestRandom } from "effect/testing"
import { describe, expect, it } from "tstyche"

class Alpha extends Context.Service<Alpha, { readonly a: number }>()("Alpha") {}
class Beta extends Context.Service<Beta, { readonly b: string }>()("Beta") {}
class Gamma extends Context.Service<Gamma, { readonly c: boolean }>()("Gamma") {}
class Delta extends Context.Service<Delta, { readonly d: number }>()("Delta") {}

const alphaLayer: Layer.Layer<Alpha> = Layer.succeed(Alpha, { a: 1 })

describe("Test.test", () => {
  // U1
  it("needs the services of its Effect or generator body, without Scope", () => {
    const plain = Test.test("plain")(Effect.void)
    expect(plain).type.toBe<Test.Spec<never, never>>()

    const fromEffect = Test.test("effect")(Effect.all([Effect.service(Alpha), Effect.service(Beta)]))
    expect(fromEffect).type.toBe<Test.Spec<Alpha | Beta, never>>()

    const fromGen = Test.test("generator")(function*() {
      yield* Effect.service(Alpha)
      yield* Effect.service(Beta)
    })
    expect(fromGen).type.toBe<Test.Spec<Alpha | Beta, never>>()

    const emptyGen = Test.test("empty generator")(function*() {})
    expect(emptyGen).type.toBe<Test.Spec<never, never>>()

    const scopedEffect = Test.test("scoped effect")(
      Effect.acquireRelease(Effect.service(Alpha), () => Effect.void)
    )
    expect(scopedEffect).type.toBe<Test.Spec<Alpha, never>>()

    const scopedGen = Test.test("scoped generator")(function*() {
      yield* Effect.acquireRelease(Effect.service(Alpha), () => Effect.void)
      yield* Effect.scope
    })
    expect(scopedGen).type.toBe<Test.Spec<Alpha, never>>()

    const onlyScope = Test.test("only scope")(Effect.scope)
    expect(onlyScope).type.toBe<Test.Spec<never, never>>()
  })

  // U2
  it("rejects a body that is neither an Effect nor a generator function, or is missing", () => {
    const declareTest = Test.test("invalid")
    expect(declareTest).type.not.toBeCallableWith()
    expect(declareTest).type.not.toBeCallableWith(() => {})
    expect(declareTest).type.not.toBeCallableWith(async () => {})
    expect(declareTest).type.not.toBeCallableWith(() => Effect.void)
    expect(declareTest).type.not.toBeCallableWith(42)
    expect(declareTest).type.not.toBeCallableWith("body")
    expect(declareTest).type.not.toBeCallableWith(function*() {
      yield 1
    })
  })
})

describe("Test.fn", () => {
  // U3
  it("takes a plain or async function and needs nothing, rejecting Effects and generators", () => {
    const plain = Test.fn("plain")(() => {})
    expect(plain).type.toBe<Test.Spec<never, never>>()

    const asyncFn = Test.fn("async")(async () => {})
    expect(asyncFn).type.toBe<Test.Spec<never, never>>()

    const promiseFn = Test.fn({ label: "promise", retries: 1 })(() => Promise.resolve("ok"))
    expect(promiseFn).type.toBe<Test.Spec<never, never>>()

    const declareFn = Test.fn("invalid")
    expect(declareFn).type.not.toBeCallableWith()
    expect(declareFn).type.not.toBeCallableWith(() => Effect.void)
    expect(declareFn).type.not.toBeCallableWith(function*() {
      yield* Effect.void
    })
    expect(declareFn).type.not.toBeCallableWith(Effect.void)
    expect(declareFn).type.not.toBeCallableWith(() => 42)
  })
})

describe("labels", () => {
  // U4
  it("requires a label on tests and makes it optional on suites, roots and dynamic suites", () => {
    expect(Test.test).type.toBeCallableWith("a")
    expect(Test.test).type.toBeCallableWith({ label: "a" })
    expect(Test.test).type.not.toBeCallableWith()
    expect(Test.test).type.not.toBeCallableWith({})
    expect(Test.test).type.not.toBeCallableWith({ retries: 2 })

    expect(Test.fn).type.toBeCallableWith("a")
    expect(Test.fn).type.toBeCallableWith({ label: "a" })
    expect(Test.fn).type.not.toBeCallableWith()
    expect(Test.fn).type.not.toBeCallableWith({})
    expect(Test.fn).type.not.toBeCallableWith({ retries: 2 })

    expect(Test.prop).type.toBeCallableWith("a")
    expect(Test.prop).type.toBeCallableWith({ label: "a" })
    expect(Test.prop).type.not.toBeCallableWith()
    expect(Test.prop).type.not.toBeCallableWith({})
    expect(Test.prop).type.not.toBeCallableWith({ runs: 10 })

    expect(Test.suite([Test.test("t")(Effect.void)])).type.toBe<Test.Spec<never, never>>()
    expect(
      Test.suite(function*() {
        yield* Test.test("t")(Effect.void)
      })
    ).type.toBe<Test.Spec<never, never>>()
    expect(Test.suite({ retries: 1 })([Test.test("t")(Effect.void)])).type.toBe<Test.Spec<never, never>>()

    expect(Test.root([Test.test("t")(Effect.void)])).type.toBe<Test.Root>()
    expect(
      Test.root(function*() {
        yield* Test.test("t")(Effect.void)
      })
    ).type.toBe<Test.Root>()
    expect(Test.root({ retries: 1 })([Test.test("t")(Effect.void)])).type.toBe<Test.Root>()

    expect(Test.dynamic(Effect.succeed(Test.test("t")(Effect.void)))).type.toBe<Test.Spec<never, never>>()
    expect(
      Test.dynamic(function*() {
        return Test.test("t")(Effect.void)
      })
    ).type.toBe<Test.Spec<never, never>>()
    expect(Test.dynamic({ retries: 1 })(Effect.succeed(Test.test("t")(Effect.void)))).type.toBe<
      Test.Spec<never, never>
    >()
  })
})

describe("Test.suite", () => {
  // U5
  it("needs the services of all its children, from a list and from a block alike", () => {
    const listSuite = Test.suite("list")([
      Test.test("a")(Effect.service(Alpha)),
      Test.test("b")(Effect.service(Beta)),
      Test.beforeAll(Effect.service(Gamma))
    ])
    expect(listSuite).type.toBe<Test.Spec<Alpha | Beta, Gamma>>()

    const unlabeledList = Test.suite([
      Test.test("a")(Effect.service(Alpha)),
      Test.beforeEach(Effect.service(Delta))
    ])
    expect(unlabeledList).type.toBe<Test.Spec<Alpha, Delta>>()

    const blockSuite = Test.suite("block")(function*() {
      yield* Test.test("a")(Effect.service(Alpha))
      yield* Test.test("b")(Effect.service(Beta))
      yield* Test.beforeAll(Effect.service(Gamma))
    })
    expect(blockSuite).type.toBe<Test.Spec<Alpha | Beta, Gamma>>()

    const unlabeledBlock = Test.suite(function*() {
      yield* Test.test("a")(Effect.service(Alpha))
      yield* Test.beforeEach(Effect.service(Delta))
    })
    expect(unlabeledBlock).type.toBe<Test.Spec<Alpha, Delta>>()

    const nested = Test.suite("outer")(function*() {
      yield* Test.beforeAll(Effect.service(Gamma))
      yield* Test.suite("inner")([
        Test.test("a")(Effect.service(Alpha)),
        Test.afterEach(Effect.service(Delta))
      ])
    })
    expect(nested).type.toBe<Test.Spec<Alpha, Gamma | Delta>>()

    expect(Test.suite([])).type.toBe<Test.Spec<never, never>>()
    expect(Test.suite(function*() {})).type.toBe<Test.Spec<never, never>>()
  })

  // U6
  it("takes a list or block of specs and hooks only, rejecting yielded Effects and returned specs", () => {
    const labeled = Test.suite("s")

    expect(labeled).type.not.toBeCallableWith(function*() {
      yield* Effect.void
    })
    expect(labeled).type.not.toBeCallableWith(function*() {
      yield* Test.test("t")(Effect.void)
      yield* Effect.void
    })
    expect(labeled).type.not.toBeCallableWith(function*() {
      return Test.test("t")(Effect.void)
    })
    expect(labeled).type.not.toBeCallableWith(function*() {
      return [Test.test("t")(Effect.void)]
    })
    expect(labeled).type.not.toBeCallableWith([Effect.void])
    expect(labeled).type.not.toBeCallableWith([Test.test("t")(Effect.void), Effect.void])
    expect(labeled).type.not.toBeCallableWith(Test.test("t")(Effect.void))
    expect(labeled).type.not.toBeCallableWith(() => [Test.test("t")(Effect.void)])

    expect(Test.suite).type.not.toBeCallableWith(function*() {
      yield* Effect.void
    })
    expect(Test.suite).type.not.toBeCallableWith(function*() {
      return Test.test("t")(Effect.void)
    })
    expect(Test.suite).type.not.toBeCallableWith([Effect.void])
  })
})

describe("Test.dynamic", () => {
  // U7
  it("puts the needs of made specs in R and the maker's needs in S, without Scope", () => {
    const fromEffect = Test.dynamic(
      Effect.map(Effect.service(Alpha), () => Test.test("t")(Effect.service(Beta)))
    )
    expect(fromEffect).type.toBe<Test.Spec<Beta, Alpha>>()

    const fromGen = Test.dynamic(function*() {
      yield* Effect.service(Alpha)
      return Test.test("t")(Effect.service(Beta))
    })
    expect(fromGen).type.toBe<Test.Spec<Beta, Alpha>>()

    const fromIterable = Test.dynamic("iter")(
      Effect.map(Effect.service(Alpha), () => [
        Test.test("t1")(Effect.service(Beta)),
        Test.suite("inner")([
          Test.beforeAll(Effect.service(Gamma)),
          Test.test("t2")(Effect.service(Delta))
        ])
      ])
    )
    expect(fromIterable).type.toBe<Test.Spec<Beta | Delta, Alpha | Gamma>>()

    const scopedUnlabeled = Test.dynamic(function*() {
      yield* Effect.acquireRelease(Effect.service(Alpha), () => Effect.void)
      return Test.test("t")(Effect.service(Beta))
    })
    expect(scopedUnlabeled).type.toBe<Test.Spec<Beta, Alpha>>()

    const scopedLabeled = Test.dynamic("scoped")(
      Effect.map(
        Effect.acquireRelease(Effect.service(Alpha), () => Effect.void),
        () => Test.test("t")(Effect.service(Beta))
      )
    )
    expect(scopedLabeled).type.toBe<Test.Spec<Beta, Alpha>>()

    const labeledGen = Test.dynamic("gen")(function*() {
      yield* Effect.acquireRelease(Effect.service(Alpha), () => Effect.void)
      return Test.test("t")(Effect.service(Beta))
    })
    expect(labeledGen).type.toBe<Test.Spec<Beta, Alpha>>()
  })

  // U8
  it("accepts a spec or an iterable of specs and rejects anything else", () => {
    const singleCase = Test.dynamic("case")(Effect.succeed(Test.test("t")(Effect.void)))
    expect(singleCase).type.toBe<Test.Spec<never, never>>()

    const singleSuite = Test.dynamic("suite")(Effect.succeed(Test.suite("s")([Test.test("t")(Effect.void)])))
    expect(singleSuite).type.toBe<Test.Spec<never, never>>()

    const nestedDynamic = Test.dynamic("dyn")(
      Effect.succeed(Test.dynamic("inner")(Effect.succeed(Test.test("t")(Effect.void))))
    )
    expect(nestedDynamic).type.toBe<Test.Spec<never, never>>()

    const iterable = Test.dynamic("set")(Effect.succeed(new Set([Test.test("t")(Effect.void)])))
    expect(iterable).type.toBe<Test.Spec<never, never>>()

    const labeled = Test.dynamic("invalid")
    expect(labeled).type.not.toBeCallableWith(Effect.void)
    expect(labeled).type.not.toBeCallableWith(Effect.succeed(42))
    expect(labeled).type.not.toBeCallableWith(Effect.succeed("spec"))
    expect(labeled).type.not.toBeCallableWith(Effect.succeed(Test.beforeEach(Effect.void)))
    expect(labeled).type.not.toBeCallableWith(
      Effect.succeed([Test.test("t")(Effect.void), Test.beforeEach(Effect.void)])
    )
    expect(labeled).type.not.toBeCallableWith(function*() {
      yield* Effect.void
    })
    expect(labeled).type.not.toBeCallableWith(function*() {
      return 42
    })
    expect(labeled).type.not.toBeCallableWith(() => Test.test("t")(Effect.void))

    expect(Test.dynamic).type.not.toBeCallableWith(Effect.void)
    expect(Test.dynamic).type.not.toBeCallableWith(Effect.succeed(42))
    expect(Test.dynamic).type.not.toBeCallableWith(Effect.succeed(Test.beforeEach(Effect.void)))
    expect(Test.dynamic).type.not.toBeCallableWith(function*() {
      return 42
    })
  })
})

describe("Test.prop", () => {
  // U9
  it("draws values matching the arbitraries' shape and needs the property's services", () => {
    const stringArb = Arbitrary.schema(Schema.String)
    const constantArb = Arbitrary.Constant("fixed")

    const tupleProp = Test.prop("tuple")(
      [Schema.Int, stringArb, constantArb],
      (values) => {
        expect(values).type.toBe<[number, string, "fixed"]>()
        return true
      }
    )
    expect(tupleProp).type.toBe<Test.Spec<never, never>>()

    const recordProp = Test.prop("record")(
      { count: Schema.Int, name: stringArb, flag: Schema.Boolean },
      (values) => {
        expect(values).type.toBe<{ count: number; name: string; flag: boolean }>()
      }
    )
    expect(recordProp).type.toBe<Test.Spec<never, never>>()

    // PropBody's Effect overload returns `Provided<NoInfer<R>, ...>`, so exact `toBe`
    // sees `NoInfer<Alpha>`; mutual assignability proves equivalence to `Spec<Alpha, never>`.
    const effectProp = Test.prop("effect")(
      [Schema.Int],
      ([n]) => {
        expect(n).type.toBe<number>()
        return Effect.as(Effect.service(Alpha), n === n)
      }
    )
    expect(effectProp).type.toBeAssignableTo<Test.Spec<Alpha, never>>()
    expect<Test.Spec<Alpha, never>>().type.toBeAssignableTo<typeof effectProp>()
    expect<Test.Spec.SharedServices<typeof effectProp>>().type.toBe<never>()

    const voidEffectProp = Test.prop("void effect")(
      [Schema.Int],
      () => Effect.asVoid(Effect.service(Beta))
    )
    expect(voidEffectProp).type.toBeAssignableTo<Test.Spec<Beta, never>>()
    expect<Test.Spec<Beta, never>>().type.toBeAssignableTo<typeof voidEffectProp>()
    expect<Test.Spec.SharedServices<typeof voidEffectProp>>().type.toBe<never>()

    // Finding: `Provided<NoInfer<R>, ...>` prevents `Exclude<NoInfer<Alpha | Scope>, Scope>`
    // from distributing over the union, so `Scope` leaks on Effect properties (generator properties strip it).
    const scopedEffectProp = Test.prop("scoped effect")(
      [Schema.Int],
      () => Effect.as(Effect.acquireRelease(Effect.service(Alpha), () => Effect.void), true)
    )
    expect<Test.Spec.Services<typeof scopedEffectProp>>().type.toBe<NoInfer<Alpha | Scope.Scope>>()

    const genProp = Test.prop("gen")(
      { a: Schema.Int, b: Schema.String },
      function*(values) {
        expect(values).type.toBe<{ a: number; b: string }>()
        yield* Effect.acquireRelease(Effect.service(Alpha), () => Effect.void)
        return true
      }
    )
    expect(genProp).type.toBe<Test.Spec<Alpha, never>>()

    const checkedGen = TestProperty.check(
      [Schema.Int, stringArb],
      function*(values) {
        expect(values).type.toBe<[number, string]>()
        yield* Effect.service(Alpha)
        return true
      }
    )
    expect(checkedGen).type.toBe<Effect.Effect<void, TestProperty.CheckError, Alpha>>()

    const checkedEffect = TestProperty.check(
      { n: Schema.Int, s: stringArb },
      (values) => {
        expect(values).type.toBe<{ n: number; s: string }>()
        return Effect.as(Effect.service(Beta), true)
      }
    )
    expect(checkedEffect).type.toBe<Effect.Effect<void, TestProperty.CheckError, Beta>>()
  })

  // U10
  it("rejects a property that returns something other than a boolean or nothing", () => {
    const prop = Test.prop("invalid")
    expect(prop).type.not.toBeCallableWith([Schema.Int], () => 42)
    expect(prop).type.not.toBeCallableWith([Schema.Int], () => "ok")
    expect(prop).type.not.toBeCallableWith([Schema.Int], () => Effect.succeed(42))
    expect(prop).type.not.toBeCallableWith([Schema.Int], () => Effect.succeed("ok"))
    expect(prop).type.not.toBeCallableWith([Schema.Int], function*() {
      yield* Effect.void
      return 42
    })
    expect(prop).type.not.toBeCallableWith([Schema.Int], function*() {
      yield* Effect.void
      return "ok"
    })

    expect(TestProperty.check).type.not.toBeCallableWith([Schema.Int], () => 42)
    expect(TestProperty.check).type.not.toBeCallableWith([Schema.Int], () => Effect.succeed(42))
    expect(TestProperty.check).type.not.toBeCallableWith([Schema.Int], function*() {
      yield* Effect.void
      return 42
    })
  })
})

describe("options and test services", () => {
  // U11
  it("keeps the services of the spec when options have no layers", () => {
    const testSpec = Test.test({
      label: "t",
      timeout: "1 second",
      retries: 2,
      repeats: 3,
      env: { FOO: "bar", BAZ: null },
      seed: 42,
      failing: true,
      ignore: false,
      tags: ["unit"]
    })(Effect.service(Alpha))
    expect(testSpec).type.toBe<Test.Spec<Alpha, never>>()

    const suiteSpec = Test.suite({
      label: "s",
      timeout: "5 seconds",
      concurrency: 2,
      tags: ["suite"]
    })([
      Test.test("t")(Effect.service(Alpha)),
      Test.beforeAll(Effect.service(Beta))
    ])
    expect(suiteSpec).type.toBe<Test.Spec<Alpha, Beta>>()

    const dynamicSpec = Test.dynamic({ label: "d", timeout: "2 seconds" })(
      Effect.map(Effect.service(Beta), () => Test.test("t")(Effect.service(Alpha)))
    )
    expect(dynamicSpec).type.toBe<Test.Spec<Alpha, Beta>>()

    const propGenSpec = Test.prop({ label: "pg", runs: 50, shrinks: 10, size: 5, seed: 7 })(
      [Schema.Int],
      function*() {
        yield* Effect.service(Alpha)
        return true
      }
    )
    expect(propGenSpec).type.toBe<Test.Spec<Alpha, never>>()

    const propEffectSpec = Test.prop({ label: "p", runs: 50, shrinks: 10, size: 5, seed: 7 })(
      [Schema.Int],
      () => Effect.as(Effect.service(Alpha), true)
    )
    // Mutual assignability proves equivalence to `Test.Spec<Alpha, never>` through `NoInfer<Alpha>`.
    expect(propEffectSpec).type.toBeAssignableTo<Test.Spec<Alpha, never>>()
    expect<Test.Spec<Alpha, never>>().type.toBeAssignableTo<typeof propEffectSpec>()
    expect<Test.Spec.SharedServices<typeof propEffectSpec>>().type.toBe<never>()
  })

  // U12
  it("requires an ignore Effect to need no services", () => {
    const failingIgnore: Effect.Effect<boolean, string> = Effect.fail("err")
    const serviceIgnore = Effect.as(Effect.service(Alpha), true)

    expect(Test.test({ label: "t", ignore: true })(Effect.void)).type.toBe<Test.Spec<never, never>>()
    expect(Test.test({ label: "t", ignore: Effect.succeed(true) })(Effect.void)).type.toBe<Test.Spec<never, never>>()
    expect(Test.test({ label: "t", ignore: failingIgnore })(Effect.void)).type.toBe<Test.Spec<never, never>>()

    expect(Test.test).type.not.toBeCallableWith({ label: "t", ignore: serviceIgnore })
    expect(Test.test).type.not.toBeCallableWith({ label: "t", layer: alphaLayer, ignore: serviceIgnore })
    expect(Test.test).type.not.toBeCallableWith({ label: "t", ignore: Effect.succeed("yes") })
    expect(Test.fn).type.not.toBeCallableWith({ label: "t", ignore: serviceIgnore })
    expect(Test.prop).type.not.toBeCallableWith({ label: "p", ignore: serviceIgnore })
    expect(Test.suite).type.not.toBeCallableWith({ label: "s", shared: alphaLayer, ignore: serviceIgnore })
    expect(Test.dynamic).type.not.toBeCallableWith({ label: "d", shared: alphaLayer, ignore: serviceIgnore })
    expect(Test.root).type.not.toBeCallableWith({ shared: alphaLayer, ignore: serviceIgnore })
  })

  // U13
  it("treats test services as requiring nothing", () => {
    expect(TestClock.adjust("1 second")).type.toBe<Effect.Effect<void>>()
    expect(TestRandom.feedInts(1, 2, 3)).type.toBe<Effect.Effect<void>>()
    expect(TestLogger.entries).type.toBe<Effect.Effect<ReadonlyArray<TestAnnotation.OutputEntry>>>()
    expect(TestConsole.logLines).type.toBe<Effect.Effect<ReadonlyArray<unknown>>>()

    const spec = Test.test("uses test services")(function*() {
      yield* TestClock.adjust("1 second")
      yield* TestRandom.feedInts(1, 2)
      yield* TestLogger.entries
      yield* TestConsole.logLines
    })
    expect(spec).type.toBe<Test.Spec<never, never>>()

    const root = Test.root([spec])
    expect(root).type.toBe<Test.Root>()
  })
})
