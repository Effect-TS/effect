// Laid-out clear: time tbody.textContent = "" on 1000 bench-shaped rows that were laid out first, by how the rows were made.
// Usage (from the effect checkout): node clear-layout-probe.mjs [reps=31]
import { execSync } from "node:child_process"
import { createRequire } from "node:module"
import * as path from "node:path"
const require = createRequire(path.resolve("packages/effect/package.json"))
const { chromium } = require("playwright")
const reps = Number(process.argv[2] ?? 31)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? execSync("which chromium").toString().trim(), headless: true })
const page = await browser.newPage()
await page.route("http://localhost/", (route) => route.fulfill({ contentType: "text/html", headers: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }, body: "<!doctype html><html><body><table class=table><tbody></tbody></table></body></html>" }))
await page.goto("http://localhost/")
const res = await page.evaluate(async (reps) => {
  const tbody = document.querySelector("tbody")
  const task = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
  const el = (tag, cls, how) => {
    const e = document.createElement(tag)
    if (cls !== undefined) { if (how === "prop") e.className = cls; else if (how !== "none") e.setAttribute("class", cls) }
    return e
  }
  const build = (i, how) => {
    const tr = document.createElement("tr")
    const td1 = el("td", "col-md-1", how); td1.append(String(i)); tr.append(td1)
    const td2 = el("td", "col-md-4", how); const a = document.createElement("a"); a.append("label " + i); td2.append(a); tr.append(td2)
    const td3 = el("td", "col-md-1", how); const a2 = document.createElement("a"); const sp = el("span", "glyphicon glyphicon-remove", how); if (how !== "none") sp.setAttribute("aria-hidden", "true"); a2.append(sp); td3.append(a2); tr.append(td3)
    tr.append(el("td", "col-md-6", how))
    return tr
  }
  const share = (node) => { node.cloneNode(false); for (let c = node.firstElementChild; c !== null; c = c.nextElementSibling) share(c) }
  const fill = (tr, i) => { tr.firstChild.firstChild.data = String(i); tr.children[1].firstChild.firstChild.data = "label " + i }
  const modes = {
    setAttribute: () => { for (let i = 0; i < 1000; i++) tbody.append(build(i, "attr")) },
    "setAttribute, then each element cloned once": () => { for (let i = 0; i < 1000; i++) { const tr = build(i, "attr"); share(tr); tbody.append(tr) } },
    "cloned from the previous row": () => { let prev; for (let i = 0; i < 1000; i++) { const tr = i === 0 ? build(i, "attr") : prev.cloneNode(true); if (i > 0) fill(tr, i); tbody.append(tr); prev = tr } },
    "setAttribute on one element per cell, shallow copies of it for each row": () => {
      const t = build(0, "attr"); const cells = [t.children[0], t.children[1], t.children[2], t.children[3], t.children[2].firstChild.firstChild]
      for (let i = 0; i < 1000; i++) {
        const tr = document.createElement("tr")
        const td1 = cells[0].cloneNode(false); td1.append(String(i)); tr.append(td1)
        const td2 = cells[1].cloneNode(false); const a = document.createElement("a"); a.append("label " + i); td2.append(a); tr.append(td2)
        const td3 = cells[2].cloneNode(false); const a2 = document.createElement("a"); a2.append(cells[4].cloneNode(false)); td3.append(a2); tr.append(td3)
        tr.append(cells[3].cloneNode(false)); tbody.append(tr)
      }
    },
    className: () => { for (let i = 0; i < 1000; i++) tbody.append(build(i, "prop")) },
    "no attributes": () => { for (let i = 0; i < 1000; i++) tbody.append(build(i, "none")) }
  }
  const out = {}
  for (const k of Object.keys(modes)) out[k] = []
  for (let r = 0; r < reps; r++) {
    for (const k of Object.keys(modes)) {
      modes[k]()
      tbody.getBoundingClientRect()
      await new Promise((r) => requestAnimationFrame(r)); await task()
      const t0 = performance.now(); tbody.textContent = ""; out[k].push(performance.now() - t0)
      await task()
    }
  }
  const med = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, med(v).toFixed(3) + " ms"]))
}, reps)
console.log(res)
await browser.close()
