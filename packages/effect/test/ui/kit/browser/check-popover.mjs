import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("popover", async ({ browser, expect, failures, url }) => {
  let page
  // A new page for each run, as Chromium can carry focus that left the page
  // across navigations.
  const load = async (query = "", file = "popover.html") => {
    await page?.close()
    page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    page.on("pageerror", (error) => failures.push("page error " + String(error)))
    await page.goto(url + file + query)
  }

  const state = () =>
    page.evaluate(() => ({
      active: document.activeElement?.id || document.activeElement?.localName,
      open: document.getElementById("popup") !== null
    }))
  const settles = (active, open) =>
    page.waitForFunction(
      ([active, open]) =>
        (document.activeElement?.id || document.activeElement?.localName) ===
          active && (document.getElementById("popup") !== null) === open,
      [active, open],
      { timeout: 2000 }
    ).then(() => true, () => false)
  const openFrom = async (id) => {
    await page.focus("#" + id)
    await page.keyboard.press("Enter")
    return settles("close", true)
  }

  // The reported bug: the portal is drawn after detached triggers A, B, C.
  await load()
  expect(await openFrom("b"), "Enter on B moves focus into the popup", await state())
  await page.keyboard.press("Shift+Tab")
  expect(await settles("b", true), "Shift+Tab from the popup goes back to B", await state())
  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  expect(await settles("c", false), "Tab from the popup goes on to C and closes it", await state())
  expect(await openFrom("c"), "Enter on C moves focus into the popup", await state())
  await page.keyboard.press("Tab")
  expect(await settles("body", false), "Tab from the popup out of the page closes it", await state())

  await load()
  expect(await openFrom("a"), "Enter on A moves focus into the popup", await state())
  await page.keyboard.press("Shift+Tab")
  await page.keyboard.press("Shift+Tab")
  expect(await settles("body", false), "Shift+Tab from A out of the page closes it", await state())

  // The popup shows once from its trigger, and again from a new trigger it
  // switches to while open, each time below a toast viewport kept on top.
  await load("?toast&hold")
  await page.evaluate(() => {
    globalThis.shows = 0
    document.addEventListener("beforetoggle", (event) => {
      if (event.newState === "open" && event.target.id !== "toasts") globalThis.shows++
    }, true)
  })
  const shown = async () => {
    await page.waitForTimeout(100)
    return page.evaluate(() => {
      const box = document.getElementById("close").getBoundingClientRect()
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.id
      return { shows: globalThis.shows, top, trigger: document.querySelector("[aria-expanded=true]")?.id }
    })
  }
  expect(await openFrom("b"), "Enter on B moves focus into the popup", await state())
  const fromB = await shown()
  expect(fromB.shows === 1 && fromB.top === "toasts", "The popup open from B shows once, under the toasts", fromB)
  await page.focus("#c")
  await page.keyboard.press("Enter")
  const fromC = await shown()
  expect(
    fromC.shows === 2 && fromC.top === "toasts" && fromC.trigger === "c",
    "Enter on C switches the open popup to C and shows it again, under the toasts",
    fromC
  )
  await page.keyboard.press("Tab")
  expect(await settles("close", true), "Tab from C goes into the popup", await state())
  await page.keyboard.press("Shift+Tab")
  expect(await settles("c", true), "Shift+Tab from the popup goes back to C", await state())

  // `Html.popover`'s source, updated while the popover shows.
  await load("", "popover-source.html")
  const click = (id) => page.evaluate((id) => document.getElementById(id).click(), id)
  const tabFrom = async (id) => {
    await page.focus("#" + id)
    await page.keyboard.press("Tab")
    await page.waitForTimeout(50)
    return page.evaluate(() => document.activeElement?.id)
  }
  const top = () =>
    page.evaluate(() => document.elementFromPoint(400, 150)?.closest("[popover]")?.id)
  await page.waitForTimeout(100)
  let to = await tabFrom("b")
  expect(to === "inner", "Tab from B goes into the popover shown from it", to)
  await click("clear")
  to = await tabFrom("b")
  expect(to === "c", "With its source removed, Tab from B goes on to C", to)

  await load("", "popover-source.html")
  await click("upper-on")
  await page.waitForTimeout(50)
  let hit = await top()
  expect(hit === "upper", "The upper popover covers the lower one", hit)
  await click("to-c")
  await page.waitForTimeout(50)
  hit = await top()
  expect(hit === "upper", "A new source for the lower popover keeps the upper one above it", hit)
  await click("upper-off")
  await page.waitForTimeout(50)
  hit = await top()
  to = await tabFrom("c")
  expect(hit === "lower" && to === "inner", "Once the upper popover closes, Tab from C goes into the lower one", { hit, to })

  // An auto upper popover closes on light dismiss, without a render.
  await load("?auto", "popover-source.html")
  await click("upper-on")
  await page.waitForTimeout(50)
  await click("to-c")
  await page.waitForTimeout(50)
  hit = await top()
  expect(hit === "upper", "A new source for the lower popover keeps the auto popover above it", hit)
  await page.keyboard.press("Escape")
  await page.waitForTimeout(50)
  hit = await top()
  to = await tabFrom("c")
  expect(hit === "lower" && to === "inner", "Once Escape closes the auto popover, Tab from C goes into the lower one", { hit, to })
}, { root: import.meta.dirname })
