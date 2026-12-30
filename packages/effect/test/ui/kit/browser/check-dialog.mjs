import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("dialog", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  page.on("pageerror", (error) => failures.push("page error " + String(error)))

  // Wait for the dialog's initial focus so it cannot override the check's focus.
  const opened = async (query = "", target = page) => {
    await target.goto(url + "dialog.html" + query)
    return target.waitForFunction(() => {
      const root = shadow ?? document
      const input = root.querySelector("[data-dialog-portal] input")
      return input !== null && root.activeElement === input && input
    })
  }
  const reaches = (state, arg, target = page) =>
    target.waitForFunction(state, arg, { timeout: 2000 }).then(
      () => true,
      () => false
    )
  // If focus never returns, the typing assertions below report the failure.
  const refocuses = (element) =>
    reaches(
      (element) => element.getRootNode().activeElement === element,
      element
    )
  const closes = (target = page) =>
    reaches(() => (shadow ?? document).querySelector("[data-dialog-portal]") === null, undefined, target)

  // A press of any button on a decorative child of the backdrop or on the
  // viewport, with nothing focusable around the portal, keeps focus in the
  // open modal rather than on the body.
  for (const [where, x, button] of [["backdrop", 20, "left"], ["viewport", 780, "right"]]) {
    await opened("?backdrop")
    await page.mouse.move(x, 20)
    await page.mouse.down({ button })
    const focused = await page.evaluate(() => document.activeElement?.localName)
    await page.mouse.up({ button })
    expect(
      focused === "input",
      "A " + button + " press on a modal's " + where + " keeps focus inside",
      focused
    )
  }

  // A press on a control in the popup the backdrop holds, or on a control a
  // consumer put beside the popup in a closed shadow root, focuses it.
  await opened("?backdrop")
  await page.locator("[data-dialog-portal] input").nth(1).click()
  const second = await page.evaluate(() =>
    document.activeElement === document.querySelectorAll("[data-dialog-portal] input")[1]
  )
  expect(second, "A press on a popup's second input focuses it", second)
  await page.mouse.click(30, 570)
  const field = await page.evaluate(() => document.activeElement?.localName)
  expect(
    field === "closed-field",
    "A press on a control beside a modal's popup focuses it",
    field
  )

  await page.goto(url + "dialog.html")
  const visible = await page.getByRole("dialog").waitFor({
    state: "visible",
    timeout: 2000
  }).then(() => true, (error) => String(error).split("\n")[0])
  expect(
    visible === true,
    "An open dialog's role element is visible",
    visible
  )

  for (const query of ["", "?shadow"]) {
    await opened(query)
    await page.evaluate(() => (document.getElementById("root").tabIndex = -1))
    await page.mouse.move(400, 300)
    await page.mouse.down()
    const held = await page.evaluate(() =>
      (shadow ?? document).activeElement?.localName ?? null
    )
    await page.mouse.up()
    const closed = await closes()
    expect(
      held === "input" && closed,
      "A press outside a modal dialog's popup leaves focus in it, then closes it" +
        query,
      { held, closed }
    )
  }

  // An exiting dialog is inert, so its portal leaves the page pressable.
  await opened("?holdExit")
  await page.keyboard.press("Escape")
  const hit = await reaches(() => {
    const input = document.querySelector("[data-dialog-portal] input")
    const { x, y } = input.getBoundingClientRect()
    return document.elementFromPoint(x + 1, y + 1).closest(
      "[data-dialog-portal]"
    )
      === null
  })
  expect(hit, "A press passes through an exiting dialog to the page", hit)

  // A modal takes focus back from its host, so this needs trap-focus.
  await opened("?shadow&trapFocus")
  const onHost = await page.evaluate(() => {
    const host = document.getElementById("root")
    host.tabIndex = 0
    host.focus()
    return host.shadowRoot.activeElement === null
  })
  await page.keyboard.press("Escape")
  const closedByEscape = await closes()
  expect(
    onHost && closedByEscape,
    "Escape closes a trap-focus dialog while its shadow host has focus",
    { onHost, closedByEscape }
  )

  // Keys typed after an iframe shown above the modal takes focus stay in the
  // dialog, as the iframe's own document sends the dialog no focus events.
  const focused = await opened()
  await page.evaluate(async () => {
    const frame = document.createElement("iframe")
    frame.popover = "manual"
    frame.srcdoc = "<input id=f>"
    const loaded = new Promise((resolve) => (frame.onload = resolve))
    document.body.append(frame)
    await loaded
    frame.showPopover()
    await new Promise((resolve) => setTimeout(resolve, 50))
    document.querySelector("[data-dialog-portal] input").focus()
    frame.contentDocument.getElementById("f").focus()
  })
  await refocuses(focused)
  await page.keyboard.type("test")
  const typed = await page.evaluate(() => ({
    frame: document.querySelector("iframe").contentDocument.getElementById("f")
      .value,
    dialog: document.querySelector("[data-dialog-portal] input").value
  }))
  expect(
    typed.frame === "" && typed.dialog === "test",
    "Keys typed after an iframe above a modal takes focus stay in the dialog",
    typed
  )

  // Type after moving focus from a popup iframe to a background iframe.
  const input = (name) => page.frame(name).locator("input")
  const focus = (name) => input(name).evaluate((input) => input.focus())
  for (
    const [what, query, source, move] of [
      [
        "the same origin, via a second popup iframe after enabling modal mode",
        "?trapFocus",
        { srcdoc: "<input>" },
        async (field) => {
          await field.evaluate((field) =>
            field.parentElement.querySelector("button").click()
          )
          await page.waitForFunction(() =>
            document.body.style.overflowY === "hidden"
          )
          // Both moves before the dialog's next frame.
          await input("next").evaluate(async (input) => {
            input.focus()
            await Promise.resolve()
            parent.frames.above.document.querySelector("input").focus()
          })
        }
      ],
      [
        "another origin, with the dialog in a closed root",
        "?shadow=closed",
        { src: "data:text/html,<input>" },
        () => focus("above")
      ]
    ]
  ) {
    const field = await opened(query)
    await field.evaluate(async (field, source) => {
      const add = (parent, name) =>
        new Promise((resolve) => {
          const frame = Object.assign(document.createElement("iframe"), source)
          frame.name = name
          frame.onload = () => resolve(frame)
          parent.append(frame)
        })
      // Exercise focus lookup through a child component's open shadow root.
      const held = field.nextElementSibling.attachShadow({ mode: "open" })
      await add(held, "inside")
      await add(held, "next")
      const above = await add(document.body, "above")
      above.popover = "manual"
      above.showPopover()
    }, source)
    await focus("inside")
    await page.keyboard.type("in")
    await move(field)
    await refocuses(field)
    await page.keyboard.type("test")
    const moved = {
      inside: await input("inside").inputValue(),
      above: await input("above").inputValue(),
      dialog: await field.evaluate((field) => field.value)
    }
    expect(
      moved.inside === "in" && moved.above === "" && moved.dialog === "test",
      "Keys typed after focus moves from an iframe in the popup to an " +
        "iframe above a modal, of " + what + ", stay in the dialog",
      moved
    )
  }

  // Slot reassignment moves the frame into the popup without reparenting it.
  {
    const field = await opened("?shadow=closed")
    const frame = await field.evaluateHandle(async (field) => {
      const slot = document.createElement("slot")
      slot.name = "inside"
      field.after(slot)
      shadow.append(document.createElement("slot"))
      const frame = document.createElement("iframe")
      frame.name = "slotted"
      frame.srcdoc = "<input>"
      const loaded = new Promise((resolve) => (frame.onload = resolve))
      shadow.host.append(frame)
      await loaded
      return frame
    })
    await frame.evaluate((frame) => (frame.slot = "inside"))
    const box = await input("slotted").boundingBox()
    await page.mouse.click(box.x + 5, box.y + 5)
    await page.keyboard.type("abc")
    const typed = await input("slotted").inputValue()
    expect(typed === "abc", "A frame slotted into a modal accepts input", typed)
    await frame.evaluate((frame) => frame.removeAttribute("slot"))
    expect(await frame.evaluate((frame) => frame.inert), "A frame leaving the modal is blocked again", false)
  }

  // Embedded documents handle presses and keys without involving the parent.
  // Raise one over the modal input, then type immediately after the press.
  const touch = await browser.newPage({ hasTouch: true })
  for (
    const [target, tag, closedRoot] of [
      [page, "iframe", true],
      [touch, "iframe", true],
      [touch, "iframe", false],
      [page, "object", false],
      [touch, "object", false],
      [page, "embed", false],
      [touch, "embed", false]
    ]
  ) {
    const field = await opened("", target)
    const [x, y] = await field.evaluate(async (field, { closedRoot, tag }) => {
      const frame = document.createElement(tag)
      const loaded = new Promise((resolve) => (frame.onload = resolve))
      const html = "<input style='position:fixed;inset:0;width:100%;height:100%'>"
      if (tag === "iframe") frame.srcdoc = html
      else {
        frame.type = "text/html"
        frame[tag === "object" ? "data" : "src"] = URL.createObjectURL(new Blob([html], { type: frame.type }))
      }
      frame.popover = "manual"
      const { left, top } = field.getBoundingClientRect()
      frame.style.cssText = "margin:0;padding:0;border:0;width:100px;height:20px;left:" + left + "px;top:" + top + "px"
      const host = document.body.appendChild(document.createElement("div"))
      if (closedRoot) host.append(document.createElement("span"))
      const parent = closedRoot ? host.attachShadow({ mode: "closed" }) : host
      parent.append(frame)
      frame.showPopover()
      await loaded
      return [left + 10, top + 10]
    }, { closedRoot, tag })
    const embedded = target.frames()[1]
    await embedded.evaluate(() => {
      globalThis.presses = []
      for (const type of ["pointerdown", "click", "keydown"]) {
        document.addEventListener(type, () => presses.push(type))
      }
    })
    const press = () => target === touch ? target.touchscreen.tap(x, y) : target.mouse.click(x, y)
    await press()
    await target.keyboard.type("abc")
    const value = await field.evaluate((field) => field.value)
    const events = await embedded.evaluate(() => presses.splice(0))
    await target.keyboard.press("Escape")
    const closed = await closes(target)
    const detail = { tag, closedRoot, touch: target === touch, value, events, closed }
    expect(value === "abc" && closed, "The dialog keeps typing and Escape", detail)
    expect(events.length === 0, "The background document receives no input", detail)
    await press()
    const restored = await embedded.evaluate(() => presses)
    expect(restored.join() === "pointerdown,click", "The embedded document takes presses after close", { tag, restored })
  }
  await touch.close()

  // iOS Safari raises the keyboard only for focus moved while it handles the
  // press that opens the dialog, so a marked field has focus by then.
  const phone = await browser.newPage({ hasTouch: true })
  phone.on("pageerror", (error) => failures.push("page error " + String(error)))
  for (const place of ["", "&inPlace"]) {
    for (const typing of [false, true]) {
      for (const type of ["click", "keydown"]) {
        await phone.goto(url + "dialog.html?search&marked" + place)
        await phone.locator("#open").waitFor()
        if (typing) await phone.locator("#page").focus()
        await phone.evaluate((type) => {
          addEventListener(type, (event) => {
            if (event.key !== "Control") globalThis.during = document.activeElement.id
          })
        }, type)
        await (type === "click" ? phone.locator("#open").tap() : phone.keyboard.press("Control+k"))
        const during = await phone.evaluate(() => during)
        expect(during === "field", "A marked field has focus as the opening event ends", { place, typing, type, during })
      }
    }
  }
  await phone.goto(url + "dialog.html?search&touch")
  await phone.locator("#open").tap()
  const onPopup = await reaches(() => document.activeElement.role === "dialog", undefined, phone)
  expect(onPopup, "Without a mark, a touch open focuses the popup", onPopup)
  await phone.close()

  // A closed root hides where an event came from, so these need its own tree.
  // Only trap-focus lets the layer above keep focus.
  const aboveInClosedRoot = async () => {
    await opened("?shadow=closed&trapFocus")
    await page.evaluate(() => {
      const above = shadow.appendChild(document.createElement("button"))
      above.popover = "manual"
      above.showPopover()
      above.focus()
    })
  }
  // A keydown sent while Escape bubbles leaves Escape handled once.
  await aboveInClosedRoot()
  await page.evaluate(() => {
    const above = shadow.querySelector("button[popover]")
    document.getElementById("root").addEventListener("keydown", () => {
      above.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "x",
          bubbles: true,
          composed: true
        })
      )
    }, { once: true })
    // An unprevented Escape at the window confirms the dialog left it to the layer above.
    addEventListener("keydown", (event) => {
      if (event.key === "Escape") globalThis.escaped = event.defaultPrevented
    })
  })
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => "escaped" in globalThis)
  const kept = await page.evaluate(() => ({
    prevented: escaped,
    open: shadow.querySelector("[data-dialog-portal]") !== null
  }))
  expect(
    !kept.prevented && kept.open,
    "Escape on a layer above a dialog in a closed root keeps it open",
    kept
  )

  // An Escape stopped at the host, then sent again from the host itself.
  await aboveInClosedRoot()
  await page.evaluate(() => {
    const host = document.getElementById("root")
    host.addEventListener("keydown", (event) => event.stopPropagation(), {
      once: true
    })
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      composed: true,
      cancelable: true
    })
    shadow.querySelector("button[popover]").dispatchEvent(escape)
    host.dispatchEvent(escape)
  })
  expect(
    await closes(),
    "Escape sent again from a closed root's host closes the dialog",
    false
  )

  await opened("?shadow=closed&trapFocus")
  const onHostBox = await page.evaluate(() => {
    const host = document.getElementById("root")
    host.style.cssText = "display:block;padding-top:300px;min-height:500px"
    return shadow.elementFromPoint(400, 400) === host
  })
  await page.mouse.click(400, 400)
  const pressClosed = await closes()
  expect(
    onHostBox && pressClosed,
    "A press on a closed root's host closes a trap-focus dialog",
    { onHostBox, pressClosed }
  )

  // Count passes over most of the 1,000 rows in dialog.ts, ignoring style work
  // on the dialog itself.
  await page.goto(url + "dialog.html?scrollArea")
  const cdp = await page.context().newCDPSession(page)
  const passes = []
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value) {
      if (event.name === "UpdateLayoutTree" && event.args.elementCount >= 500) {
        passes.push(event.args.elementCount)
      }
    }
  })
  for (const open of ["first open", "reopen"]) {
    passes.length = 0
    await cdp.send("Tracing.start", { categories: "devtools.timeline" })
    await page.getByText("Open", { exact: true }).press("Enter")
    // Dialog must see the overflowing viewport as tabbable when it picks initial focus.
    const focused = await reaches(() =>
      document.activeElement?.hasAttribute("data-scroll-area-viewport") && document.activeElement.tabIndex === 0
    )
    const complete = new Promise((resolve) => cdp.once("Tracing.tracingComplete", resolve))
    await cdp.send("Tracing.end")
    await complete
    expect(passes.length === 1, "ScrollArea rows are styled once on " + open, passes)
    expect(focused, "The overflowing viewport receives initial focus on " + open, focused)
    await page.keyboard.press("PageDown")
    const scrolled = await reaches(() => document.querySelector("[data-scroll-area-viewport]").scrollTop > 0)
    expect(scrolled, "PageDown scrolls the viewport on " + open, scrolled)
    await page.keyboard.press("Escape")
    await closes()
  }
  await cdp.detach()
}, { root: import.meta.dirname })
