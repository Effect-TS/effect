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

  await load("?long&sticky=10")
  await page.addStyleTag({ content: ".list { display:flex; flex-direction:column }" })
  await settle()
  // At 240px the first two rendered rows are item 9 and the pinned header at 10.
  await page.evaluate(() => document.querySelector(".viewport").scrollTop = 240)
  await settle()
  const pinned = await page.evaluate(() => {
    const viewport = document.querySelector(".viewport")
    const top = viewport.getBoundingClientRect().top
    return {
      scrollTop: viewport.scrollTop,
      height: viewport.scrollHeight,
      header: document.querySelector(".header")?.getBoundingClientRect().top - top,
      last: document.querySelector(".item[data-index='16']")?.getBoundingClientRect().bottom - top
    }
  })
  expect(
    pinned.scrollTop === 240 && pinned.height === 2000 && pinned.header === 0 && pinned.last === 100,
    "scrolling past a sticky header keeps the list height and fills the viewport",
    pinned
  )

  await page.close()
}, { root: import.meta.dirname })
