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

  // The scroll position in each frame after the last row grows.
  const { past, tops } = await page.evaluate(() =>
    new Promise((resolve) => {
      const viewport = document.querySelector(".viewport")
      const tops = [viewport.scrollTop]
      const sample = () => {
        tops.push(viewport.scrollTop)
        if (tops.length < 30) return requestAnimationFrame(sample)
        // How far the list's end ends up past the viewport's.
        const past = document.querySelector(".list").getBoundingClientRect().bottom -
          viewport.getBoundingClientRect().bottom
        resolve({ past, tops })
      }
      document.getElementById("grow").click()
      requestAnimationFrame(sample)
    })
  )
  expect(
    // A jump lands within a frame or two, a glide takes many.
    tops[5] < tops.at(-1) && Math.abs(past) < 1,
    "A smooth followEnd glides to the end when the last row grows beside other content",
    { past, tops }
  )
}, { root: import.meta.dirname })
