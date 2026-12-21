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

  for (const query of ["aligned", "aligned&rtl", "aligned&edge", "aligned&edge&rtl"]) {
    await page.goto(url + "select.html?scroll&" + query)
    await page.locator("#trigger").focus()
    await page.keyboard.press("Enter")
    await page.locator(".positioner").waitFor({ state: "visible" })
    await page.waitForTimeout(100)
    const geometry = await page.evaluate(() => {
      const trigger = document.getElementById("trigger").getBoundingClientRect()
      const positioner = document.querySelector(".positioner").getBoundingClientRect()
      const value = document.querySelector("[data-select-value]").getBoundingClientRect()
      const text = document.querySelector("[data-selected] [data-select-item-text]").getBoundingClientRect()
      return {
        trigger: { left: trigger.left, right: trigger.right, width: trigger.width },
        positioner: { left: positioner.left, right: positioner.right, width: positioner.width },
        value: { left: value.left, right: value.right },
        text: { left: text.left, right: text.right },
        width: document.querySelector(".positioner").style.getPropertyValue(
          "--item-aligned-width"
        )
      }
    })
    const rtl = query.includes("rtl")
    const insetAligned = rtl
      ? Math.abs(geometry.value.right - geometry.text.right) < 1
      : Math.abs(geometry.value.left - geometry.text.left) < 1
    if (query.includes("edge")) {
      expect(
        geometry.positioner.left >= 5 && geometry.positioner.right <= 795,
        "An item-aligned popup stays inside the viewport when clamped " + query,
        geometry
      )
    } else {
      expect(
        insetAligned,
        "An item-aligned popup keeps the selected text aligned " + query,
        geometry
      )
      expect(
        Math.abs((rtl ? geometry.positioner.left : geometry.positioner.right) -
          (rtl ? geometry.trigger.left : geometry.trigger.right)) < 1,
        "An item-aligned popup reaches the trigger's trailing edge " + query,
        geometry
      )
    }
    expect(
      geometry.width !== "",
      "An item-aligned popup exposes its measured width " + query,
      geometry
    )
  }
}, { root: import.meta.dirname })
