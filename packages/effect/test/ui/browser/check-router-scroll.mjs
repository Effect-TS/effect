import { run } from "./run.mts"

/** Waits for the navigation to `url` to settle, and reports the document. */
const landed = async (page, url) => {
  await page.waitForFunction((url) => document.body.dataset.settled === url, url)
  return page.evaluate(() => ({
    scrollY: window.scrollY,
    navigation: performance.getEntriesByType("navigation")[0].type,
    // Set on the document that was left: a page restored from the back/forward cache still has it.
    cached: globalThis.left === true
  }))
}
const leave = (page, y) =>
  page.evaluate((y) => {
    window.scrollTo(0, y)
    globalThis.left = true
  }, y)

await run("router-scroll", `<div id="root"></div>`, async (page, expect) => {
  await landed(page, "/")
  await leave(page, 300)
  await page.evaluate(() => document.querySelector("a").click())
  const pushed = await landed(page, "/people/1")
  expect(pushed.scrollY === 0, "a push goes to the top", pushed)

  await leave(page, 600)
  await page.reload()
  const reloaded = await landed(page, "/people/1")
  expect(
    reloaded.scrollY === 600 && reloaded.navigation === "reload" && !reloaded.cached,
    "a reload restores the position once the page settles",
    reloaded
  )

  await leave(page, 900)
  await page.goto("http://check.test/people/2")
  await landed(page, "/people/2")
  await page.goBack()
  const back = await landed(page, "/people/1")
  expect(
    back.scrollY === 900 && back.navigation === "back_forward" && !back.cached,
    "back to an entry whose document is gone restores its position",
    back
  )

  await page.goBack()
  const home = await landed(page, "/")
  expect(
    home.scrollY === 300 && home.navigation === "back_forward" && !home.cached,
    "back to an entry left before the reload restores its position",
    home
  )
}, {
  // Keeps the pages out of the back/forward cache, as for most pages with private data.
  "cache-control": "no-store"
})
