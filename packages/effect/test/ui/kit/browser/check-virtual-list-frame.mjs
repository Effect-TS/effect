import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("virtual-list-frame", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  page.on("pageerror", (error) => failures.push("page error " + String(error)))
  for (const mode of ["viewport", "external", "page", "horizontal", "rtl"]) {
    for (const measure of [true, false]) {
      await page.goto(url + `virtual-list-frame.html?mode=${mode}&measure=${measure}`)
      await page.waitForSelector(".row")
      const result = await page.evaluate(async (mode) => {
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
        const horizontal = mode === "horizontal" || mode === "rtl"
        const scroller = mode === "page" ? document.scrollingElement : document.querySelector(horizontal ? ".viewport" : "." + mode)
        await frame()
        await frame()
        let empty = 0
        for (let i = 0; i < 20; i++) {
          if (horizontal) scroller.scrollLeft += mode === "rtl" ? -900 : 900
          else scroller.scrollTop += 900
          await frame()
          await new Promise((resolve) => {
            const probe = document.body.appendChild(document.createElement("div"))
            const observer = new ResizeObserver(() => {
              observer.disconnect()
              probe.remove()
              if (!document.elementFromPoint(300, 250)?.closest(".row")) empty++
              resolve()
            })
            observer.observe(probe)
          })
          await frame()
          await frame()
        }
        return { empty, offset: Math.abs(horizontal ? scroller.scrollLeft : scroller.scrollTop) }
      }, mode)
      expect(result.empty === 0 && result.offset >= 17999, `${mode}, measure=${measure}: no empty frames`, result)
    }
  }
  await page.close()
}, { root: import.meta.dirname })
