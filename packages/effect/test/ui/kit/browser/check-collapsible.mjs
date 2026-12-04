import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("collapsible", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  page.on("pageerror", (error) => failures.push("page error " + String(error)))

  await page.goto(url + "collapsible.html")
  await page.locator("#trigger").click()
  await page.waitForFunction(() => globalThis.settled.includes(true))
  // Let the open panel paint at `auto` height.
  await page.evaluate(() =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  )

  // A close under scheduler load still transitions the height from the
  // panel's measured size, not only the opacity.
  await page.evaluate(() => {
    globalThis.runs = []
    document.querySelector(".panel").addEventListener("transitionrun", (event) => {
      globalThis.runs.push(event.propertyName)
    })
    globalThis.unload = globalThis.load()
  })
  await page.locator("#trigger").click()
  await page.waitForFunction(() => globalThis.settled.includes(false))
  const runs = await page.evaluate(() => {
    globalThis.unload()
    return globalThis.runs
  })
  expect(runs.includes("height"), "A close under scheduler load transitions the height", runs)
}, { root: import.meta.dirname })
