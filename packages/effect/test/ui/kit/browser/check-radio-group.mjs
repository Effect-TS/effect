import { run } from "../../../../../ui/devtools/test/browser/run.mts"

// happy-dom validates a nameless radio, which Chromium doesn't.
await run("radio-group", async ({ browser, expect, failures, url }) => {
  const page = await browser.newPage()
  page.on("pageerror", (error) => failures.push("page error " + String(error)))
  const submit = async () => {
    await page.locator("#submit").click()
    await page.waitForTimeout(200)
    return page.evaluate(() => {
      const form = document.getElementById("form")
      const native = Object.assign(document.createElement("input"), { type: "radio", name: "native", required: true })
      return {
        valid: form.checkValidity(),
        message: form.querySelector("[role=radiogroup] :invalid")?.validationMessage,
        native: document.body.appendChild(native).validationMessage,
        active: document.activeElement?.id,
        submits: form.getAttribute("data-submits"),
        data: [...new FormData(form)]
      }
    })
  }
  await page.goto(url + "radio-group.html")
  // The first load compiles the kit.
  await page.locator("#hdd").waitFor({ timeout: 60_000 })
  const empty = await submit()
  expect(
    !empty.valid && empty.submits === "0" && empty.active === "hdd",
    "A required group with nothing picked blocks submit and focuses its tab stop",
    empty
  )
  expect(empty.message === empty.native, "It says what a native radio group says", empty)
  await page.locator("#nvme").click()
  const picked = await submit()
  expect(
    picked.valid && picked.submits === "1" && String(picked.data) === "storage,nvme",
    "A picked group submits its value alone",
    picked
  )
}, { root: import.meta.dirname })
