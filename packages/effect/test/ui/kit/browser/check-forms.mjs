import { run } from "../../../../../ui/devtools/test/browser/run.mts"

await run("forms", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage()
  page.on("pageerror", (error) => failures.push("page error " + String(error)))
  const state = () => page.evaluate(() => {
    const form = document.getElementById("form")
    return {
      valid: form.checkValidity(),
      invalid: [...form.querySelectorAll(":invalid")].map((e) => e.outerHTML),
      active: document.activeElement?.id,
      submits: form.getAttribute("data-submits"),
      data: [...new FormData(form)],
      switchDisabled: document.querySelector("[role=switch]")?.disabled
    }
  })
  await page.goto(url + "forms.html?kind=radio")
  await page.waitForTimeout(200)
  await page.locator("#submit").click()
  await page.waitForTimeout(200)
  const radio = await state()
  expect(!radio.valid && radio.submits === "0" && radio.active === "hdd", "A required group with nothing picked blocks submit and focuses its tab stop", radio)
  await page.locator("#nvme").click()
  await page.locator("#submit").click()
  await page.waitForTimeout(200)
  const picked = await state()
  expect(picked.valid && picked.submits === "1", "A picked group submits", picked)
  for (const kind of ["inner", "outer", "chained"]) {
    await page.goto(url + "forms.html?kind=" + kind)
    await page.waitForTimeout(200)
    await page.locator("#submit").click()
    await page.waitForTimeout(200)
    const s = await state()
    expect(s.valid && s.submits === "1" && s.switchDisabled && s.data.length === 0, "A switch disabled by a field or a chained disabled is disabled, valid and submits nothing, " + kind, s)
  }
}, { root: import.meta.dirname })
