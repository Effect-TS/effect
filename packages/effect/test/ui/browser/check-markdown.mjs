// The page eagerly imports guide.md, so the production HTML links its CSS
// even with Vite's default CSS splitting.
import { plugin } from "effect/ui/html/HtmlServerVite"
import { markdown } from "effect/ui/html/MarkdownVite"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright"
import { codeToTokens } from "shiki"
import { createBuilder, preview } from "vite"

const outDir = await mkdtemp(join(tmpdir(), "markdown-"))
const config = {
  root: join(import.meta.dirname, "markdown"),
  configFile: false,
  logLevel: "warn",
  build: { outDir, emptyOutDir: true }
}
let calls = 0
let chunks = 0
let server
let browser
try {
  const builder = await createBuilder({
    ...config,
    plugins: [
      markdown({
        async highlight({ value }) {
          calls++
          // This fixed input must tokenize fully even on a busy CI worker.
          const { fg, tokens } = await codeToTokens(value, { lang: "ts", theme: "github-light", tokenizeTimeLimit: 0 })
          return tokens.map((line) =>
            line.map(({ content, color }) => [content, color?.toLowerCase() === fg?.toLowerCase() ? "" : { color }])
          )
        }
      }),
      plugin({ entry: "/server.ts" }),
      {
        name: "check-client",
        generateBundle(_, bundle) {
          if (this.environment.name !== "client") return
          for (const entry of Object.values(bundle)) {
            if (entry.type !== "chunk") continue
            chunks++
            for (const id of entry.moduleIds) assert.doesNotMatch(id, /[/\\](?:@shikijs|shiki)[/\\]/)
          }
        }
      }
    ]
  })
  await builder.buildApp()
  assert.ok(chunks > 0)
  assert.equal(calls, 1)
  server = await preview({ ...config, preview: { host: "127.0.0.1", port: 0 } })
  const url = server.resolvedUrls.local[0]
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled })
    await page.goto(url)
    if (javaScriptEnabled) {
      await page.waitForSelector("#app[data-adopted]")
      assert.equal(await page.getAttribute("#app", "data-adopted"), "true")
    }
    assert.equal(await page.textContent("code"), "const less = 1 < 2")
    const keyword = page.locator("code span").first()
    assert.equal(await keyword.textContent(), "const")
    assert.ok((await page.locator("code span").allTextContents()).every((text) => text.trim()))
    assert.equal(await keyword.evaluate((span) => getComputedStyle(span).color), "rgb(215, 58, 73)")
    await page.close()
  }
} finally {
  await browser?.close()
  await server?.close()
  await rm(outDir, { recursive: true, force: true })
}
