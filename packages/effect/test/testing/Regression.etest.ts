import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Arbitrary, Cause, Context, Deferred, Effect, Exit, Fiber, FileSystem, Layer, Schema } from "effect"
import { Assert, Test, TestModel, TestProperty, TestSearch } from "effect/testing"
import * as CheckReplay from "effect/testing/internal/checkReplay"
import { TestExecutor, TestRegression, TestReport } from "effect/testing/runner"
import { failureOf, failureText, outcomes } from "./support.ts"

const id = TestExecutor.idOf(["law"])
const property = { _tag: "Example", file: "law.ts", id, kind: "property" } as const
const errorOf = (report: TestReport.Report) => {
  const error = Cause.squash(failureOf(TestReport.test(report, ["law"])?.result).cause)
  Assert.instanceOf(error, TestProperty.CheckError)
  return error
}
const promote = (report: TestReport.Report): TestRegression.Case => {
  const error = errorOf(report)
  Assert.hasTag(error.result, "Falsified")
  const check = Assert.present(error.check)
  return {
    ...property,
    _tag: "Recipe",
    kind: check.kind,
    inputHash: Assert.present(check.inputHash),
    recipe: Assert.present(error.result.replay)
  }
}

class Account extends Context.Service<Account, { balance: number }>()("regression/Account") {}

