import { run } from "./run.mts"

await run("ssr", "", async (page, expect) => {
  const { dialog, modal, nativeDefaults, popover } = await page.evaluate(() =>
    globalThis.results
  )
  expect(popover.open, "a popover open from the start hydrates open", popover)
  expect(modal.open, "a dialog modal from the start hydrates modal", modal)
  expect(
    dialog.open && !dialog.window,
    "a dialog open but not modal hydrates without an iframe",
    dialog
  )
  expect(
    typeof nativeDefaults === "object" &&
      nativeDefaults.movedValue === "26" &&
      nativeDefaults.model?.movedRange === "26" &&
      Array.isArray(nativeDefaults.seen) &&
      nativeDefaults.seen.length === 1 &&
      nativeDefaults.seen[0] === "Input movedRange=26",
    "untouched range and color inputs stay silent while a moved slider reports once",
    nativeDefaults
  )
})
