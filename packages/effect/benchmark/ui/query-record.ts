// Run with node packages/effect/benchmark/ui/query-record.ts from the repository root.
// One cache per sample size. Hold the same three one-row readers throughout.
import { Effect, Schema } from "effect"
import { Query, QueryRecord as QR } from "effect/ui"

let allocations = 0
class Row extends Schema.Class<Row>("Row")({ id: Schema.String, seats: Schema.Int }) {
  readonly #allocation = ++allocations
  static allocation(row: Row) {
    return row.#allocation
  }
}
const RecordType = QR.make<typeof Row.Type>()("Row", { id: "id", idSchema: Schema.String })
const sharing = {
  projections: [QR.project(RecordType, Row)],
  refetchOn: [QR.onChanged(RecordType, ["seats"], {
    scope: "members",
    when: (before, after) => before?.seats === 0 || after?.seats === 0
  })]
}
class Search extends Query.Service<Search>()("Search", {
  args: { topic: Schema.String },
  success: Schema.Array(Row),
  staleTime: "1 hour",
  sharing
}) {}
class Fetch extends Query.Service<Fetch>()("Fetch", { success: Row, staleTime: 0, sharing }) {}
const definition = Query.defOf(Search)
const warm = 100
const samples = 500
const report: Array<object> = []

for (const unrelated of [10, 100, 1000, 10000]) {
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const cache = yield* Query.makeCache({
      visibility: Query.makeSignal(true),
      connectivity: Query.makeSignal(true),
      idleMs: Infinity,
      report: (problem) => {
        throw new Error(problem.message)
      }
    })
    const holds = []
    let notifications = 0
    let refetches = 0
    let other = 0
    const initial = new Row({ id: "A", seats: 2 })
    const get = () => {
      refetches++
      return Effect.succeed([initial])
    }
    for (let i = 0; i < 3; i++) {
      const args = { topic: String(i) }
      yield* cache.get(definition, args, get, undefined)
      holds.push(cache.watch(definition, args, get, () => notifications++, undefined, { patched: true }))
    }
    for (let i = 0; i < unrelated; i++) {
      const args = { topic: "other" + i }
      const load = () => Effect.succeed([new Row({ id: args.topic, seats: 2 })])
      yield* cache.get(definition, args, load, undefined)
      holds.push(cache.watch(definition, args, load, () => other++, undefined, { patched: true }))
    }
    const trials = new Map<string, { times: Array<number>; notified: number; made: number }>()
    let before = 0
    let made = 0
    let start = 0
    const begin = () => {
      before = notifications
      made = allocations
      start = performance.now()
    }
    const end = (name: string) => {
      const elapsed = (performance.now() - start) * 1000
      let trial = trials.get(name)
      if (!trial) trials.set(name, trial = { times: [], notified: 0, made: 0 })
      trial.times.push(elapsed)
      trial.notified += notifications - before
      trial.made += allocations - made
    }
    const issue = (optimistic: ReadonlyArray<Query.Patch>) =>
      cache.beginRun({ command: "Reserve", invalidates: [], optimistic })
    const predict = [QR.patch(RecordType, "A", { seats: (n) => n - 1 })]
    const remove = [QR.remove(RecordType, "A")]
    const writes = [QR.set(RecordType, Row, new Row({ id: "A", seats: 1 }))]
    const read = () => Effect.succeed(initial)
    const source = Query.defOf(Fetch)
    refetches = 0
    for (let i = -warm; i < samples; i++) {
      if (i === 0) trials.clear()
      begin()
      issue([]).finish({ _tag: "Success", writes: [] })
      end("empty command")
      begin()
      yield* cache.get(source, {}, read, undefined)
      end("fetch")
      begin()
      const pending = issue(predict)
      end("issue")
      begin()
      pending.finish({ _tag: "Failure" })
      end("rollback")
      const command = issue(predict)
      begin()
      command.finish({ _tag: "Success", writes })
      end("confirm")
      begin()
      const deletion = issue(remove)
      end("delete prediction")
      deletion.finish({ _tag: "Failure" })
    }
    for (const [name, trial] of trials) {
      const times = trial.times.sort((a, b) => a - b)
      report.push({
        unrelated,
        name,
        p50: times[samples / 2].toFixed(2),
        p95: times[samples * 0.95].toFixed(2),
        notifications: trial.notified / samples,
        classes: trial.made / samples,
        other,
        refetches
      })
    }
    if (other || refetches) throw new Error("unexpected unrelated work")
    for (const handle of holds) handle.unregister()
  })))
}
console.table(report)
