import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("virtual-list", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage()
  page.on("pageerror", (error) => failures.push("page error " + String(error)))
  await page.goto(url + "virtual-list.html")
  const viewport = page.locator("#viewport")
  await viewport.evaluate((v) => v.scrollTop = v.scrollHeight)
  await page.waitForFunction(() => globalThis.scrolls.at(-1)?.atEnd && !globalThis.scrolls.at(-1).scrolling)

  await viewport.evaluate((v) => {
    globalThis.scrolls.length = 0
    // Grow the last row during delivery of the scroll queued by the shrinking rows.
    v.addEventListener("scroll", () => {
      v.querySelector('[data-index="7"]').style.height = "200px"
    }, { capture: true, once: true })
    v.style.setProperty("--row", "90px")
  })
  const followed = await page.waitForFunction(() => {
    const v = document.getElementById("viewport")
    return v.querySelector('[data-index="7"]')?.offsetHeight === 200 &&
      v.scrollTop === v.scrollHeight - v.clientHeight && globalThis.scrolls.at(-1)?.scrolling === false
  }, undefined, { timeout: 3000 }).then(() => true, () => false)
  const gap = await viewport.evaluate((v) => v.scrollHeight - v.clientHeight - v.scrollTop)
  expect(followed, "The viewport follows the row to the new end", gap)
  const atEnd = await page.evaluate(() => globalThis.scrolls.map((event) => event.atEnd))
  expect(atEnd.every(Boolean), "Every Scrolled event stays at the end", atEnd)
}, { root: import.meta.dirname })
