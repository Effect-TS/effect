// Checks that check-viewer.mjs still exercises the viewer when port 47790 is
// occupied and across concurrent runs.
// Build the page first: `pnpm --filter @effect/ui-devtools build-viewer`.
import { spawn } from "node:child_process"
import { createServer } from "node:net"
import { fileURLToPath } from "node:url"

const check = fileURLToPath(new URL("check-viewer.mjs", import.meta.url))
const args = process.argv.slice(2)

const occupy = (port) =>
  new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      socket.destroy()
    })
    server.once("error", (error) => {
      if (error?.code === "EADDRINUSE") {
        resolve(undefined)
        return
      }
      reject(error)
    })
    server.listen(port, "127.0.0.1", () => resolve(server))
  })

const close = (server) =>
  server === undefined
    ? Promise.resolve()
    : new Promise((resolve) => server.close(() => resolve()))

const runViewer = () =>
  new Promise((resolve) => {
    // The check leads its own process group, so a timeout can also kill the
    // server and terminal app. They hold its stderr open, which delays "close".
    const child = spawn(process.execPath, [check, ...args], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"]
    })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      stdout += chunk
    })
    child.stderr.on("data", (chunk) => {
      stderr += chunk
    })
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch (error) {
        // The whole group has already exited.
        if (error?.code !== "ESRCH") throw error
      }
    }, 30_000)
    child.once("error", (error) => {
      finish({
        code: null,
        signal: null,
        timedOut,
        stdout,
        stderr: stderr + String(error)
      })
    })
    child.once("close", (code, signal) => {
      finish({ code, signal, timedOut, stdout, stderr })
    })
  })

const failures = []
const expect = (ok, what, detail) => {
  if (!ok) failures.push(what + " " + JSON.stringify(detail))
}

const blocker = await occupy(47790)
try {
  const runs = await Promise.all([runViewer(), runViewer()])
  for (const [index, result] of runs.entries()) {
    expect(
      !result.timedOut &&
        result.code === 0 &&
        /\bviewer: ok\b/.test(result.stdout),
      `concurrent viewer check #${index + 1} succeeds while port 47790 is occupied`,
      {
        code: result.code,
        signal: result.signal,
        timedOut: result.timedOut,
        stdout: result.stdout.trim(),
        stderr: result.stderr.trim().slice(0, 400)
      }
    )
  }
} catch (error) {
  failures.push(String(error).split("\n")[0])
} finally {
  await close(blocker)
}

for (const failure of failures) console.log(failure)
console.log(
  failures.length === 0
    ? "viewer-port: ok"
    : "viewer-port: " + failures.length + " failed"
)
if (failures.length > 0) process.exitCode = 1
