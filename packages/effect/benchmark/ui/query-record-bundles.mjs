// Run with node packages/effect/benchmark/ui/query-record-bundles.mjs [base/packages/effect].
// Give both source trees the same installed dependencies.
import { build, version } from "esbuild"
import assert from "node:assert/strict"
import path from "node:path"
import { brotliCompressSync, gzipSync } from "node:zlib"

const card = `
  import * as S from "./src/Schema.ts"
  import * as Q from "./src/ui/Query.ts"
  const Card = S.Struct({ id: S.String, title: S.String, seats: S.Int })
  export const layer = Q.layer()
`
const sharing = `
  import * as R from "./src/ui/QueryRecord.ts"
  const Course = R.make()("Course", { id: "id", idSchema: S.String })
`
const detail = `
  const Profile = S.Struct({ id: S.String, instructorBiography: S.String })
  const Detail = S.Struct({ ...Card.fields, classDescription: S.String, instructor: Profile })
`
const rpc = `
  import * as Rpc from "./src/rpc/Rpc.ts"
  import * as RpcGroup from "./src/rpc/RpcGroup.ts"
  import * as Context from "./src/Context.ts"
  import * as UiRpc from "./src/ui/UiRpc.ts"
  class Client extends Context.Service()("Client") {}
`
const app = (kind, shared) => {
  if (kind === "no-query") return 'import * as Html from "./src/ui/html/Html.ts"; export const component = Html.component'
  const prelude = card + (shared ? sharing : "")
  const list = shared ? ", sharing: { projections: [R.project(Course, Card)] }" : ""
  if (kind === "split" || kind === "group") {
    const grouped = kind === "group"
    return prelude + rpc + (grouped ? detail : "") + `
      const group = RpcGroup.make(Rpc.make("List", { success: S.Array(Card) })
        ${grouped ? ', Rpc.make("Get", { success: Detail })' : ""})
      export class List extends UiRpc.QueryService()("List", {
        group, client: Client, tag: "List", staleTime: 60000 ${list}
      }) {}
      export const loadDetail = () => import("lazy-detail")
    `
  }
  const schedule = prelude + `
    export class List extends Q.Service()("list", {
      args: { day: S.String }, success: S.Array(Card), staleTime: 60000 ${list}
    }) {}
  `
  if (kind !== "full") return schedule
  return schedule + `
    import * as C from "./src/ui/Command.ts"
    const Detail = S.Struct({ ...Card.fields, description: S.String })
    export class Get extends Q.Service()("get", {
      args: { id: S.String }, success: Detail, staleTime: 60000
      ${shared ? ", sharing: { reuse: ({ id }) => R.ref(Course, Detail, id) }" : ""}
    }) {}
    export class Reserve extends C.Service()("reserve", {
      args: { id: S.String }, success: Card,
      ${shared
        ? 'optimistic: ({ id }) => [R.patch(Course, id, { seats: n => n - 1 })], writes: v => [R.set(Course, Card, v)]'
        : 'optimistic: ({ id }) => [List.patchAll(rows => rows.map(row => row.id === id ? { ...row, seats: row.seats - 1 } : row))], invalidates: ({ id }) => [Get.entry({ id })]'}
    }) {}
  `
}

const report = []
const measure = async (cwd, base) => {
  for (const kind of ["no-query", "request", "schedule", "full", "split", "group"]) {
    const shared = !base && kind !== "request" && kind !== "no-query"
    const result = await build({
      absWorkingDir: cwd,
      stdin: { contents: app(kind, shared), resolveDir: cwd },
      plugins: [{
        name: "detail",
        setup(builder) {
          builder.onResolve({ filter: /^lazy-detail$/ }, () => ({ path: "detail", namespace: "lazy" }))
          builder.onLoad({ filter: /.*/, namespace: "lazy" }, () => ({
            resolveDir: cwd,
            contents: card + rpc + detail + 'export const group = RpcGroup.make(Rpc.make("Get", { success: Detail }))'
          }))
        }
      }],
      bundle: true,
      minify: true,
      format: "esm",
      splitting: true,
      platform: "browser",
      conditions: ["production"],
      target: "es2023",
      outdir: "out",
      metafile: true,
      write: false
    })
    const eager = result.outputFiles.filter((file) => !path.basename(file.path).startsWith("detail-"))
    const bytes = Buffer.concat(eager.map((file) => file.contents))
    const inputs = eager.flatMap((file) =>
      Object.keys(result.metafile.outputs[path.relative(cwd, file.path)].inputs))
    assert.equal(inputs.some((name) => /queryRecords|recordPlan|QueryRecord/.test(name)), shared)
    for (const field of ["instructorBiography", "classDescription"]) {
      assert.equal(bytes.includes(field), kind === "group")
      if (kind === "split") assert.ok(result.outputFiles.some((file) => file.text.includes(field)))
    }
    const sum = (compress) => eager.reduce((total, file) => total + compress(file.contents).length, 0)
    report.push({ tree: base ? "base" : "head", kind, raw: bytes.length, gzip: sum(gzipSync), brotli: sum(brotliCompressSync) })
  }
}

console.log(process.version, version)
if (process.argv[2]) await measure(path.resolve(process.argv[2]), true)
await measure(path.resolve(import.meta.dirname, "../.."), false)
console.table(report)
