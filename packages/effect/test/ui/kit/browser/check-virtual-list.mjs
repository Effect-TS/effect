import { run } from "../../../../../ui/devtools/test/browser/run.mts"

// Each step lays the page out, so the browser clamps the scroll offset as it
// would between frames, but the list hears of them all at once.
const tall = (size) => ({ "--tall": size })
const viewport = (size) => ({ "--viewport": size })
const scroll = (offset) => ({ scroll: offset })

// Every case starts at the end, 273px in, and ends there again unless a script
// scrolled to `kept`.
const cases = [
  { name: "content partly regrows", steps: [tall(237), tall(261)] },
  { name: "content fully regrows", steps: [tall(237), tall(290)] },
  { name: "viewport partly shrinks back", steps: [viewport(160), viewport(130)] },
  {
    name: "content regrows, then the viewport partly shrinks back",
    steps: [tall(237), tall(273), viewport(124), viewport(112)]
  },
  {
    name: "content is briefly shorter than the viewport",
    steps: [{ ...tall(0), "--row": 4 }, { ...tall(261), "--row": 20 }]
  },
  { name: "script scrolls as content shrinks", steps: [scroll(180), tall(261)], kept: 180 },
  {
    name: "script scrolls as content and viewport shrink",
    steps: [{ ...tall(237), ...viewport(76) }, scroll(237)],
    kept: 237
  },
  {
    name: "script scrolls as content shrinks and the viewport's padding grows",
    steps: [{ ...tall(237), "--padding": 24 }, scroll(237)],
    kept: 237
  },
  {
    name: "script scrolls as content shrinks and a footer grows",
    steps: [{ ...tall(237), "--footer": 24 }, scroll(237)],
    kept: 237
  },
  { name: "script scrolls 1px from a clamp", steps: [tall(237), tall(261), scroll(236)], kept: 236 }
]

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
  const pageSize = () =>
    page.evaluate(() => {
      const { scrollHeight, scrollWidth } = document.scrollingElement
      return { scrollHeight, scrollWidth }
    })

  // `?turned` turns a vertical list horizontal.
  for (
    const query of ["", "?horizontal", "?horizontal&rtl", "?turned", "?dialog", "?zoom=2", "?horizontal&rtl&contained"]
  ) {
    for (const { kept, name, steps } of cases) {
      const what = `${name} (${query})`
      await page.goto(url + "virtual-list.html" + query)
      await page.waitForSelector(".item[data-index='5']")
      if (query === "?turned") {
        await settle()
        await page.evaluate(() => document.querySelector("#turn").click())
        await page.waitForSelector(".horizontal")
      }
      await page.evaluate(() => {
        const rtl = document.querySelector("[dir=rtl]") !== null
        document.querySelector(".viewport").scrollTo(rtl ? -1e6 : 1e6, 1e6)
      })
      await settle()
      const start = await state()
      expect(start.limit > 0 && isAt(start), what + ": starts at the end", start)
      const size = await pageSize()
      expect(size.scrollWidth <= 800 && size.scrollHeight <= 600, what + ": doesn't extend the page", size)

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
  }
  await page.close()
}, { root: import.meta.dirname })
