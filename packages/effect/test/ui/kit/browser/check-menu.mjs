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

  const banana = () => page.getByRole("menuitem", { name: "Banana" })
  const pointer = await focusRings(page, url + "menu.html", [
    () => page.locator("#menu").click(),
    () => banana().hover(),
    () => banana().click(),
    () => page.locator("#close").click()
  ])
  expect(
    ringed(pointer, true).length === 0 && pointer.at(-1)?.[0] === "#menu" &&
      ringed(pointer, false).includes("#first"),
    "A pointer open, hover and pick, and the dialog the pick opens, draw no " +
      "focus ring, through to the trigger after the dialog closes",
    pointer
  )

  const keyboard = await focusRings(
    page,
    url + "menu.html",
    ["Tab", "Enter", "ArrowDown", "Enter", "Escape"].map((key) => () =>
      page.keyboard.press(key)
    )
  )
  expect(
    ringed(keyboard, false).length === 0 && keyboard.at(-1)?.[0] === "#menu" &&
      ringed(keyboard, true).includes("#first"),
    "A keyboard open, move and pick, and the dialog the pick opens, draw a " +
      "focus ring, through to the trigger after Escape",
    keyboard
  )

  const field = await focusRings(page, url + "menu.html?field", [
    () => page.locator("#menu").click(),
    () => banana().click()
  ])
  expect(
    ringed(field, true).includes("#first"),
    "A text field a pointer pick's dialog focuses draws a focus ring",
    field
  )

  const checkbox = await focusRings(page, url + "menu.html?check", [
    () => page.locator("#menu").click(),
    () => banana().click()
  ])
  expect(
    checkbox.at(-1)?.[0] === "#first" && checkbox.at(-1)?.[1] === false,
    "An autofocus checkbox a pointer pick's dialog focuses ends without a focus ring",
    checkbox
  )

  const consumer = await focusRings(page, url + "menu.html?decline", [
    () => page.locator("#menu").click(),
    () => page.keyboard.press("Tab"),
    () => page.keyboard.press("Tab"),
    () => page.keyboard.press("Enter")
  ])
  expect(
    consumer.at(-1)?.[0] !== "#open-menu" && consumer.at(-1)?.[1] === true,
    "A keyboard-driven consumer open after a declined pointer open keeps the focus ring on the popup",
    consumer
  )

  // The dialog takes focus from the trigger while the popup is still exiting.
  await page.goto(url + "menu.html")
  await page.addStyleTag({ content: ".popup { transition: opacity 300ms } .popup[data-ending-style] { opacity: 0 }" })
  await page.locator("#menu").click()
  await banana().click()
  await page.waitForTimeout(600)
  const highlighted = await page.locator("#highlighted").textContent()
  expect(
    highlighted === "null",
    "A pick that opens a dialog during the menu's exit transition clears the highlight",
    highlighted
  )
}, { root: import.meta.dirname })
