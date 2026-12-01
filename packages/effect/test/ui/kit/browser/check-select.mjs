import { run } from "../../../../../ui/devtools/test/browser/run.mts"
import { focusRings, ringed } from "./focus-rings.mts"

await run("select", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  page.on("pageerror", (error) => failures.push("page error " + String(error)))

  for (const mode of ["", "?shadow"]) {
    await page.goto(url + "select.html" + mode)
    // A real mouse click runs the browser's default mousedown focus, which a
    // dispatched event skips.
    await page.locator("#trigger").click()
    await page.waitForTimeout(100)
    const expanded = await page.locator("#trigger").getAttribute(
      "aria-expanded"
    )
    expect(expanded === "true", "A click opens the popup" + mode, expanded)
    await page.keyboard.press("ArrowDown")
    await page.waitForTimeout(100)
    // Locators see into an open shadow root, which `document.activeElement`
    // doesn't.
    const [highlighted = null] = await page.locator(
      ".popup [data-highlighted]:focus-within"
    ).allTextContents()
    expect(
      highlighted === "Banana",
      "ArrowDown in a mouse-opened popup focuses Banana" + mode,
      highlighted
    )
  }

  // A parent that keeps the popup closed gets the trigger focused by the click.
  await page.goto(url + "select.html?decline")
  await page.locator("#field").click()
  await page.evaluate(() =>
    addEventListener("click", () => {
      globalThis.clicked = document.activeElement.id
    }, { once: true })
  )
  await page.locator("#trigger").click()
  const focused = await page.evaluate(() => globalThis.clicked)
  expect(
    focused === "trigger",
    "A declined mouse open focuses the trigger",
    focused
  )

  const banana = () => page.getByRole("option", { name: "Banana" })
  const pointer = await focusRings(page, url + "select.html", [
    () => page.locator("#trigger").click(),
    () => banana().hover(),
    () => banana().click()
  ])
  expect(
    ringed(pointer, true).length === 0 &&
      pointer.at(-1)?.[0] === "#trigger" &&
      ringed(pointer, false).includes("Banana"),
    "A pointer open, hover and pick draw no focus ring, through to the trigger",
    pointer
  )

  const keyboard = await focusRings(
    page,
    url + "select.html",
    ["Tab", "Tab", "Enter", "ArrowDown", "Enter"].map((key) => () =>
      page.keyboard.press(key)
    )
  )
  expect(
    ringed(keyboard, false).length === 0 &&
      keyboard.at(-1)?.[0] === "#trigger" &&
      ringed(keyboard, true).includes("Banana"),
    "A keyboard open, move and pick draw a focus ring, through to the trigger",
    keyboard
  )

  const consumer = await focusRings(page, url + "select.html?decline", [
    () => page.locator("#trigger").click(),
    () => page.mouse.move(0, 0),
    () => page.keyboard.press("Tab"),
    () => page.keyboard.press("Enter")
  ])
  expect(
    consumer.at(-1)?.[0] !== "#open" && consumer.at(-1)?.[1] === true,
    "A keyboard-driven consumer open after a declined pointer open keeps the focus ring on the popup",
    consumer
  )

  // Tab moves focus off the trigger while the popup is still exiting.
  await page.goto(url + "select.html")
  await page.addStyleTag({
    content: ".popup { transition: opacity 300ms } .popup[data-ending-style] { opacity: 0 }"
  })
  await page.locator("#trigger").click()
  await banana().click()
  await page.keyboard.press("Tab")
  await page.waitForTimeout(50)
  const exiting = await page.locator(
    ".popup[data-ending-style] [data-highlighted]"
  ).allTextContents()
  expect(
    exiting.length === 1 && exiting[0] === "Banana",
    "Focus leaving the trigger keeps the picked item highlighted in an exiting popup",
    exiting
  )
}, { root: import.meta.dirname })
