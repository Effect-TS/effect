import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("popover", async ({ browser, expect, failures, url }) => {
  let page
  // A new page for each layout, as Chromium can carry focus that left the
  // page across navigations.
  const load = async (order = "a,b,c,popup") => {
    await page?.close()
    page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    page.on("pageerror", (error) => failures.push("page error " + String(error)))
    await page.goto(url + "popover.html?order=" + order)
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

  // Tab order places a non-modal popup right after its active trigger,
  // though its portal is drawn after the other triggers.
  await load()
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

  // Shift+Tab from the first trigger leaves the page and closes the popup.
  await load()
  expect(await openFrom("a"), "Enter on A moves focus into the popup", await state())
  await page.keyboard.press("Shift+Tab")
  expect(await settles("a", true), "Shift+Tab from the popup goes back to A", await state())
  await page.keyboard.press("Shift+Tab")
  expect(await settles("body", false), "Shift+Tab from A out of the page closes it", await state())

  // A portal drawn before the last trigger: Tab past the popup leaves the
  // page rather than going back to the trigger.
  await load("a,popup,b")
  expect(await openFrom("b"), "Enter on B before its portal moves focus into the popup", await state())
  await page.keyboard.press("Tab")
  expect(await settles("body", false), "Tab from a popup drawn before its last trigger leaves the page", await state())

  // Tab from the popup reaches a `<details>` after the trigger, which script
  // can't focus in Chromium.
  await load("a,b,details,c,popup")
  expect(await openFrom("b"), "Enter on B moves focus into the popup before details", await state())
  await page.keyboard.press("Tab")
  expect(await settles("details", false), "Tab from the popup goes on to the details after B", await state())

  // An owner that keeps the popover open hears one close request for one Tab.
  await load("a,b,details,c,popup&hold")
  expect(await openFrom("b"), "Enter on B moves focus into a held popup", await state())
  await page.keyboard.press("Tab")
  const held = await settles("details", true)
  await page.waitForTimeout(300)
  const closes = await page.evaluate(() => globalThis.requests.close)
  expect(held && closes === 1, "Tab from a held popup to the details asks to close once", { closes, ...await state() })

  // Tab from the popup reaches a stop in a closed shadow root after B, and
  // Shift+Tab from it goes back into the popup.
  await load("a,b,shadow,c,popup&hold")
  expect(await openFrom("b"), "Enter on B moves focus into the popup before a shadow root", await state())
  await page.keyboard.press("Tab")
  expect(await settles("shadow", true), "Tab from the popup goes on to the shadow root's button after B", await state())
  await page.keyboard.press("Shift+Tab")
  expect(await settles("close", true), "Shift+Tab from the shadow root's button goes back into the popup", await state())
  await page.waitForTimeout(300)
  const shadowCloses = await page.evaluate(() => globalThis.requests.close)
  expect(shadowCloses === 1, "Tab out of the popup and back asks to close once", shadowCloses)
}, { root: import.meta.dirname })
