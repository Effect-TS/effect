import { assert, describe, it } from "@effect/vitest"
import * as ChildProcess from "node:child_process"
import * as Fs from "node:fs"
import * as Http from "node:http"
import type { AddressInfo } from "node:net"
import * as Os from "node:os"
import * as Path from "node:path"

const repoRoot = Path.resolve(import.meta.dirname, "..")
const headSha = "17963463ddd523d1b3fd6df539f91b0a6df79367"
const mergeSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const prNumber = 12170
const headBranch = "test/efl-685"
const publicPackages = ["@effect-snapshot-test/pkg-a", "@effect-snapshot-test/pkg-b"] as const

const readCreateSnapshotCommand = (): string => {
  const workflow = Fs.readFileSync(Path.join(repoRoot, ".github/workflows/snapshot.yml"), "utf8")
  const match = /- name: Create snapshot\n(?: +id: .*\n)? +run: (\w.*)/.exec(workflow)
  if (match === null) {
    throw new Error("Could not find the 'Create snapshot' command in .github/workflows/snapshot.yml")
  }
  return match[1]
}

interface MockServerOptions {
  readonly publishMode: "post-commit-500" | "pre-commit-500-invalidated" | "normal"
  readonly initialPackages?: ReadonlyArray<string>
  readonly initialCursors?: ReadonlyArray<string>
  /** Answers every request to this endpoint with 403. */
  readonly forbiddenEndpoint?: "/check" | "/publish"
  /** Answers every preview lookup with 200 and these headers. */
  readonly previewHeaders?: Record<string, string>
}

interface MockServer {
  readonly url: string
  readonly publishRequests: Array<{ readonly key: string; readonly status: number }>
  readonly close: () => Promise<void>
}

const startMockPkgPrNewServer = async (options: MockServerOptions): Promise<MockServer> => {
  const seenKeys = new Set<string>()
  const activeWorkflows = new Set<string>()
  const storedPackages = new Set<string>(
    (options.initialPackages ?? []).map((pkg) => `${headSha}:${pkg}`)
  )
  const cursors = new Map<string, string>(
    (options.initialCursors ?? []).map((ref) => [ref, headSha])
  )
  const publishRequests: Array<{ readonly key: string; readonly status: number }> = []

  const sendJson = (res: Http.ServerResponse, status: number, body: unknown) => {
    const payload = JSON.stringify(body)
    res.writeHead(status, { "content-type": "application/json", connection: "close" })
    res.end(payload)
  }

  const server = Http.createServer(async (req, res) => {
    const method = req.method ?? "GET"
    const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0])

    if (method === "POST" && urlPath === options.forbiddenEndpoint) {
      // Drain the payload before responding so the client does not see EPIPE.
      for await (const _chunk of req) {
        // discard
      }
      sendJson(res, 403, { statusCode: 403, message: "Forbidden" })
      return
    }

    if (method === "POST" && urlPath === "/check") {
      let raw = ""
      for await (const chunk of req) raw += String(chunk)
      const { key } = JSON.parse(raw) as { readonly key: string }
      if (!seenKeys.has(key)) {
        seenKeys.add(key)
        activeWorkflows.add(key)
      }
      if (!activeWorkflows.has(key)) {
        sendJson(res, 404, {
          url: "/check",
          statusCode: 404,
          statusMessage: "Not Found",
          message: `There is no workflow defined for ${key}`,
          stack: ""
        })
        return
      }
      sendJson(res, 200, { sha: headSha })
      return
    }

    if (method === "POST" && urlPath === "/publish") {
      // Drain multipart payload before responding so the client does not see EPIPE.
      for await (const _chunk of req) {
        // discard
      }
      const key = String(req.headers["sb-key"] ?? "")
      const shasums = JSON.parse(String(req.headers["sb-shasums"] ?? "{}")) as Record<string, string>
      const packageNames = Object.keys(shasums)

      if (!activeWorkflows.has(key)) {
        publishRequests.push({ key, status: 404 })
        sendJson(res, 404, {
          url: "/publish",
          statusCode: 404,
          statusMessage: "Not Found",
          message: `There is no workflow defined for ${key}`,
          stack: ""
        })
        return
      }

      for (const packageName of packageNames) {
        if (storedPackages.has(`${headSha}:${packageName}`)) {
          publishRequests.push({ key, status: 409 })
          sendJson(res, 409, {
            url: "/publish",
            statusCode: 409,
            statusMessage: "",
            message: `Package already exists for ${packageName}@${headSha}. Commit previews are immutable.`,
            stack: ""
          })
          return
        }
      }

      if (options.publishMode === "post-commit-500") {
        for (const packageName of packageNames) {
          storedPackages.add(`${headSha}:${packageName}`)
        }
        cursors.set(String(prNumber), headSha)
        cursors.set(headBranch, headSha)
        activeWorkflows.delete(key)
        publishRequests.push({ key, status: 500 })
        sendJson(res, 500, {
          statusCode: 500,
          statusMessage: "Internal Server Error",
          data: {
            error: true,
            message: "GitHub check-runs request failed",
            type: "publish_error"
          }
        })
        return
      }

      if (options.publishMode === "pre-commit-500-invalidated") {
        activeWorkflows.delete(key)
        publishRequests.push({ key, status: 500 })
        sendJson(res, 500, {
          statusCode: 500,
          statusMessage: "Internal Server Error",
          data: {
            error: true,
            message: "Storage error before commit",
            type: "publish_error"
          }
        })
        return
      }

      for (const packageName of packageNames) {
        storedPackages.add(`${headSha}:${packageName}`)
      }
      cursors.set(String(prNumber), headSha)
      cursors.set(headBranch, headSha)
      activeWorkflows.delete(key)
      publishRequests.push({ key, status: 200 })
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      sendJson(res, 200, {
        ok: true,
        urls: packageNames.map((name) => `${origin}/Effect-TS/effect/${name}@${headSha}`),
        debug: {}
      })
      return
    }

    if (method === "HEAD" && options.previewHeaders !== undefined) {
      res.writeHead(200, { ...options.previewHeaders, connection: "close" })
      res.end()
      return
    }

    if (method === "GET" || method === "HEAD") {
      const prefix = "/Effect-TS/effect/"
      if (urlPath.startsWith(prefix)) {
        const rest = urlPath.slice(prefix.length).replace(/\.tgz$/, "")
        const atIndex = rest.lastIndexOf("@")
        if (atIndex > 0) {
          const packageName = rest.slice(0, atIndex)
          const refOrSha = rest.slice(atIndex + 1)
          const resolvedSha = refOrSha === headSha || (refOrSha.length >= 7 && headSha.startsWith(refOrSha))
            ? headSha
            : (cursors.get(refOrSha) ?? refOrSha)
          const headers = {
            "x-commit-key": `Effect-TS:effect:${resolvedSha}`,
            "x-pkg-name-key": packageName.replace(/\//g, ":"),
            connection: "close"
          }
          if (storedPackages.has(`${resolvedSha}:${packageName}`)) {
            res.writeHead(200, { ...headers, "content-type": "application/tar+gzip" })
            res.end(method === "HEAD" ? undefined : Buffer.from("tarball"))
            return
          }
          res.writeHead(404, { ...headers, "content-type": "application/json" })
          res.end(method === "HEAD" ? undefined : JSON.stringify({ statusCode: 404, message: "Not Found" }))
          return
        }
      }
    }

    sendJson(res, 404, { statusCode: 404, message: "Not Found" })
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    publishRequests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        if (!server.listening) {
          resolve()
          return
        }
        server.close((err) => (err ? reject(err) : resolve()))
        server.closeAllConnections?.()
      })
  }
}

