import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("popover", async ({ browser, expect, failures, url }) => {
  let page
  let mode = ""
  // A new page for each layout, as Chromium can carry focus that left the
  // page across navigations.
  const load = async (order = "a,b,c,popup") => {
    await page?.close()
    page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    page.on("pageerror", (error) => failures.push("page error " + String(error)))
    await page.goto(url + "popover.html?order=" + order + mode)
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

  // The browser keeps Tab order for a popup in the top layer, and script for
  // one drawn in place.
  for (mode of ["", "&inplace"]) {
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

    // Native Tab steps into a closed shadow root after B, with one close request.
    await load("a,b,shadow,c,popup&hold")
    expect(await openFrom("b"), "Enter on B moves focus into the popup before a shadow root", await state())
    await page.keyboard.press("Tab")
    expect(await settles("shadow", true), "Tab from the popup goes on to the shadow root after B", await state())
    await page.keyboard.press("Shift+Tab")
    expect(await settles("close", true), "Shift+Tab from the shadow root goes back into the popup", await state())
    await page.waitForTimeout(100)
    const closes = await page.evaluate(() => globalThis.requests.close)
    expect(closes === 1, "Tab out of the popup and back asks to close once", closes)
  }
  mode = ""

  // Stops script can't list or focus at the popup's end.
  await load("a,b,c,popup&inner=shadow&hold")
  expect(await openFrom("b"), "Enter on B moves focus into a popup ending in a shadow root", await state())
  await page.keyboard.press("Tab")
  expect(await settles("inner", true), "Tab from Close goes on to the shadow root in the popup", await state())
  await page.keyboard.press("Tab")
  expect(await settles("c", true), "Tab from the popup's shadow root goes on to C", await state())

  await load("a,b,c,popup&inner=details&hold")
  expect(await openFrom("b"), "Enter on B moves focus into a popup ending in details", await state())
  await page.focus("#c")
  await page.keyboard.press("Shift+Tab")
  expect(await settles("inner", true), "Shift+Tab from C goes back to the details at the popup's end", await state())

  // A kept-mounted portal shows from its trigger again when it reopens.
  await load("a,b,c,popup&keep")
  await openFrom("b")
  await page.keyboard.press("Escape")
  expect(await settles("b", true), "Escape returns focus to B", await state())
  expect(await openFrom("b"), "Enter on B opens the kept popup again", await state())
  await page.keyboard.press("Shift+Tab")
  expect(await settles("b", true), "Shift+Tab from the reopened popup goes back to B", await state())

  // Showing the popup again keeps a toast viewport above it.
  const hit = () =>
    page.evaluate(() => {
      const box = document.getElementById("close").getBoundingClientRect()
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.id
    })
  await load("a,b,c,popup&toast")
  for (const id of ["b", "c"]) {
    expect(await openFrom(id), "Enter on " + id + " moves focus into a popup under toasts", await state())
    await page.waitForTimeout(100)
    const top = await hit()
    expect(top === "toasts", "The toast viewport stays above a popup opened from " + id, top)
  }

  // A modal popover isn't shown again from its trigger.
  await load("a,b,c,popup&modal")
  await page.evaluate(() => {
    globalThis.shows = 0
    document.addEventListener("beforetoggle", (event) => {
      if (event.newState === "open") globalThis.shows++
    }, true)
  })
  await openFrom("b")
  await page.waitForTimeout(100)
  const shows = await page.evaluate(() => globalThis.shows)
  expect(shows === 1, "A modal popover opened from B shows once", shows)
}, { root: import.meta.dirname })
