import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Queue, Schema, Stream } from "effect"
import type { Layer, Types } from "effect"
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc"
import { spawnSync, type SpawnSyncReturns } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url))
const effectRoot = join(repoRoot, "packages", "effect")

// The `typescript` package ships a native compiler. It is spawned directly, so
// that the type check does not depend on the runtime executing vitest.
const typescriptRoot = dirname(createRequire(import.meta.url).resolve("typescript/package.json"))
const tsc = join(
  dirname(
    createRequire(join(typescriptRoot, "package.json"))
      .resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`)
  ),
  "lib",
  process.platform === "win32" ? "tsc.exe" : "tsc"
)

// https://github.com/Effect-TS/effect/issues/11839
// `RpcGroup.toLayer` used to resolve the services of every handler against the
// whole group, which made its type-level cost quadratic in the number of
// procedures and hit TS2589 ("Type instantiation is excessively deep") at 400.
const source = (count: number): string => {
  const tags = Array.from({ length: count }, (_, i) => `Get${i}`)
  return `import { Context, Effect, Layer, Schema, Types } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"

class Users extends Context.Service<Users, { readonly name: Effect.Effect<string> }>()("Users") {}

const Group = RpcGroup.make(
${tags.map((tag) => `  Rpc.make("${tag}", { success: Schema.String })`).join(",\n")}
)

const layer = Group.toLayer({
${tags.map((tag) => `  ${tag}: () => Users.use((users) => users.name)`).join(",\n")}
})

export const servicesAreUsers: Types.Equals<Layer.Services<typeof layer>, Users> = true
`
}

const typeCheck = (count: number): SpawnSyncReturns<string> => {
  mkdirSync(join(repoRoot, "tmp"), { recursive: true })
  const dir = mkdtempSync(join(repoRoot, "tmp", "rpcgroup-tolayer-"))
  try {
    const file = join(dir, "repro.ts")
    const tsconfig = join(dir, "tsconfig.json")
    const config = {
      extends: join(effectRoot, "tsconfig.json"),
      files: [file],
      include: [],
      compilerOptions: {
        noEmit: true,
        declaration: false,
        declarationMap: false,
        sourceMap: false,
        plugins: [],
        rootDir: repoRoot,
        incremental: false,
        composite: false,
        paths: {
          "effect": [join(effectRoot, "src", "index.ts")],
          "effect/rpc": [join(effectRoot, "src", "rpc", "index.ts")]
        }
      }
    }
    writeFileSync(file, source(count))
    writeFileSync(tsconfig, JSON.stringify(config, null, 2))
    return spawnSync(tsc, ["-p", tsconfig, "--noEmit", "--pretty", "false", "--extendedDiagnostics"], {
      encoding: "utf8"
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Runs tsc on the reproduction and fails with its output unless it exited 0.
const assertTypeChecks = (count: number): SpawnSyncReturns<string> => {
  const result = typeCheck(count)
  if (result.error) throw result.error
  const output = `${result.stdout}${result.stderr}`
  assert.strictEqual(result.status, 0, `tsc exited with code ${result.status} for ${count} procedures:\n${output}`)
  return result
}

// Reads the instantiation count from tsc's `--extendedDiagnostics` output.
const instantiations = (result: SpawnSyncReturns<string>, count: number): number => {
  const output = `${result.stdout}${result.stderr}`
  const match = /^\s*Instantiations:\s*(\d+)\s*$/m.exec(output)
  if (match === null) {
    throw new Error(`No instantiation count in tsc output for ${count} procedures:\n${output}`)
  }
  return Number(match[1])
}

class Users extends Context.Service<Users, { readonly name: Effect.Effect<string> }>()("Users") {}
class CurrentUser extends Context.Service<CurrentUser, { readonly id: number }>()("CurrentUser") {}
class Logger extends Context.Service<Logger, { readonly log: (message: string) => Effect.Effect<void> }>()("Logger") {}
class Auth extends RpcMiddleware.Service<Auth, { provides: CurrentUser; requires: Logger }>()("Auth") {}

// Each handler is resolved against the RPCs sharing its tag only, so the
// services of the layer must still match what resolving it against the whole
// group computes.
describe("RpcGroup.toLayer", () => {
  it("type-checks a group of 400 procedures without TS2589", { timeout: 60_000 }, () => {
    assertTypeChecks(400)
  })

  it("type-checks a group in cost linear in its number of procedures", { timeout: 60_000 }, () => {
    const at200 = instantiations(assertTypeChecks(200), 200)
    const at400 = instantiations(assertTypeChecks(400), 400)
    // Resolving every handler against every RPC roughly quadrupled the
    // instantiations when the group doubled, so anything below 3x is linear.
    assert.isBelow(
      at400,
      3 * at200,
      `instantiations at 400 procedures (${at400}) vs 200 (${at200}) grew ${(at400 / at200).toFixed(2)}x`
    )
  })

  it("applies middleware to the matching tag only", () => {
    const group = RpcGroup.make(
      Rpc.make("public", { success: Schema.String }),
      Rpc.make("private", { success: Schema.String }).middleware(Auth)
    )
    const layer = group.toLayer({
      public: () => CurrentUser.use((user) => Effect.succeed(`${user.id}`)),
      private: () => CurrentUser.use((user) => Effect.succeed(`${user.id}`))
    })
    // `Auth` provides `CurrentUser` to `private` and requires `Logger` for it,
    // but neither applies to `public`
    const services: Types.Equals<Layer.Services<typeof layer>, CurrentUser | Logger> = true
    assert.strictEqual(services, true)
  })

  it("collects the services of stream, queue and scope-requiring handlers", () => {
    const group = RpcGroup.make(
      Rpc.make("events", { success: Schema.String, stream: true }),
      Rpc.make("queued", { success: Schema.String, stream: true }),
      Rpc.make("plain", { success: Schema.String })
    )
    const layer = group.toLayer({
      events: () => Stream.fromEffect(Users.use((users) => users.name)),
      queued: () => Users.use(() => Queue.make<string>()),
      // `Scope` is supplied by the server, so `plain` only requires `CurrentUser`
      plain: () => Effect.as(CurrentUser.use(() => Effect.scope), "done")
    })
    const services: Types.Equals<Layer.Services<typeof layer>, Users | CurrentUser> = true
    assert.strictEqual(services, true)
  })

  it("resolves index-signature handler records against the whole group", () => {
    // A non-literal tag makes `HandlersFrom` an index signature, which a
    // `Record<string, ...>` satisfies. Its keys are `string`, so each handler
    // is resolved against the whole group: `Auth` provides `CurrentUser` to and
    // requires `Logger` for the `string`-tagged procedures.
    const group = RpcGroup.make(
      Rpc.make("a" as string, { success: Schema.String }),
      Rpc.make("b" as string, { success: Schema.String }).middleware(Auth)
    )
    const handlers: Record<string, () => Effect.Effect<string, never, Users>> = {
      a: () => Users.use((users) => users.name),
      b: () => Users.use((users) => users.name)
    }
    const layer = group.toLayer(handlers)
    const services: Types.Equals<Layer.Services<typeof layer>, Users | Logger> = true
    assert.strictEqual(services, true)
  })
})
