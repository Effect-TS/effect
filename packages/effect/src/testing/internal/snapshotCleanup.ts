import * as Effect from "../../Effect.ts"
import * as Path from "../../Path.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import type * as TestConfig from "../runner/TestConfig.ts"
import type * as TestReport from "../runner/TestReport.ts"
import type * as TestRunner from "../runner/TestRunner.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"
import * as TestSnapshot from "../TestSnapshot.ts"

type File = TestReport.File<TestAnnotation.Encoded>

interface Group {
  readonly layer: NonNullable<TestRunner.Job["snapshots"]>
  readonly files: Array<File>
}

// A report file describes a module. Several modules can own one baseline.
// Start from discovery, before selecting modules, so an omitted owner vetoes
// cleanup just like an unfinished owner.
export const groups = Effect.fnUntraced(function*(
  config: TestConfig.Config,
  root: string,
  jobs: ReadonlyArray<TestRunner.Job>,
  files: ReadonlyArray<File>
) {
  const path = yield* Path.Path
  const selected = new Map(files.map((file) => [file.id, file]))
  const settings = new Map(config.projects.map((p) => [p.name, p.snapshots ?? config.snapshots ?? true]))
  const groups = new Map<string, Group | null>()
  for (const job of jobs) {
    if (!job.snapshots) continue
    const setting = job.project === undefined ? config.snapshots : settings.get(job.project)
    const source = job.file === undefined ? job.id : path.resolve(root, job.file)
    // Custom layers are per source. File stores can explicitly map several
    // sources to one .snap path.
    const key = typeof setting === "function" ? "custom:" + source : path.resolve(
      typeof setting === "object" && setting.path
        ? setting.path(source)
        : path.join(path.dirname(source), "__snapshots__", path.basename(source) + ".snap")
    )
    const group = groups.get(key)
    if (group === null) continue
    const file = selected.get(job.id)
    if (!file || file.project !== job.project || file.file !== job.file) {
      groups.set(key, null)
      continue
    }
    if (group) group.files.push(file)
    else groups.set(key, { layer: job.snapshots, files: [file] })
  }
  return Array.from(groups.values()).filter((group) => group !== null)
})

export const obsolete = (
  group: Group,
  remove: boolean,
  codecFor?: RpcSerialization.CodecFor
) =>
  Effect.gen(function*() {
    let keys: ReadonlyArray<string> | undefined
    for (const file of group.files) {
      const dead = yield* TestSnapshot.obsolete(file, { codecFor })
      if (keys === undefined) keys = dead
      else {
        const candidates = new Set(dead)
        keys = keys.filter((key) => candidates.has(key))
      }
      if (keys.length === 0) return []
    }
    if (remove && keys) {
      const store = yield* TestSnapshot.Store
      for (const key of keys) yield* store.remove(key)
    }
    return keys ?? []
  }).pipe(
    Effect.provide(group.layer),
    Effect.provideService(TestSnapshot.Store, TestSnapshot.Store.defaultValue())
  )
