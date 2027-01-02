import { run } from "../../../../../ui/devtools/test/browser/run.mts"

// Each step lays the page out, so the browser clamps the scroll offset as it
// would between frames, but the list hears of them all at once.
const tall = (size) => ({ "--tall": size })
const viewport = (size) => ({ "--viewport": size })
const scroll = (offset) => ({ scroll: offset })

await run("virtual-list", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  page.on("pageerror", (error) => failures.push("page error " + String(error)))
  const settle = () =>
    page.evaluate(async () => {
      for (let i = 0; i < 6; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
    })
  const state = () =>
    page.evaluate(() => {
      const element = document.querySelector(".viewport")
      const horizontal = document.querySelector(".horizontal") !== null
      return horizontal
        ? { at: Math.abs(element.scrollLeft), limit: element.scrollWidth - element.clientWidth }
        : { at: element.scrollTop, limit: element.scrollHeight - element.clientHeight }
    })
  // Zoomed offsets land on whole physical pixels.
  const isAt = ({ at, limit }, offset = limit) => Math.abs(at - offset) < 1

  const load = async (query = "", turn = false) => {
    await page.goto(url + "virtual-list.html" + query)
    await page.waitForSelector(".item[data-index='5']")
    if (turn) {
      await settle()
      await page.evaluate(() => document.querySelector("#turn").click())
      await page.waitForSelector(".horizontal")
    }
  }

  const check = async (what, steps, kept) => {
    await page.evaluate(() => {
      for (const name of ["--tall", "--viewport", "--footer"]) {
        document.documentElement.style.removeProperty(name)
      }
      const rtl = document.querySelector("[dir=rtl]") !== null
      document.querySelector(".viewport").scrollTo(rtl ? -1e6 : 1e6, 1e6)
    })
    await settle()
    const start = await state()
    expect(start.limit > 0 && isAt(start), what + ": starts at the end", start)

    await page.evaluate((steps) => {
      const element = document.querySelector(".viewport")
      const horizontal = document.querySelector(".horizontal") !== null
      const sign = document.querySelector("[dir=rtl]") === null ? 1 : -1
      for (const { scroll, ...sizes } of steps) {
        for (const [name, size] of Object.entries(sizes)) {
          document.documentElement.style.setProperty(name, size + "px")
        }
        if (scroll !== undefined) element[horizontal ? "scrollLeft" : "scrollTop"] = sign * scroll
        void element.scrollTop
      }
    }, steps)
    await settle()
    expect(isAt(await state(), kept), what, await state())

    // Later growth is followed only from the end.
    await page.evaluate(() => document.documentElement.style.setProperty("--tall", "310px"))
    await settle()
    expect(isAt(await state(), kept), what + ": later growth", await state())
  }

  await load()
  await check("content partly regrows", [tall(237), tall(261)])
  await check("viewport partly shrinks back", [viewport(160), viewport(130)])
  await check("script scrolls as content shrinks", [scroll(180), tall(261)], 180)
  await check("script scrolls as content shrinks and a footer grows", [{ ...tall(237), "--footer": 24 }, scroll(237)], 237)

  await load("?dialog")
  await check("content partly regrows in a modal dialog", [tall(237), tall(261)])

  await load("?zoom=2")
  await check("content partly regrows under CSS zoom", [tall(237), tall(261)])

  await load("?rtl&contained", true)
  await check("content partly regrows after turning horizontal in RTL", [tall(237), tall(261)])
  const pageState = await page.evaluate(() => ({
    scrollWidth: document.scrollingElement.scrollWidth,
    scrollHeight: document.scrollingElement.scrollHeight,
    probes: document.querySelectorAll("html > [aria-hidden=true]").length
  }))
  expect(
    pageState.scrollWidth <= 800 && pageState.scrollHeight <= 600 && pageState.probes === 1,
    "hidden probe doesn't leak or extend an RTL transformed page",
    pageState
  )

  // Item 93, above the viewport, grows in the same frame as a scroll, which alone should move the others.
  const grow = async (what, query, { by, footer = 0, from }) => {
    await page.goto(url + "virtual-list.html?long" + query)
    await page.waitForSelector(".item")
    await page.evaluate(({ footer, from }) => {
      document.documentElement.style.setProperty("--footer", footer + "px")
      document.querySelector(".viewport").scrollTop = from
    }, { footer, from })
    await settle()
    const top = () =>
      page.evaluate(() => {
        const viewport = document.querySelector(".viewport")
        const top = document.querySelector(".item[data-index='96']")?.getBoundingClientRect().top
        return top / (viewport.getBoundingClientRect().height / viewport.offsetHeight)
      })
    const before = await top()
    await page.evaluate((by) => {
      const viewport = document.querySelector(".viewport")
      document.documentElement.style.setProperty("--tall", "80px")
      void viewport.scrollTop
      viewport.scrollTop += by
    }, by)
    await settle()
    const moved = await top() - before
    expect(Math.abs(moved + by) < 1, what, { moved, by })
  }
  await grow("item grows during a scroll under a sticky item", "&sticky", { from: 1886, by: -10 })
  await grow("item grows during a scroll under CSS zoom", "&zoom=2", { from: 1886, by: -10 })
  // The browser has corrected the growth already, by keeping the footer in place.
  await grow("item grows as a footer scrolls out of view", "&external", { from: 1910, by: -20, footer: 100 })

  // Scrolling past a sticky header must not misread the row gap and change the list height or scroll offset.
  const pastSticky = async (what, query, { expectedHeight, offsets }) => {
    await page.goto(url + "virtual-list.html?long&sticky=10" + query)
    await page.waitForSelector(".item")
    await settle()
    for (const offset of offsets) {
      const result = await page.evaluate(async (offset) => {
        const viewport = document.querySelector(".viewport")
        let peak = viewport.scrollHeight
        let trough = viewport.scrollHeight
        const observer = new ResizeObserver(() => {
          peak = Math.max(peak, viewport.scrollHeight)
          trough = Math.min(trough, viewport.scrollHeight)
        })
        observer.observe(document.querySelector(".list"))
        viewport.scrollTop = offset
        for (let i = 0; i < 10; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
        observer.disconnect()
        return {
          at: viewport.scrollTop,
          height: viewport.scrollHeight,
          peak,
          trough
        }
      }, offset)
      expect(
        Math.abs(result.at - offset) < 1 &&
          result.height === expectedHeight &&
          result.peak === expectedHeight &&
          result.trough === expectedHeight,
        what,
        { offset, expectedHeight, ...result }
      )
    }
  }
  await pastSticky("scrolling past a sticky header keeps list height and scroll position", "", {
    expectedHeight: 2000,
    offsets: [240]
  })
  await pastSticky("scrolling past a sticky header with a row gap keeps list height and scroll position", "&gap=8", {
    expectedHeight: 2792,
    offsets: [320, 400]
  })

  await page.close()
}, { root: import.meta.dirname })
