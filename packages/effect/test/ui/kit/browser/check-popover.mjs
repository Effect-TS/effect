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
  }
  mode = ""

  // Tab from Close reaches a stop in a closed shadow root at the popup's end
  // before it goes on to C.
  await load("a,b,c,popup&inner=shadow&hold")
  expect(await openFrom("b"), "Enter on B moves focus into a popup ending in a shadow root", await state())
  await page.keyboard.press("Tab")
  expect(await settles("inner", true), "Tab from Close goes on to the shadow root's button in the popup", await state())
  await page.keyboard.press("Tab")
  expect(await settles("c", true), "Tab from the popup's shadow root goes on to C", await state())

  // Shift+Tab from C enters the popup at a `<details>` that script can't focus.
  await load("a,b,c,popup&inner=details&hold")
  expect(await openFrom("b"), "Enter on B moves focus into a popup ending in details", await state())
  await page.focus("#c")
  await page.keyboard.press("Shift+Tab")
  expect(await settles("inner", true), "Shift+Tab from C goes back to the details at the popup's end", await state())

  // A portal kept mounted shows from its trigger again when it reopens.
  await load("a,b,c,popup&keep")
  expect(await openFrom("b"), "Enter on B moves focus into a kept popup", await state())
  await page.keyboard.press("Escape")
  expect(await settles("b", true), "Escape returns focus to B", await state())
  expect(await openFrom("b"), "Enter on B opens the kept popup again", await state())
  await page.keyboard.press("Shift+Tab")
  expect(await settles("b", true), "Shift+Tab from the reopened popup goes back to B", await state())

  // A popup shown from its trigger stays below a toast viewport kept on top,
  // also after it switches to another trigger.
  const hit = () =>
    page.evaluate(() => {
      const box = document.getElementById("close").getBoundingClientRect()
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.id
    })
  await load("a,b,c,popup&toast")
  expect(await openFrom("b"), "Enter on B moves focus into a popup under a toast viewport", await state())
  await page.waitForTimeout(100)
  const first = await hit()
  expect(first === "toasts", "The toast viewport stays above a popup opened from B", first)
  expect(await openFrom("c"), "Enter on C moves the popup to C under a toast viewport", await state())
  await page.waitForTimeout(100)
  const switched = await hit()
  expect(switched === "toasts", "The toast viewport stays above a popup switched to C", switched)

  // Only a non-modal popup is shown again from its trigger, which the page
  // sees as a second `beforetoggle` to open.
  for (const [query, shows] of [["", 2], ["&modal", 1]]) {
    await load("a,b,c,popup" + query)
    await page.evaluate(() => {
      globalThis.shows = 0
      document.addEventListener("beforetoggle", (event) => {
        if (event.newState === "open" && event.target.id !== "toasts") globalThis.shows++
      }, true)
    })
    await openFrom("b")
    await page.waitForTimeout(100)
    const count = await page.evaluate(() => globalThis.shows)
    expect(count === shows, "A popover" + query + " opened from B shows " + shows + " times", count)
  }
}, { root: import.meta.dirname })
