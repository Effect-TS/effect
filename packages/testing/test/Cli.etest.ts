// The `etest` binary, run as a child process on the fixture project
// `fixtures/bin`: its `etest.config.ts` has a project `unit` on the default
// workers, with a passing and a failing file, and a project `dom` on
// the happy-dom entrypoint, whose file checks that it sees `document`.
// `other.config.ts` is a configuration that `--config` names.
import { NodeServices } from "@effect/platform-node"
import { makeResolver } from "@effect/testing/internal/runtimeImports"
import { Effect, Stream } from "effect"
import { ChildProcess } from "effect/process"
import { Assert, Test, TestServices } from "effect/testing"
import { TestExecutor } from "effect/testing/runner"
import { Buffer } from "node:buffer"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url))
const project = fileURLToPath(new URL("./fixtures/bin/", import.meta.url))

// The binary on the runtime of this process
const isDeno = "Deno" in globalThis
const command = (args: ReadonlyArray<string>, cwd: string) =>
  ChildProcess.make(process.execPath, [...(isDeno ? ["run", "-A"] : []), bin, ...args, "--format", "plain"], {
    cwd,
    env: { NO_COLOR: "1" },
    extendEnv: true
  })

const etest = Effect.fnUntraced(
  function*(args: ReadonlyArray<string>, cwd: string = project) {
    const handle = yield* command(args, cwd)
    const [stdout, stderr, exitCode] = yield* Effect.all([
      Stream.mkString(Stream.decodeText(handle.stdout)),
      Stream.mkString(Stream.decodeText(handle.stderr)),
      handle.exitCode
    ], { concurrency: "unbounded" })
    return { stdout, stderr, exitCode: Number(exitCode) }
  },
  Effect.scoped,
  Effect.provide(NodeServices.layer)
)

// A directory with no configuration file in it or above it
const empty = () => mkdtempSync(join(tmpdir(), "etest-bin-"))

