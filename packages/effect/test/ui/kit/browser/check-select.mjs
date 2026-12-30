import { run } from "../../../../../ui/devtools/test/browser/run.mts"
import { focusRings, ringed } from "./focus-rings.mts"
import { checkTriggerLabel } from "./trigger-label.mts"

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

  // A declined pointer open leaves no pointer state for a later keyboard open
  // through the consumer's own button.
  const consumer = await focusRings(page, url + "select.html?decline", [
    () => page.locator("#trigger").click(),
    () => page.mouse.move(0, 0),
    () => page.keyboard.press("Tab"),
    () => page.keyboard.press("Enter"),
    () => page.keyboard.press("ArrowDown")
  ])
  const opened = consumer.slice(consumer.findIndex(([name]) => name === "#open") + 1)
  expect(
    opened.length >= 2 && opened.every(([, visible]) => visible),
    "A keyboard open and move after a declined pointer open draw a focus ring",
    consumer
  )

  await page.goto(url + "select.html?shadow&dialog")
  await page.locator("#trigger").click()
  await page.getByRole("option", { name: "Banana" }).click()
  await page.locator("#close").click()
  await page.waitForTimeout(100)
  const returned = await page.evaluate(() => document.getElementById("root").shadowRoot.activeElement?.id ?? null)
  expect(returned === "trigger", "A shadow root pick's dialog on the page gives focus back to the trigger", returned)

  await page.goto(url + "select.html?scroll")
  await page.locator("#trigger").focus()
  await page.keyboard.press("Enter")
  await page.locator("[data-select-scroll-arrow=up]").waitFor()
  await page.waitForTimeout(100)
  const kept = await page.evaluate(() =>
    document.querySelector("[role=option]:focus")?.textContent ?? document.activeElement.localName
  )
  expect(kept === "Item 60", "Enter on a scrolled list keeps focus on Item 60 as the scroll arrows appear", kept)

  await page.evaluate(() => {
    globalThis.footer = document.getElementById("footer")
  })
  await page.keyboard.press("End")
  await page.locator("[data-select-scroll-arrow=down]").waitFor({ state: "detached" })
  const footerKept = await page.evaluate(() => document.getElementById("footer") === globalThis.footer)
  expect(footerKept, "Hiding the down arrow keeps a trailing sibling div", footerKept)


  // The selected item's text is inset farther than the trigger's value.
  for (const dir of ["ltr", "rtl"]) {
    const [start, end] = dir === "rtl" ? ["right", "left"] : ["left", "right"]
    const open = async (query) => {
      await page.goto(url + "select.html?scroll&aligned&" + dir + query)
      await page.locator("#trigger").press("Enter")
      await page.locator(".positioner").waitFor()
      return page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON()
        return {
          trigger: rect("#trigger"),
          popup: rect(".positioner"),
          value: rect("[data-select-value]"),
          text: rect("[data-selected] [data-select-item-text]"),
          viewport: document.documentElement.clientWidth
        }
      })
    }

    const box = await open("")
    expect(
      Math.abs(box.value[start] - box.text[start]) < 1 && Math.abs(box.popup[end] - box.trigger[end]) < 1,
      "The aligned popup reaches the trigger's trailing edge in " + dir,
      box
    )

    // The styled popup is 64px wider and the trigger sits at the viewport edge.
    const edge = await open("&edge")
    expect(
      Math.abs(edge.popup.width - box.popup.width - 64) < 1 && edge.popup.left >= 0 &&
        edge.popup.right <= edge.viewport,
      "The styled popup stays inside the viewport in " + dir,
      edge
    )
  }

  await page.goto(url + "select.html?label")
  await checkTriggerLabel(page, expect)

  await page.goto(url + "select.html?wrap&shadow")
  const trigger = page.locator("#trigger")
  const expanded = () => trigger.getAttribute("aria-expanded")
  await trigger.click()
  await banana().click()
  const picked = await expanded()
  expect(picked === "false", "Picking an option inside a wrapping label leaves the popup closed", picked)

  // The modal blocker covers the label text and disappears on press, before the click.
  const text = await page.locator("label").boundingBox()
  await trigger.click()
  await banana().waitFor()
  await page.mouse.move(text.x + 4, text.y + text.height / 2)
  await page.mouse.down()
  await banana().waitFor({ state: "hidden", timeout: 2000 })
  await page.mouse.up()
  const released = await expanded()
  expect(
    released === "false",
    "Pressing outside closes the popup immediately and the wrapping label doesn't reopen it",
    released
  )
}, { root: import.meta.dirname })
