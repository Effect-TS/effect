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

  await page.goto(url + "menu.html?check")
  await page.locator("#menu").click()
  await page.getByRole("menuitem", { name: "More" }).click()
  await page.getByRole("menuitem", { name: "Cherry" }).click()
  await page.locator("#close").click()
  await page.waitForTimeout(100)
  const nested = await page.evaluate(() => document.activeElement.id)
  expect(nested === "menu", "A submenu pick's dialog with an autofocus element gives focus back to the root trigger", nested)

  // The browser forwards a label's click to the trigger without a mousedown.
  await page.goto(url + "menu.html?label")
  const labelled = async (press) => {
    await press()
    await page.waitForTimeout(100)
    return page.evaluate(() => ({
      expanded: document.getElementById("menu").getAttribute("aria-expanded"),
      ...globalThis.counts
    }))
  }
  // Held, so focus has time to move to the label before the click.
  const label = () => page.locator("label").click({ delay: 100 })
  const once = await labelled(label)
  expect(
    once.expanded === "true" && once.opened === 1 && once.closed === 0 && once.submitted === 0,
    "A label click opens the popup once and doesn't submit the form",
    once
  )
  const twice = await labelled(label)
  expect(
    twice.expanded === "false" && twice.opened === 1 && twice.closed === 1,
    "A label click on an open popup closes it once and doesn't reopen it",
    twice
  )
  const again = await labelled(label)
  const outside = await labelled(() => page.mouse.click(700, 500))
  expect(
    again.expanded === "true" && outside.expanded === "false",
    "A press elsewhere dismisses a popup opened by its label",
    { again, outside }
  )
}, { root: import.meta.dirname })