export default Test.root({ label: "etest", layer: TestServices.live, concurrency: "unbounded", timeout: "1 minute" })(
  function*() {
    yield* Test.test("bootstrap reuses native answers only for the same internal Effect file")(function*() {
      for (const extension of [".ts", ".js"]) {
        const root = "file:///app/node_modules/effect/dist/"
        const entry = root + "Effect" + extension
        const resolve = makeResolver(entry)
        const target = root + "Clock" + extension
        const relative = "./Clock" + extension
        const context = { parentURL: entry, conditions: ["node", "import"], importAttributes: {} }
        let calls = 0
        const next = () => {
          calls++
          return { url: target, format: "module" as const }
        }
        Assert.strictEquals(resolve(relative, context, next).url, target)
        const inner = { ...context, parentURL: root + "internal/runtime" + extension }
        Assert.strictEquals(resolve("../Clock" + extension, inner, next).url, target)
        Assert.strictEquals(calls, 1)
        resolve("effect/Clock", context, next)
        resolve(relative, { ...context, parentURL: "file:///app/main.js" }, next)
        resolve(relative, { ...context, conditions: ["require"] }, next)
        resolve(relative, { ...context, importAttributes: { type: "json" } }, next)
        resolve("./internal/../Clock" + extension + "?v=2", context, next)
        Assert.strictEquals(calls, 6)

        const redirected = makeResolver(entry)
        const alias = () => ({ url: "file:///other.js", format: "module" as const })
        Assert.strictEquals(redirected(relative, context, alias).url, "file:///other.js")
        Assert.strictEquals(redirected(relative, context, next).url, target)
        Assert.strictEquals(calls, 7)
      }
    })

    yield* Test.suite({ label: "check replay", sequential: true, concurrency: 1 })(function*() {
      const replayProject = fileURLToPath(new URL("./fixtures/replay/", import.meta.url))
      yield* Test.test("replays exactly one check in a fresh process with the original recipe")(function*() {
        const initial = yield* etest([], replayProject)
        Assert.strictEquals(initial.exitCode, 1)
        const tokens = Array.from(initial.stdout.matchAll(/etest --replay ([A-Za-z0-9_-]+)/g), (match) => match[1])
        Assert.strictEquals(tokens.length, 3)
        Assert.includes(initial.stdout, "Replay unavailable")
        Assert.notIncludes(initial.stdout, "Replay: null")
        Assert.includes(initial.stdout, "after 2 earlier attempts")
        Assert.includes(initial.stdout, "property \"after\": etest --replay")
        Assert.includes(initial.stdout, "model Postcondition: etest --replay")
        const directory = empty()
        try {
          const file = join(directory, "token")
          for (const token of tokens) {
            const target = JSON.parse(Buffer.from(token, "base64url").toString())
            writeFileSync(file, token + "\n")
            const result = yield* etest(
              target.check.kind === "model"
                ? ["--replay-file", file]
                : ["--replay", token],
              replayProject
            )
            Assert.strictEquals(result.exitCode, 1)
            Assert.includes(result.stdout, "1 failed | 0 passed (1)")
            Assert.includes(result.stdout, `FAIL  ${target.file} > ${target.check.name ? "nested" : "fails"}`)
            Assert.includes(result.stdout, `Replay: ${target.recipe}`)
            Assert.includes(result.stdout, `etest --replay ${token}`)
            Assert.isFalse(result.stdout.includes("earlier attempts"))
            if (target.check.kind === "model") {
              Assert.isTrue(JSON.parse(target.recipe).path.length > 0)
              Assert.includes(result.stdout, "Step 2: $19 = use($0) → Success 1")
              Assert.includes(result.stdout, "Shrunk input: $0 = create() → $19 = use($0)")
              Assert.notIncludes(result.stdout, "~effect/testing/TestModel/Reference")
            }
          }
        } finally {
          rmSync(directory, { recursive: true })
        }
      })

      yield* Test.test("rejects conflicting, invalid and stale replay requests")(function*() {
        const result = yield* etest(["--project", "laws", "--name", "nested"], replayProject)
        const token = result.stdout.match(/etest --replay ([A-Za-z0-9_-]+)/)?.[1]
        if (!token) throw new Error(result.stdout)
        const target = JSON.parse(Buffer.from(token, "base64url").toString())
        const edit = (patch: object) => Buffer.from(JSON.stringify({ ...target, ...patch })).toString("base64url")
        for (
          const [args, message] of [
            [["--replay", token, "--seed", "1"], "cannot be combined"],
            [["--replay", token, "--replay-file", "missing"], "choose --replay"],
            [["--replay", "bad"], "invalid replay"],
            [["--replay", edit({ version: 2 })], "unsupported replay version"],
            [["--replay", edit({ file: "aws.ts" })], "exactly one matching project and file"],
            [["--replay", edit({ id: "0000000000000000" })], "test not found"],
            [["--replay", edit({ id: TestExecutor.idOf(["ignored"]) })], "test ignored"],
            [["--replay", edit({ check: { ...target.check, name: "missing" } })], "a different check failed"],
            [["--replay", edit({ check: { ...target.check, revision: "old" } })], "CheckChanged"],
            [
              ["--replay", edit({ check: { ...target.check, fingerprint: "0000000000000000" } })],
              "InputOrFailureChanged"
            ]
          ] as const
        ) {
          const rejection = yield* etest(args, replayProject)
          Assert.strictEquals(rejection.exitCode, 2)
          Assert.includes(rejection.stderr, message)
        }
      })
    })

    yield* Test.test("names itself etest in its help")(function*() {
      const result = yield* etest(["--help"])
      Assert.strictEquals(result.exitCode, 0)
      Assert.includes(result.stdout, "USAGE\n  etest <subcommand>")
      Assert.includes(result.stdout, "--config string")
    })

    yield* Test.test("exits with 0 when the tests it runs pass")(function*() {
      const result = yield* etest(["passing"])
      Assert.strictEquals(result.exitCode, 0)
      Assert.includes(result.stdout, `RUN  ${project.slice(0, -1)}`)
      Assert.includes(result.stdout, "✓ passing-specs.ts")
    })

    yield* Test.test("exits with 1 when a test fails")(function*() {
      const result = yield* etest(["--project", "unit"])
      Assert.strictEquals(result.exitCode, 1)
      Assert.includes(result.stdout, "FAIL  failing-specs.ts > subtracts wrongly")
      Assert.includes(result.stdout, "1 failed | 1 passed (2)")
    })

    yield* Test.test("finds the configuration from a subdirectory, and runs a project on the happy-dom entrypoint")(
      function*() {
        const result = yield* etest(["dom"], join(project, "dom"))
        Assert.strictEquals(result.exitCode, 0)
        Assert.includes(result.stdout, "✓ dom/document-specs.ts")
      }
    )

    yield* Test.test("runs the configuration --config names, rooted at its directory")(function*() {
      const result = yield* etest(["--config", join(project, "other.config.ts")], empty())
      Assert.strictEquals(result.exitCode, 0)
      Assert.includes(result.stdout, `RUN  ${project.slice(0, -1)} · 1 file`)
      Assert.includes(result.stdout, "✓ passing-specs.ts")
    })

    yield* Test.test("exits with 2 without a configuration file, naming the directory and the file names")(
      function*() {
        const directory = empty()
        const result = yield* etest([], directory)
        Assert.strictEquals(result.exitCode, 2)
        Assert.includes(
          result.stderr,
          `no configuration file in ${directory} or a directory above it: ` +
            "etest.config.ts, etest.config.mts, etest.config.js, etest.config.mjs"
        )
      }
    )

    yield* Test.test("exits with 2 when the file --config names cannot be imported")(function*() {
      const directory = empty()
      const result = yield* etest(["--config", "missing.config.ts"], directory)
      Assert.strictEquals(result.exitCode, 2)
      Assert.includes(result.stderr, `could not import ${join(directory, "missing.config.ts")}`)
    })
  }
)
