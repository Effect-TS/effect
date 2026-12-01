// Chromium rings a script's focus when the page's last focus didn't come from
// a pointer, which a fresh page counts as. Each flow loads a fresh page, so
// one flow's pointer focus doesn't hide a ring in the next.

/**
 * Loads `path`, runs `steps` and returns each element focused, by its `id`
 * or, in a popup, its text, and whether it matched `:focus-visible`.
 */
export const focusRings = async (page, path, steps) => {
  await page.goto(path)
  await page.evaluate(() => {
    globalThis.rings = []
    addEventListener("focusin", (event) => {
      const target = event.composedPath()[0]
      rings.push([
        target.closest("[role=menu],[role=listbox]")
          ? target.textContent
          : "#" + target.id,
        target.matches(":focus-visible")
      ])
    }, true)
  })
  for (const step of steps) {
    await step()
    await page.waitForTimeout(100)
  }
  return page.evaluate(() => globalThis.rings)
}

/** The elements of `rings` focused with or without a ring. */
export const ringed = (rings, ring) =>
  rings.filter(([, visible]) => visible === ring).map(([name]) => name)
