import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("popover", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  page.on("pageerror", (error) => failures.push("page error " + String(error)))
  await page.goto(url + "popover.html")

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

  // Tab order places a non-modal popup right after its active trigger,
  // though its portal is drawn after the other triggers.
  expect(await openFrom("b"), "Enter on B moves focus into the popup", await state())
  await page.keyboard.press("Shift+Tab")
  expect(await settles("b", true), "Shift+Tab from the popup goes back to B", await state())
  await page.keyboard.press("Tab")
  expect(await settles("close", true), "Tab from B goes into the popup", await state())
  await page.focus("#popup")
  await page.keyboard.press("Shift+Tab")
  expect(await settles("b", true), "Shift+Tab from the popup itself goes back to B", await state())
  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  expect(await settles("c", false), "Tab from the popup goes on to C and closes it", await state())

  // Tab past the page's last stop leaves the document and closes the popup
  // without returning focus to its trigger.
  expect(await openFrom("c"), "Enter on C moves focus into the popup", await state())
  await page.keyboard.press("Tab")
  expect(await settles("body", false), "Tab from the popup out of the page closes it", await state())
}, { root: import.meta.dirname })
