import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { compile } from "../src/compiler/compile.ts"
import { UnprovedContract } from "../src/compiler/run.ts"
import { contractWorld } from "../src/contracts.ts"
import { client } from "./toy/contracts.ts"

// The checker runs in its own process.
const run = (script: string) =>
  new Promise<{ status: number | null; output: string }>((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(script, import.meta.url))])
    let output = ""
    child.stdout.on("data", (d) => output += d)
    child.stderr.on("data", (d) => output += d)
    child.on("close", (status) => resolve({ status, output }))
  })

it("proves the contracts of a small program", async () => {
  expect(await run("./toy/contracts.ts")).toMatchObject({ status: 0, output: expect.not.stringContaining("NOT") })
}, 30_000)

it("proves the contracts of the Effect runtime", async () => {
  expect(await run("../effect/contracts.ts")).toMatchObject({ status: 0, output: expect.not.stringContaining("NOT") })
}, 60_000)

it("replaces a call of a constructor by its name, once its contracts are proved", () => {
  const twice = client.contracts.find((c) => c.title === "twice")!
  const compiled = compile(contractWorld(client, () => true), twice.name, twice.enter)
  expect(compiled.substituted).toEqual(["packages/tla/test/toy/program#pair"])
  // Its code did not run.
  expect([...compiled.code.keys()]).toEqual(["packages/tla/test/toy/program#twice"])
  expect(() => compile(contractWorld(client, () => false), twice.name, twice.enter)).toThrow(UnprovedContract)
})