const runCreateSnapshotStep = async (
  apiUrl: string,
  attempt: number
): Promise<{ readonly exitCode: number; readonly output: string }> => {
  const command = readCreateSnapshotCommand()
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "effect-snapshot-test-"))
  const scriptsLink = Path.join(tmpDir, "scripts")
  try {
    const rootPkg = JSON.parse(Fs.readFileSync(Path.join(repoRoot, "package.json"), "utf8")) as {
      readonly scripts?: Record<string, string>
    }
    const { prepare: _prepare, ...scripts } = rootPkg.scripts ?? {}
    Fs.writeFileSync(
      Path.join(tmpDir, "package.json"),
      JSON.stringify({
        private: true,
        type: "module",
        scripts
      })
    )
    Fs.symlinkSync(Path.join(repoRoot, "scripts"), scriptsLink)

    for (const dir of ["atom", "ai", "chat", "platform", "sql", "tools", "ui"]) {
      Fs.mkdirSync(Path.join(tmpDir, "packages", dir), { recursive: true })
    }

    const writeFixturePackage = (relDir: string, pkgJson: Record<string, unknown>) => {
      const dir = Path.join(tmpDir, relDir)
      Fs.mkdirSync(dir, { recursive: true })
      Fs.writeFileSync(Path.join(dir, "package.json"), JSON.stringify(pkgJson, null, 2))
      Fs.writeFileSync(Path.join(dir, "index.js"), "export const ok = true\n")
    }

    writeFixturePackage("packages/fixture-a", {
      name: publicPackages[0],
      version: "0.0.0",
      main: "index.js"
    })
    writeFixturePackage("packages/ai/fixture-b", {
      name: publicPackages[1],
      version: "0.0.0",
      main: "index.js"
    })
    writeFixturePackage("packages/tools/private-pkg", {
      name: "@effect-snapshot-test/private-pkg",
      version: "0.0.0",
      private: true
    })

    const eventPath = Path.join(tmpDir, "event.json")
    Fs.writeFileSync(
      eventPath,
      JSON.stringify({
        number: prNumber,
        pull_request: {
          number: prNumber,
          head: { sha: headSha, ref: headBranch, repo: { full_name: "Effect-TS/effect" } }
        }
      })
    )
    const outputPath = Path.join(tmpDir, "github-output.txt")
    Fs.writeFileSync(outputPath, "")

    return await new Promise((resolve, reject) => {
      const child = ChildProcess.spawn("bash", ["-e", "-c", command], {
        cwd: tmpDir,
        env: {
          ...process.env,
          PATH: `${Path.join(repoRoot, "node_modules/.bin")}${Path.delimiter}${process.env.PATH ?? ""}`,
          npm_config_verify_deps_before_run: "false",
          pnpm_config_verify_deps_before_run: "false",
          API_URL: apiUrl,
          GITHUB_ACTIONS: "true",
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_EVENT_PATH: eventPath,
          GITHUB_REPOSITORY: "Effect-TS/effect",
          GITHUB_RUN_ID: "50979942115",
          GITHUB_RUN_ATTEMPT: String(attempt),
          GITHUB_ACTOR_ID: "12345",
          GITHUB_REF: `refs/pull/${prNumber}/merge`,
          GITHUB_REF_NAME: `${prNumber}/merge`,
          GITHUB_HEAD_REF: headBranch,
          GITHUB_BASE_REF: "main",
          GITHUB_SHA: mergeSha,
          GITHUB_OUTPUT: outputPath
        },
        stdio: ["ignore", "pipe", "pipe"]
      })
      let output = ""
      child.stdout.on("data", (chunk) => {
        output += String(chunk)
      })
      child.stderr.on("data", (chunk) => {
        output += String(chunk)
      })
      child.on("error", reject)
      child.on("close", (code) => {
        resolve({ exitCode: code ?? 1, output })
      })
    })
  } finally {
    try {
      Fs.unlinkSync(scriptsLink)
    } catch {
      // ignore if not created
    }
    Fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

describe("Snapshot workflow Create snapshot step", () => {
  it("recovers when /publish returns 500 after committing packages and retries to 404", async () => {
    const server = await startMockPkgPrNewServer({ publishMode: "post-commit-500" })
    try {
      const result = await runCreateSnapshotStep(server.url, 1)
      assert.deepStrictEqual(
        server.publishRequests.map((request) => request.status),
        [500, 404]
      )
      assert.strictEqual(result.exitCode, 0, result.output)
      assert.notInclude(result.output, "Could not confirm")
    } finally {
      await server.close()
    }
  }, 15_000)

  it(
    "recovers on re-run when /publish returns 409 because all packages already exist, and warns about stale refs",
    async () => {
      const server = await startMockPkgPrNewServer({
        publishMode: "normal",
        initialPackages: publicPackages,
        initialCursors: [String(prNumber)]
      })
      try {
        const result = await runCreateSnapshotStep(server.url, 2)
        assert.strictEqual(result.exitCode, 0, result.output)
        assert.include(result.output, `Could not confirm that snapshots for "${headBranch}"`)
        assert.notInclude(result.output, `Could not confirm that snapshots for "${prNumber}"`)
      } finally {
        await server.close()
      }
    },
    15_000
  )

  it("preserves failure when /publish fails without every package published", async () => {
    const missingServer = await startMockPkgPrNewServer({ publishMode: "pre-commit-500-invalidated" })
    try {
      const result = await runCreateSnapshotStep(missingServer.url, 1)
      assert.deepStrictEqual(
        missingServer.publishRequests.map((request) => request.status),
        [500, 404],
        result.output
      )
      assert.notStrictEqual(result.exitCode, 0, "expected failure when packages were never stored")
    } finally {
      await missingServer.close()
    }

    const partialServer = await startMockPkgPrNewServer({
      publishMode: "normal",
      initialPackages: [publicPackages[0]]
    })
    try {
      const result = await runCreateSnapshotStep(partialServer.url, 2)
      assert.deepStrictEqual(
        partialServer.publishRequests.map((request) => request.status),
        [409],
        result.output
      )
      assert.notStrictEqual(result.exitCode, 0, "expected failure when only a subset of packages was published")
    } finally {
      await partialServer.close()
    }
  }, 20_000)

  it.each(
    [
      { name: "/check is forbidden", options: { forbiddenEndpoint: "/check" } },
      { name: "/publish is forbidden", options: { forbiddenEndpoint: "/publish" } },
      { name: "previews are not identified", options: { previewHeaders: { "content-type": "text/html" } } },
      {
        name: "previews belong to another commit",
        options: {
          previewHeaders: {
            "x-commit-key": `Effect-TS:effect:${mergeSha}`,
            "x-pkg-name-key": publicPackages[0].replace("/", ":")
          }
        }
      }
    ] as const
  )("preserves failure on re-run when $name", async ({ options }) => {
    const server = await startMockPkgPrNewServer({
      publishMode: "normal",
      initialPackages: publicPackages,
      initialCursors: [String(prNumber), headBranch],
      ...options
    })
    try {
      const result = await runCreateSnapshotStep(server.url, 2)
      assert.notStrictEqual(result.exitCode, 0, result.output)
    } finally {
      await server.close()
    }
  }, 15_000)
})
