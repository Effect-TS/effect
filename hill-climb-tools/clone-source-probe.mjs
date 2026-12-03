import { execSync } from "node:child_process"
import { createRequire } from "node:module"
import * as path from "node:path"
const require = createRequire(path.resolve("packages/effect/package.json"))
const { chromium } = require("playwright")
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? execSync("which chromium").toString().trim(), headless: true })
const page = await browser.newPage()
await page.route("http://localhost/", (route) => route.fulfill({ contentType: "text/html", headers: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }, body: "<!doctype html><html><body><table class=table><tbody></tbody></table></body></html>" }))
await page.goto("http://localhost/")
const res = await page.evaluate(async () => {
  const tbody = document.querySelector("tbody")
  const task = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
  const build = (i) => {
    const tr = document.createElement("tr")
    const td1 = document.createElement("td"); td1.setAttribute("class", "col-md-1"); td1.append(document.createTextNode(String(i))); tr.append(td1)
    const td2 = document.createElement("td"); td2.setAttribute("class", "col-md-4"); const a = document.createElement("a"); a.append(document.createTextNode("label " + i)); td2.append(a); tr.append(td2)
    const td3 = document.createElement("td"); td3.setAttribute("class", "col-md-1"); const a2 = document.createElement("a"); const sp = document.createElement("span"); sp.setAttribute("class", "glyphicon glyphicon-remove"); sp.setAttribute("aria-hidden", "true"); a2.append(sp); td3.append(a2); tr.append(td3)
    const td4 = document.createElement("td"); td4.setAttribute("class", "col-md-6"); tr.append(td4)
    return tr
  }
  const fill = (tr, i) => {
    const td1 = tr.firstChild; td1.firstChild.data = String(i)
    td1.nextSibling.firstChild.firstChild.data = "label " + i
    // walk like the kernel
    let n = td1.nextSibling.nextSibling; n.firstChild.firstChild; n.nextSibling
  }
  const modes = {
    private: () => { let copy; for (let i = 0; i < 1000; i++) { let tr; if (i < 3) { tr = build(i); if (i === 2) copy = tr.cloneNode(true) } else { tr = copy.cloneNode(true); fill(tr, i) } tbody.insertBefore(tr, null) } },
    previous: () => { let prev; for (let i = 0; i < 1000; i++) { let tr; if (i < 1) tr = build(i); else { tr = prev.cloneNode(true); fill(tr, i) } tbody.insertBefore(tr, null); prev = tr } },
    previousDetachedFirst: () => { let prev; for (let i = 0; i < 1000; i++) { let tr; if (i < 1) tr = build(i); else { tr = prev.cloneNode(true); fill(tr, i) } prev = tr; tbody.insertBefore(tr, null) } },
  }
  const out = {}
  for (const k of Object.keys(modes)) out[k] = []
  for (let r = 0; r < 31; r++) {
    for (const k of Object.keys(modes)) {
      tbody.textContent = ""
      await task(); await new Promise((r) => requestAnimationFrame(r)); await task()
      const t0 = performance.now(); modes[k](); out[k].push(performance.now() - t0)
      await task()
    }
  }
  const med = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, med(v).toFixed(3)]))
})
console.log(res)
await browser.close()
