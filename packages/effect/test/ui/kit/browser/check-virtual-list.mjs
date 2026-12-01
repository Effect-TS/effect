import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("virtual-list", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  page.on("pageerror", (error) => failures.push("page error " + String(error)))

  await page.goto(url + "virtualList.html")
  await page.locator(".viewport li").first().waitFor()
  await page.evaluate(() => {
    const viewport = document.querySelector(".viewport")
    viewport.scrollTop = viewport.scrollHeight
  })
  await page.waitForTimeout(100)

  // The scroll position in each frame after the last row grows, until the
  // list's end meets the viewport's or 2 seconds pass.
  const { landed, tops } = await page.evaluate(() =>
    new Promise((resolve) => {
      const viewport = document.querySelector(".viewport")
      const list = document.querySelector(".list")
      const tops = [viewport.scrollTop]
      const until = performance.now() + 2000
      const sample = () => {
        tops.push(viewport.scrollTop)
        const landed = Math.abs(
          list.getBoundingClientRect().bottom -
            viewport.getBoundingClientRect().bottom
        ) < 1
        if (landed || performance.now() > until) resolve({ landed, tops })
        else requestAnimationFrame(sample)
      }
      document.getElementById("grow").click()
      requestAnimationFrame(sample)
    })
  )
  // A jump goes straight to the end, or stops short of it, a glide passes
  // through positions on the way.
  const first = tops[0]
  const last = tops.at(-1)
  const between = new Set(tops.filter((top) => top > first && top < last))
  expect(
    landed && between.size >= 2,
    "A smooth followEnd glides to the end when the last row grows beside other content",
    { landed, tops }
  )
}, { root: import.meta.dirname })
