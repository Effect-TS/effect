import { run } from "./run.mts"

await run("progress", `
  <style>.track { width: 200px; height: 10px }</style>
  <div id="root"></div>
  <script>
    globalThis.violations = []
    document.addEventListener("securitypolicyviolation", event => violations.push(event.effectiveDirective))
  </script>
`, async (page, expect) => {
  const fill = await page.locator(".fill").boundingBox()
  const bar = await page.getByRole("progressbar").boundingBox()
  expect(fill.width === 80, "40% of the 200px track", fill)
  expect(bar.height === 10, "the hidden label adds no height to the track", bar)
  await page.evaluate(() => globalThis.advance())
  await page.locator('[aria-valuenow="70"]').waitFor()
  const updated = await page.locator(".fill").boundingBox()
  expect(updated.width === 140, "70% of the track after an update", updated)
  const progress = await page.locator("form").evaluate(form => getComputedStyle(form).getPropertyValue("--progress"))
  expect(progress === "70%", "form styles update despite a control named style", progress)
  const violations = await page.evaluate(() => globalThis.violations)
  expect(violations.length === 0, "no CSP violations", violations)
}, {
  "content-security-policy": "style-src-attr 'none'"
})
