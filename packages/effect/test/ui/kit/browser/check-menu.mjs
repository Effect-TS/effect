import { run } from "../../../../../ui/devtools/test/browser/run.mts"
import { focusRings, ringed } from "./focus-rings.mts"

await run("menu", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  page.on("pageerror", (error) => failures.push("page error " + String(error)))

  for (const trigger of ["menu", "combobox"]) {
    await page.goto(url + "menu.html")
    // Record focus loss even if a next-frame repair moves focus back.
    await page.evaluate(() =>
      addEventListener("focusout", (event) => {
        const to = event.relatedTarget ?? document.body
        if (!to.closest(".popup")) globalThis.left ??= to.localName
      })
    )
    // A real mouse click runs the browser's default mousedown focus, which a
    // dispatched event skips.
    await page.locator("#" + trigger).click()
    const left = await page.evaluate(() =>
      globalThis.left ??
        (document.activeElement.closest(".popup") ? null : "outside")
    )
    expect(
      left === null,
      trigger + ": a mouse open keeps focus in the popup",
      left
    )
  }

  await page.goto(url + "menu.html?decline")
  for (const trigger of ["menu", "combobox"]) {
    await page.locator("#" + trigger).click()
    const focused = await page.evaluate(() => document.activeElement.id)
    expect(
      focused === trigger,
      trigger + ": a declined mouse open focuses the trigger",
      focused
    )
  }

  // The reported flow. The exit transition keeps the menu mounted while the
  // dialog takes focus from its trigger.
  const banana = () => page.getByRole("menuitem", { name: "Banana" })
  const pointer = await focusRings(page, url + "menu.html", [
    () =>
      page.addStyleTag({
        content: ".popup { transition: opacity 300ms } .popup[data-ending-style] { opacity: 0 }"
      }),
    () => page.locator("#menu").click(),
    () => banana().hover(),
    () => banana().click(),
    () => page.locator("#close").click()
  ])
  expect(
    ringed(pointer, true).length === 0 && ringed(pointer, false).includes("#first") &&
      pointer.at(-1)?.[0] === "#menu",
    "A pointer open, hover and pick, and the dialog the pick opens, draw no focus ring, through to the trigger",
    pointer
  )
  const cleared = await page.waitForFunction(() => document.getElementById("highlighted").textContent === "null")
    .then(() => true, () => false)
  expect(cleared, "The menu's exit clears the highlight after the dialog takes focus", cleared)

  const keyboard = await focusRings(
    page,
    url + "menu.html",
    ["Tab", "Enter", "ArrowDown", "Enter", "Escape"].map((key) => () => page.keyboard.press(key))
  )
  expect(
    ringed(keyboard, false).length === 0 && ringed(keyboard, true).includes("#first") &&
      keyboard.at(-1)?.[0] === "#menu",
    "A keyboard open, move and pick, and the dialog the pick opens, draw a focus ring, through to the trigger",
    keyboard
  )

  const mixed = await focusRings(page, url + "menu.html", [
    () => page.locator("#menu").click(),
    () => banana().hover(),
    () => page.keyboard.press("Enter")
  ])
  expect(
    ringed(mixed, true).includes("#first"),
    "Pressing Enter on a hovered menu item shows a focus ring in the dialog it opens",
    mixed
  )

  const hovered = await focusRings(page, url + "menu.html", [
    () => page.locator("#menu").click(),
    () => page.keyboard.press("ArrowDown"),
    () => banana().hover(),
    // A scripted click opens the dialog without a pointerdown that would clear keyboard input.
    () => page.evaluate(() => document.getElementById("pick").click())
  ])
  expect(
    ringed(hovered, false).includes("#first"),
    "Hovering after keyboard navigation leaves focus ringless in a dialog opened from state",
    hovered
  )

  // An autofocus element starts with the browser's ring, which has to be
  // dropped. A text field keeps its ring however focus reached it.
  const apple = () => page.getByRole("menuitem", { name: "Apple" })
  const initial = await focusRings(page, url + "menu.html?check", [
    () => page.locator("#menu").click(),
    () => banana().click(),
    () => page.locator("#close").click(),
    () => page.locator("#menu").click(),
    () => apple().click()
  ])
  expect(
    ringed(initial, false).includes("#first") && ringed(initial, true).includes("#name"),
    "A pointer pick's dialog focuses an autofocus checkbox without a ring and a text field with one",
    initial
  )

  await page.goto(url + "menu.html")
  await page.locator("#menu").click()
  await page.getByRole("menuitem", { name: "More" }).click()
  await page.getByRole("menuitem", { name: "Cherry" }).click()
  await page.locator("#close").click()
  await page.waitForTimeout(100)
  const nested = await page.evaluate(() => document.activeElement.id)
  expect(nested === "menu", "A submenu pick's dialog gives focus back to the root trigger", nested)

  // The browser sends `pointerenter` when an item renders under a still mouse, once a key repaints the menu.
  for (const [name, act] of [["Apple", "Moving"], ["More", "Moving"], ["More", "Pressing"]]) {
    await page.goto(url + "menu.html")
    await page.locator("#menu").click()
    const box = await page.getByRole("menuitem", { name }).boundingBox()
    await page.goto(url + "menu.html")
    await page.mouse.move(box.x + 9, box.y + 9)
    await page.evaluate(() =>
      addEventListener("pointerenter", (event) => {
        if (event.target.matches?.("[data-menu-item]")) globalThis.entered = true
      }, true)
    )
    await page.locator("#menu").focus()
    await page.keyboard.press("ArrowDown")
    await page.waitForTimeout(100)
    await page.keyboard.press("ArrowDown")
    await page.waitForFunction(() => globalThis.entered)
    // Longer than the delay before hovering opens a submenu.
    await page.waitForTimeout(200)
    const still = await page.evaluate(() => [
      document.activeElement.textContent,
      document.querySelectorAll("[data-menu-item][aria-expanded=true]").length
    ])
    expect(still[0] === "Banana" && still[1] === 0, "A still mouse over " + name + " leaves the keyboard highlight", still)
    if (act === "Moving") await page.mouse.move(box.x + 12, box.y + 9)
    else {
      await page.mouse.down()
      await page.mouse.up()
    }
    const acted = await page.waitForFunction(([name, opens]) => {
      const item = document.querySelector("[data-menu-item][data-highlighted]")
      return item?.textContent === name && document.activeElement === item &&
        (!opens || item.getAttribute("aria-expanded") === "true")
    }, [name, name === "More"]).then(() => true, () => false)
    expect(acted, act + " the mouse highlights " + name + (name === "More" ? " and opens it" : ""), acted)
  }
}, { root: import.meta.dirname })
