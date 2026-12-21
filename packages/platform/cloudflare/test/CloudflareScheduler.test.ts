import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as esbuild from "esbuild"
import { Miniflare } from "miniflare"
import * as path from "node:path"

const sleep = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis))

const bundle = () =>
  esbuild.build({
    entryPoints: [path.join(import.meta.dirname, "fixtures/scheduler-worker.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    write: false,
    external: ["cloudflare:workers", "node:*"],
    alias: {
      "@effect/platform-cloudflare": path.join(import.meta.dirname, "../src")
    }
  }).then((result) => result.outputFiles[0].text)

// The tests share one Worker and count its pending timers, so they cannot run concurrently
describe("CloudflareScheduler", { concurrent: false }, () => {
  let miniflare: Miniflare
  const fetch = async (path: string) => {
    const response = await miniflare.dispatchFetch(`http://localhost${path}`)
    assert.strictEqual(response.status, 200)
    return response
  }

  beforeAll(async () => {
    miniflare = new Miniflare({
      modules: [{ type: "ESModule", path: "worker.mjs", contents: await bundle() }],
      compatibilityDate: "2026-07-01",
      durableObjects: { SINGLETON: { className: "ClusterSingleton", useSQLite: true } },
      compatibilityFlags: ["nodejs_compat"]
    })
  }, 30_000)

  afterAll(() => miniflare?.dispose())

  it("runs a Durable Object method with the scheduler installed by its initializer", async () => {
    assert.isTrue(await (await fetch("/singleton-scheduler")).json())
  })

  it("resumes a fiber woken by another request in its owner, which stays open until then", async () => {
    await fetch("/park")
    // The owner has responded and has no work of its own
    await sleep(100)
    assert.deepStrictEqual(await (await fetch("/log")).json(), { log: [], exited: false, timers: 1 })
    await fetch("/wake")
    let body: any
    for (let i = 0; i < 100 && !body?.exited; i++) {
      await sleep(20)
      body = await (await fetch("/log")).json()
    }
    assert.deepStrictEqual(body, { log: [{ store: "owner", io: "owner" }], exited: true, timers: 0 })
  })

  it("runs work queued in global scope", async () => {
    assert.strictEqual(await (await fetch("/global-scope")).json(), "Success")
  })

  it("wakes Queue, Semaphore and Latch waiters from a request that responds at once", async () => {
    await fetch("/park-waiters")
    await sleep(100)
    await fetch("/wake-waiters")
    let body: any
    for (let i = 0; i < 50 && !body?.every((tag: string) => tag === "Success"); i++) {
      await sleep(20)
      body = await (await fetch("/waiters")).json()
    }
    assert.deepStrictEqual(body, ["Success", "Success", "Success"])
  })
})
