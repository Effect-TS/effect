import * as NodeServices from "@effect/platform-node/NodeServices"
import { describe, it } from "@effect/vitest"
import { Effect, Layer, Stdio, Stream } from "effect"
import { CliOutput } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Assert, TestConsole } from "effect/testing"

const makeLayer = (args: ReadonlyArray<string>) =>
  Layer.mergeAll(
    TestConsole.layer,
    CliOutput.layer(CliOutput.defaultFormatter({ colors: false })),
    NodeServices.layer,
    Stdio.layerTest({ args: Effect.succeed(args) })
  )

const fixturePath = (fileName: string) => `${import.meta.dirname}/fixtures/${fileName}`
const cliProcessPath = `${import.meta.dirname}/../src/bin.ts`

type CliMainModule = {
  readonly run: Effect.Effect<void>
}

const runCli = Effect.fnUntraced(function*(args: ReadonlyArray<string>) {
  const module = (yield* Effect.promise(
    () => import(new URL("../src/main.ts", import.meta.url).href)
  )) as CliMainModule

  return yield* Effect.gen(function*() {
    const exit = yield* Effect.exit(module.run)
    const stdoutLines = yield* TestConsole.logLines
    const stderrLines = yield* TestConsole.errorLines
    const stdout = stdoutLines.length > 0 ? String(stdoutLines[stdoutLines.length - 1]) : ""
    const stderr = stderrLines.map(String).join("\n")
    return { exit, stdout, stderr } as const
  }).pipe(Effect.provide(makeLayer(args)))
})

const runCliProcess = Effect.fnUntraced(function*(args: ReadonlyArray<string>) {
  const handle = yield* ChildProcess.make("node", [cliProcessPath, ...args])
  return yield* Effect.all({
    exitCode: handle.exitCode,
    stdout: Stream.mkString(Stream.decodeText(handle.stdout)),
    stderr: Stream.mkString(Stream.decodeText(handle.stderr))
  }, { concurrency: "unbounded" })
})

describe("openapigen CLI", () => {
  it.effect("documents --format values and default in --help", () =>
    Effect.gen(function*() {
      const result = yield* runCli(["--help"])

      Assert.isExitSuccess(result.exit)
      Assert.includes(result.stdout, "--format")
      Assert.includes(result.stdout, "httpclient")
      Assert.includes(result.stdout, "httpclient-type-only")
      Assert.includes(result.stdout, "httpapi")
      Assert.includes(result.stdout, "default: httpclient")
      Assert.strictEquals(result.stderr, "")
    }))

  it.effect("routes --format values and defaults to httpclient", () =>
    Effect.gen(function*() {
      const spec = fixturePath("cli-basic-spec.json")

      const defaultResult = yield* runCli(["--spec", spec, "--name", "CliClient"])
      const httpclientResult = yield* runCli([
        "--spec",
        spec,
        "--name",
        "CliClient",
        "--format",
        "httpclient"
      ])
      const typeOnlyResult = yield* runCli([
        "--spec",
        spec,
        "--name",
        "CliClient",
        "--format",
        "httpclient-type-only"
      ])
      const httpapiResult = yield* runCli([
        "--spec",
        spec,
        "--name",
        "CliClient",
        "--format",
        "httpapi"
      ])

      Assert.isExitSuccess(defaultResult.exit)
      Assert.isExitSuccess(httpclientResult.exit)
      Assert.isExitSuccess(typeOnlyResult.exit)
      Assert.isExitSuccess(httpapiResult.exit)

      Assert.strictEquals(defaultResult.stderr, "")
      Assert.strictEquals(httpclientResult.stderr, "")
      Assert.strictEquals(typeOnlyResult.stderr, "")
      Assert.strictEquals(httpapiResult.stderr, "")

      Assert.strictEquals(defaultResult.stdout, httpclientResult.stdout)
      Assert.includes(httpclientResult.stdout, "import * as Schema from \"effect/Schema\"")
      Assert.notIncludes(typeOnlyResult.stdout, "import * as Schema from \"effect/Schema\"")
      Assert.includes(typeOnlyResult.stdout, "import type * as HttpClient from \"effect/http/HttpClient\"")
      Assert.includes(httpapiResult.stdout, "export class CliClient extends HttpApi.make(\"CliClient\")")
    }))

  it.effect("rejects legacy --type-only flag", () =>
    Effect.gen(function*() {
      const spec = fixturePath("cli-basic-spec.json")
      const result = yield* runCli(["--spec", spec, "--name", "CliClient", "--type-only"])

      Assert.isExitFailure(result.exit)
      Assert.includes(result.stdout, "USAGE")
      Assert.includes(result.stderr, "Unrecognized flag: --type-only")
    }))

  it.effect("writes warnings to stderr and keeps stdout as generated source", () =>
    Effect.gen(function*() {
      const spec = fixturePath("cli-warning-spec.json")
      const result = yield* runCli(["--spec", spec, "--name", "CliClient"])

      Assert.isExitSuccess(result.exit)
      Assert.includes(result.stdout, "export const make = <E, R>(")
      Assert.includes(result.stderr, "WARNING [default-response-remapped]")
      Assert.includes(result.stderr, "default-response-remapped")
      Assert.notIncludes(result.stdout, "default-response-remapped")
      Assert.notIncludes(result.stderr, "export const make = (")
    }))

  it.effect("separates generated source and warnings when spawned as a child process", () =>
    Effect.gen(function*() {
      const spec = fixturePath("cli-warning-spec.json")
      const result = yield* runCliProcess(["--spec", spec, "--name", "CliClient"])

      Assert.strictEquals(result.exitCode, ChildProcessSpawner.ExitCode(0))
      Assert.includes(result.stdout, "export const make = <E, R>(")
      Assert.notIncludes(result.stdout, "WARNING [")
      Assert.notIncludes(result.stdout, "default-response-remapped")
      Assert.includes(
        result.stderr,
        "WARNING [default-response-remapped] GET /users/{id} (getUser): Default response was remapped to 2xx for the current HttpClient outputs."
      )
      Assert.notIncludes(result.stderr, "export const make = (")
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 30_000)
})
