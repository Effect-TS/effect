// A page from `HtmlServer.renderToStream` in Chromium, over a real response
// that stays open: when it hydrates, what the late result does, and what a
// chunk split across packets or a cut connection leaves.
import { Effect, Stream } from "effect"
import { HtmlServer } from "effect/ui/html"
import { build } from "esbuild"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright"
import { App, layerApi } from "./stream-app.ts"

const slowMillis = 1500
const template = `<!doctype html>
<html>
  <head><meta charset="utf-8"><link rel="icon" href="data:,"><script type="module" src="/client.js"></script></head>
  <body><div id="app"><!--app-html--></div></body>
</html>`

const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./stream.ts", import.meta.url))],
  bundle: true,
  write: false,
  format: "esm",
  target: "es2023",
  logLevel: "silent"
})

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const interrupted = []

/** Writes the page part by part. `mode` says what happens to the late chunk. */
const respond = (mode, response) =>
  Effect.gen(function*() {
    const page = yield* HtmlServer.renderToStream(App, {}, { budget: "50 millis", deadline: mode === "cut" ? "2 seconds" : "10 seconds" })
    const parts = HtmlServer.streamDocument(HtmlServer.document(template, page), page.late)
    yield* Stream.runForEach(parts, (part) =>
      Effect.promise(async () => {
        if (!part.startsWith("<script type=\"application/json\" data-eui-late")) return void response.write(part)
        if (mode === "cut") {
          response.write(part.slice(0, part.length / 2))
          await pause(50)
          return void response.destroy()
        }
        if (mode !== "split") return void response.write(part)
        for (let at = 0; at < part.length; at += 40) {
          response.write(part.slice(at, at + 40))
          await pause(20)
        }
      }))
    response.end()
  }).pipe(
    Effect.scoped,
    Effect.provide(layerApi((id) =>
      id === "fast"
        ? Effect.succeed("1,204 today")
        : mode === "leave"
        ? Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted.push(id))))
        : Effect.as(Effect.sleep(slowMillis), "</script><b>EMEA</b> 41% [\"]\"]")
    ))
  )

const server = createServer((request, response) => {
  if (request.url === "/client.js") {
    response.writeHead(200, { "content-type": "text/javascript" })
    return response.end(bundle.outputFiles[0].text)
  }
  response.writeHead(200, {
    "content-type": "text/html",
    "content-security-policy": "default-src 'self'; script-src 'self'; img-src data:"
  })
  const client = new AbortController()
  response.on("close", () => client.abort())
  Effect.runPromise(respond(request.url.slice(1), response), { signal: client.signal }).catch(() => {})
})
await new Promise((resolve) => server.listen(0, resolve))
const origin = `http://localhost:${server.address().port}`

const at = process.argv.indexOf("--executable")
const browser = await chromium.launch({
  executablePath: at >= 0 ? process.argv[at + 1] : process.env.CHROMIUM
})
const failures = []
const expect = (ok, what, detail) => {
  if (!ok) failures.push(`${what} ${JSON.stringify(detail)}`)
}
// Not `waitForFunction`, whose `eval` the page's Content Security Policy blocks.
const until = async (page, what, ready, argument) => {
  for (const end = Date.now() + 5000; Date.now() < end; await pause(10)) {
    if (await page.evaluate(ready, argument)) return
  }
  throw new Error(`timed out: ${what}`)
}
const isLive = (page) => until(page, "hydration", () => globalThis.hydratedAt !== undefined)
const shows = (page, value) => until(page, value, (value) => document.getElementById("slow")?.textContent === value, value)

try {
  const visit = async (mode) => {
    const page = await browser.newPage()
    page.on("pageerror", (error) => failures.push(`${mode}: page error ${error}`))
    page.on("console", (message) => {
      if (message.type() === "error" && mode !== "cut") failures.push(`${mode}: ${message.text()}`)
    })
    await page.goto(`${origin}/${mode}`, { waitUntil: "commit" })
    return page
  }
  await Promise.all([
    (async () => {
      for (const mode of ["whole", "split"]) {
        const page = await visit(mode)
        await isLive(page)
        await page.evaluate(() => document.querySelector("button").click())
        await pause(50)
        const early = await page.evaluate(() => ({
          readyState: document.readyState,
          fast: document.getElementById("fast").textContent,
          slow: document.getElementById("slow").textContent,
          button: document.querySelector("button").textContent
        }))
        expect(
          early.readyState === "loading" && early.fast === "1,204 today" && early.slow === "Loading…" &&
            early.button === "Clicked 1",
          `${mode}: the page is live while the response is open`,
          early
        )
        await page.evaluate(() => globalThis.node = document.getElementById("slow"))
        await shows(page, "</script><b>EMEA</b> 41% [\"]\"]")
        const late = await page.evaluate(() => ({
          fetched: globalThis.fetched,
          kept: globalThis.node === document.getElementById("slow"),
          button: document.querySelector("button").textContent
        }))
        expect(
          late.fetched.length === 0 && late.kept && late.button === "Clicked 1",
          `${mode}: the late result shows on the same node, without a fetch`,
          late
        )
      }
    })(),
    (async () => {
      const page = await visit("cut")
      await shows(page, "slow from the browser")
      const fetched = await page.evaluate(() => globalThis.fetched)
      expect(fetched.join() === "slow", "a cut response leaves the query to the browser, once", fetched)
    })(),
    (async () => {
      const page = await visit("leave")
      await isLive(page)
      await page.close()
      for (let tries = 0; tries < 50 && interrupted.length === 0; tries++) await pause(20)
      expect(interrupted.join() === "slow", "leaving the page interrupts the server's fetch", interrupted)
    })()
  ])
} catch (error) {
  failures.push(String(error).split("\n")[0])
} finally {
  await browser.close()
  server.close()
  server.closeAllConnections()
}

if (failures.length > 0) {
  console.error(failures.join("\n"))
  process.exit(1)
}
console.log("check-stream: ok")
