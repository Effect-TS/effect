import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"

// The checker runs in its own process.
it("proves the Effect runtime from its source and the JavaScript spec", async () => {
  const { output, status } = await new Promise<{ status: number | null; output: string }>((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../proofs/run.ts", import.meta.url))])
    let output = ""
    child.stdout.on("data", (data) => output += data)
    child.stderr.on("data", (data) => output += data)
    child.on("close", (status) => resolve({ status, output }))
  })
  expect(output).not.toContain("NOT PROVED")
  expect(status).toBe(0)
}, 600_000)
