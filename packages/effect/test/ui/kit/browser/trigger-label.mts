import type { Page } from "playwright"
import type { Context } from "../../../../../ui/devtools/test/browser/run.mts"

export const checkTriggerLabel = async (page: Page, expect: Context["expect"]) => {
  const label = page.locator("label")
  const state = () => label.evaluate((label: HTMLLabelElement) => ({
    expanded: label.control!.getAttribute("aria-expanded"),
    events: label.form!.dataset.events,
    submitted: label.form!.dataset.submitted
  }))
  await label.evaluate((label: HTMLLabelElement) => {
    const form = label.form!
    form.addEventListener("submit", (event) => {
      event.preventDefault()
      form.dataset.submitted = "true"
    })
  })
  await label.click()
  const opened = await state()
  expect(
    opened.expanded === "true" && opened.events === "open" && opened.submitted === undefined,
    "Clicking the label opens the popup once without submitting the form",
    opened
  )
  // Hold the press long enough for focus to move before the forwarded click.
  await label.click({ delay: 100 })
  const closed = await state()
  expect(
    closed.expanded === "false" && closed.events === "open close" && closed.submitted === undefined,
    "Clicking the label again closes the popup once without reopening it or submitting the form",
    closed
  )
}