export default Test.root("Saved cases")(function*() {
  yield* Test.test("keeps the test IDs used by saved cases across digest upgrades")(Effect.sync(() => {
    Assert.equals(TestExecutor.idOf([]), "d751713988987e93")
    Assert.equals(id, "1674e611ae99824c")
    Assert.equals(TestExecutor.idOf(["suite", "🎲".repeat(20)]), "b7f18b5e8f5d9fcd")
  }))

  yield* Test.test("executes only the reduced input, then the full random budget after a fix")(function*() {
    const seen: Array<ReadonlyArray<number>> = []
    const spec = (fixed: boolean, seed: string) =>
      Test.prop("law")([Schema.Array(Schema.Int)], ([xs]) => {
        seen.push(xs)
        return fixed || xs.length === 0
      }, { seed, size: 20, runs: 3 })
    const item = promote(yield* Test.run(spec(false, "roundtrip")))
    Assert.isTrue(seen.length > 3)
    seen.length = 0
    const options = { regressions: [item] }
    Assert.equals(outcomes(yield* Test.run(spec(true, "fresh"), options)), { law: "Succeeded" })
    Assert.strictEquals(seen.length, 4)
    Assert.equals(seen[0], [0])
    seen.length = 0
    const error = errorOf(yield* Test.run(spec(false, "different"), options))
    Assert.equals(seen, [[0]])
    Assert.hasTag(error.result, "RegressionFailed")
    Assert.includes(error.message, "Saved regression")
    Assert.notIncludes(error.message, "Replay:")
    Assert.isUndefined(error.check)
    Assert.strictEquals(error.diagnostic?.attempts, 0)
    const changed = yield* Test.run(Test.prop("law")([Arbitrary.Constant([1])], () => true), options)
    Assert.includes(errorOf(changed).message, "Stale regression")
  })

  yield* Test.test("catches an overdraft before fresh sequences and releases every fixture")(function*() {
    let builds = 0
    let releases = 0
    const fixture = Layer.effect(
      Account,
      Effect.acquireRelease(
        Effect.sync(() => {
          builds++
          return { balance: 10 }
        }),
        () => Effect.sync(() => releases++)
      )
    )
    const spec = (fixed: boolean, seed: number) =>
      Test.model("law")(
        TestModel.commands({
          initial: 10,
          commands: [TestModel.command({
            name: "withdraw",
            args: () => Arbitrary.Constant(11),
            run: (n) =>
              Account.use((account) => {
                if (fixed && n > account.balance) return Effect.fail("overdraft")
                account.balance -= n
                return Effect.succeed(account.balance)
              }),
            postcondition: (_, __, exit) => Exit.isFailure(exit)
          })]
        }),
        { fixture, seed, runs: 3, size: 20 }
      )
    const item = promote(yield* Test.run(spec(false, 0)))
    Assert.strictEquals(builds, releases)
    builds = releases = 0
    const options = { regressions: [item] }
    Assert.equals(outcomes(yield* Test.run(spec(true, 1), options)), { law: "Succeeded" })
    Assert.equals([builds, releases], [4, 4])
    const failed = errorOf(yield* Test.run(spec(false, 123), options))
    Assert.strictEquals(failed.diagnostic?.model?.command, "withdraw")
    Assert.equals([builds, releases], [5, 5])
  })

  yield* Test.test("decodes portable examples in an isolated fixture and checks revisions")(function*() {
    const seen: Array<number> = []
    const spec = Test.prop("law")([Arbitrary.Constant<number>(2)], ([amount]) =>
      Account.useSync((account) => {
        seen.push(account.balance += amount)
      }), {
      runs: 2,
      revision: "2",
      fixture: Layer.sync(Account, () => ({ balance: 1 })),
      exampleCodec: Schema.Tuple([Schema.NumberFromString])
    })
    const item = { ...property, revision: "2", example: ["11"] }
    Assert.equals(outcomes(yield* Test.run(spec, { regressions: [item] })), { law: "Succeeded" })
    Assert.equals(seen, [12, 3, 3])
    for (const stale of [{ ...item, revision: "1" }, { ...item, example: [false] }]) {
      Assert.includes(errorOf(yield* Test.run(spec, { regressions: [stale] })).message, "Stale regression")
    }
    Assert.equals(seen, [12, 3, 3])
    const portable = { ...property, example: ["20"] }
    Assert.equals(outcomes(yield* Test.run(spec, { regressions: [portable] })), { law: "Succeeded" })
    Assert.equals(seen.slice(3), [21, 3, 3])
  })

  yield* Test.test("rebinds saved handles by id and rejects bad programs before executing commands")(function*() {
    type Handle = TestModel.Reference<number>
    const seen: Array<number> = []
    const create = TestModel.command({
      name: "create",
      next: (model: ReadonlyArray<Handle>, _, handle) => [...model, handle],
      run: () =>
        Effect.sync(() => {
          seen.push(0)
          return 42
        })
    })
    const use = TestModel.command({
      name: "use",
      args: (model: ReadonlyArray<Handle>) => model.length ? Arbitrary.Constant(model[0]) : undefined,
      argsCodec: (model) => TestModel.referenceCodec(model),
      run: (handle, resolve) => Effect.sync(() => seen.push(resolve(handle)))
    })
    const sequences = TestModel.commands({ initial: Array<Handle>(), commands: [use, create] })
    const spec = Test.model("law")(sequences, { seed: 0, size: 1, runs: 1 })
    const example = [{ command: "create", id: 4 }, { command: "use", id: 7, args: 4 }]
    const run = (example: Schema.Json) => Test.run(spec, { regressions: [{ ...property, kind: "model", example }] })
    Assert.equals(outcomes(yield* run(example)), { law: "Succeeded" })
    Assert.equals(seen, [0, 42, 0])
    seen.length = 0
    for (const bad of [{ args: 6 }, { id: 4 }, { command: "missing" }, { args: "4" }]) {
      const stale = yield* run([example[0], { ...example[1], ...bad }])
      Assert.includes(errorOf(stale).message, "Stale regression")
    }
    Assert.equals(seen, [])
    const [generated] = yield* Arbitrary.sampleEffect(sequences, { seed: 0, size: 20, count: 1 })
    const encoded = yield* TestModel.encodeExample(generated)
    Assert.equals(outcomes(yield* run(encoded)), { law: "Succeeded" })
  })

  yield* Test.test("stale examples cannot satisfy an expected failure")(function*() {
    const spec = Test.prop({ label: "law", failing: true })([Schema.Int], () => false, { revision: "2" })
    const options = { regressions: [{ ...property, revision: "1", example: [11] }] }
    Assert.includes(errorOf(yield* Test.run(spec, options)).message, "Stale regression")
  })

  yield* Test.test("selects a nested check by name and fails if it disappears")(function*() {
    const spec = Test.test("law")(function*() {
      yield* TestProperty.check([Schema.Int], () => true, { name: "other", runs: 1 })
      yield* TestProperty.check([Schema.Int], ([n]) => n !== 11, {
        name: "amount",
        runs: 1,
        exampleCodec: Schema.Tuple([Schema.Int])
      })
    })
    const options = { regressions: [{ ...property, name: "amount", example: [11] }] }
    Assert.includes(errorOf(yield* Test.run(spec, options)).message, "Saved regression")
    const missing = yield* Test.run(Test.test("law")(Effect.void), options)
    Assert.includes(failureText(TestReport.test(missing, ["law"])), "check not reached")
  })

  yield* Test.suite({ label: "storage", layer: Layer.merge(NodeFileSystem.layer, NodePath.layer) })(function*() {
    const setup = Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const root = yield* fs.makeTempDirectoryScoped()
      const store = { root, project: "unit", directory: "cases" }
      return { fs, store, file: root + "/cases/regressions.json" }
    })
    const item = { ...property, example: [11] }

    yield* Test.test("promotes current replay evidence once and rejects old or unrelated tokens")(function*() {
      const { store } = yield* setup
      const error = errorOf(yield* Test.run(Test.prop("law")([Schema.Int], () => false, { seed: 1 })))
      Assert.hasTag(error.result, "Falsified")
      const target = {
        version: 1,
        project: store.project,
        file: property.file,
        id,
        check: Assert.present(error.check),
        recipe: Assert.present(error.result.replay)
      } as const
      const token = CheckReplay.encode(target)
      const saved = yield* TestRegression.fromToken(store.project, token)
      Assert.hasTag(saved, "Recipe")
      Assert.strictEquals(JSON.parse(saved.recipe).failureTag, "case")
      Assert.equals(yield* TestRegression.save(store, [saved, saved]), [saved])
      Assert.equals(yield* TestRegression.load(store), [saved])
      yield* Effect.flip(TestRegression.fromToken("another", token))
      for (const evidence of [2, undefined] as const) {
        const legacy = CheckReplay.encode({ ...target, check: { ...target.check, evidence } })
        yield* Effect.flip(TestRegression.fromToken(store.project, legacy))
      }
    })

    yield* Test.test("rejects invalid UTF-8 and oversized files before decoding or replacing either collection")(
      function*() {
        const { fs, store, file } = yield* setup
        yield* fs.makeDirectory(store.root + "/cases")
        const encode = (s: string) => new TextEncoder().encode(s)
        const text = JSON.stringify({ version: 1, project: store.project, cases: [{ ...item, example: "X" }] })
        const broken = encode(text)
        broken[text.indexOf("X")] = 255
        for (const collection of ["regressions", "campaign"] as const) {
          const path = collection === "regressions" ? file : store.root + "/cases/campaign.json"
          const save = collection === "regressions"
            ? TestRegression.save(store, [item])
            : TestRegression.saveCampaign(store, [item], () => Effect.succeed(["feature"]))
          for (const data of [broken, encode("\ufeff" + text.padEnd(1048576)), encode(text.padEnd(1048577))]) {
            yield* fs.writeFile(path, data)
            Assert.instanceOf(
              yield* Effect.flip(TestRegression.load(store, collection)),
              TestRegression.InvalidManifest
            )
            Assert.instanceOf(yield* Effect.flip(save), TestRegression.InvalidManifest)
            Assert.equals(yield* fs.readFile(path), data)
          }
          yield* fs.writeFileString(path, text.padEnd(1048576))
          Assert.strictEquals((yield* TestRegression.load(store, collection)).length, 1)
          yield* save
        }
      }
    )

    yield* Test.test("remeasures campaign recipes through the store and leaves regressions alone")(function*() {
      const { store } = yield* setup
      const spec = (search: TestSearch.Options, runs: number) =>
        Test.prop("law")([Schema.Int], ([n]) => TestSearch.cover(n < 0 ? "negative" : "positive"), {
          seed: 42,
          search,
          runs
        })
      const incoming: Array<TestRegression.Case> = []
      yield* Test.run(spec({
        strategy: "choices",
        onCorpus: (inputs) => {
          for (const input of inputs) incoming.push({ ...property, _tag: "Recipe", ...input })
        }
      }, 100))
      Assert.strictEquals(incoming.length, 2)
      const saved = yield* TestRegression.saveCampaign(store, incoming, (entry) =>
        Effect.gen(function*() {
          Assert.hasTag(entry, "Recipe")
          let features: ReadonlyArray<string> = []
          const report = yield* Test.run(spec({
            strategy: "random",
            initial: [entry],
            onFeatures: (keys) => {
              features = keys
            }
          }, 1))
          Assert.equals(outcomes(report), { law: "Succeeded" })
          return features
        }))
      Assert.strictEquals(saved.length, 2)
      Assert.equals(yield* TestRegression.load(store, "campaign"), saved)
      Assert.equals(yield* TestRegression.load(store), [])
    })

    yield* Test.test("rejects a recipe that would overflow when normalized for storage")(function*() {
      const { store } = yield* setup
      const encode = (seed: string) =>
        JSON.stringify({ version: 1, seed, attempt: 0, size: 0, path: [], failureTag: "x" })
      const recipe = encode("s".repeat(65536 - encode("").length))
      yield* Effect.flip(TestRegression.save(store, [{ ...property, _tag: "Recipe", recipe, inputHash: id }]))
      Assert.equals(yield* TestRegression.load(store), [])
    })

    yield* Test.test("orders, deduplicates and protects read-only or invalid stores")(function*() {
      const { fs, store, file } = yield* setup
      Assert.equals(yield* TestRegression.load(store), [])
      Assert.isFalse(yield* fs.exists(store.root + "/cases"))
      const saved = yield* TestRegression.save(store, [item, item, { ...item, example: [10] }])
      Assert.equals(saved.map((entry) => "example" in entry && entry.example), [[10], [11]])
      Assert.equals(yield* TestRegression.save(store, [item]), saved)
      yield* Effect.flip(TestRegression.save({ ...store, readOnly: true }, [item]))
      yield* Effect.flip(TestRegression.save({ ...store, directory: "../escape" }, [item]))
      yield* Effect.flip(TestRegression.save(store, [{ ...item, file: "../escape" }]))
      yield* Effect.flip(TestRegression.save(store, [{ ...item, example: [NaN] }]))
      yield* Effect.flip(TestRegression.save(store, [{ ...item, example: "x".repeat(131073) }]))
      Assert.equals(yield* TestRegression.load({ ...store, readOnly: true }), saved)
      yield* fs.writeFileString(file, "{\"version\":")
      yield* Effect.flip(TestRegression.load(store))
      yield* Effect.flip(TestRegression.save(store, [item]))
      Assert.strictEquals(yield* fs.readFileString(file), "{\"version\":")
    })

    yield* Test.test("a full store accepts duplicate promotions and refuses growth without eviction")(function*() {
      const { store } = yield* setup
      const cases = Array.from({ length: 256 }, (_, n) => ({ ...property, example: [n] }))
      const full = yield* TestRegression.save(store, cases)
      Assert.equals(yield* TestRegression.save(store, [item]), full)
      yield* Effect.flip(TestRegression.save(store, [{ ...property, example: [256] }]))
      Assert.equals(yield* TestRegression.load(store), full)
    })

    yield* Test.test("interruption before rename leaves the previous manifest and releases the writer")(function*() {
      const { fs, store } = yield* setup
      yield* TestRegression.save(store, [item])
      const blocked = yield* Deferred.make<void>()
      const next = { ...item, example: [12] }
      const saving = yield* TestRegression.save(store, [next]).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          rename: () => Effect.andThen(Deferred.succeed(blocked, undefined), Effect.never)
        }),
        Effect.forkChild
      )
      yield* Deferred.await(blocked)
      yield* Effect.flip(TestRegression.save(store, [next]))
      yield* Fiber.interrupt(saving)
      Assert.equals(yield* TestRegression.load(store), [item])
      Assert.strictEquals((yield* TestRegression.save(store, [next])).length, 2)
    })

    yield* Test.test("remeasures imports and replaces larger representatives without evicting regressions")(
      function*() {
        const { store } = yield* setup
        yield* TestRegression.save(store, [item])
        const large = { ...item, example: [1000000] }
        const measure = () => Effect.succeed(["balance"])
        yield* TestRegression.saveCampaign(store, [large], measure)
        let calls = 0
        const retained = yield* TestRegression.saveCampaign(store, [item], () => {
          calls++
          return measure()
        })
        Assert.strictEquals(calls, 2)
        Assert.equals(retained, [item])
        const exported = yield* TestRegression.load(store, "campaign")
        Assert.equals(yield* TestRegression.saveCampaign(store, exported, () => Effect.succeed([])), [])
        Assert.equals(yield* TestRegression.load(store), [item])
      }
    )
  })
})
