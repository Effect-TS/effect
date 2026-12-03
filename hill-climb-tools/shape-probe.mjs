// Measures building the rows benchmark's 1000 rows into a connected tbody node by node, as the renderer
// does, against cloning a reusable row shape and filling it. Script time only, as bench-ui measures.
// Usage: node shape-probe.mjs [reps=60] [rows=1000]. Run from the effect repo root.
import { execSync } from "node:child_process"
import { createRequire } from "node:module"
import * as path from "node:path"
const require = createRequire(path.resolve("packages/effect/package.json"))
const { chromium } = require("playwright")
const reps = Number(process.argv[2] ?? 60)
const count = Number(process.argv[3] ?? 1000)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? execSync("which chromium").toString().trim(), headless: true })
const page = await browser.newPage()
await page.setContent("<!doctype html><html><body><table class='table'><tbody></tbody></table></body></html>")
const result = await page.evaluate(([reps, count]) => {
  const tbody = document.querySelector("tbody")
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.setAttribute("class", cls); return e }
  // Node by node: each element is made, given its attributes, and its children placed before it is.
  const build = (i) => {
    const tr = document.createElement("tr")
    const td1 = el("td", "col-md-1"); td1.insertBefore(document.createTextNode(String(i)), null); tr.insertBefore(td1, null)
    const td2 = el("td", "col-md-4"); const a = document.createElement("a"); a.insertBefore(document.createTextNode("label " + i), null); td2.insertBefore(a, null); tr.insertBefore(td2, null)
    const td3 = el("td", "col-md-1"); const a2 = document.createElement("a"); const span = el("span", "glyphicon glyphicon-remove"); span.setAttribute("aria-hidden", "true"); a2.insertBefore(span, null); td3.insertBefore(a2, null); tr.insertBefore(td3, null)
    tr.insertBefore(el("td", "col-md-6"), null)
    return [tr, td1, td1.firstChild, td2, a, a.firstChild, td3, a2, span, tr.lastChild]
  }
  const full = build(0)[0]
  full.firstChild.firstChild.data = ""; full.childNodes[1].firstChild.firstChild.data = ""
  // Every node of a clone, in creation order, as the renderer would need them for its records.
  const walk = (node, out) => { out.push(node); for (let c = node.firstChild; c !== null; c = c.nextSibling) walk(c, out); return out }
  const cloneFull = (i) => {
    const tr = full.cloneNode(true)
    const nodes = walk(tr, [])
    nodes[2].data = String(i); nodes[5].data = "label " + i
    return nodes
  }
  // Tags only: attributes and texts written after the clone.
  const bare = document.createElement("tr")
  for (const kids of [["#"], ["a#"], ["a", "span"], []]) {
    const td = bare.appendChild(document.createElement("td"))
    let at = td
    for (const k of kids) at = k === "#" ? (at.appendChild(document.createTextNode("")), at) : k === "a#" ? (at.appendChild(document.createElement("a")).appendChild(document.createTextNode("")), at) : at.appendChild(document.createElement(k))
  }
  const cloneTags = (i) => {
    const nodes = walk(bare.cloneNode(true), [])
    nodes[1].setAttribute("class", "col-md-1"); nodes[2].data = String(i)
    nodes[3].setAttribute("class", "col-md-4"); nodes[5].data = "label " + i
    nodes[6].setAttribute("class", "col-md-1"); nodes[8].setAttribute("class", "glyphicon glyphicon-remove"); nodes[8].setAttribute("aria-hidden", "true")
    nodes[9].setAttribute("class", "col-md-6")
    return nodes
  }
  // Clone each element shallowly from a prototype that already has its attributes, building the tree.
  const protos = new Map()
  const proto = (tag, cls, aria) => { const k = tag + "|" + cls + "|" + aria; let p = protos.get(k); if (!p) { p = el(tag, cls); if (aria) p.setAttribute("aria-hidden", aria); protos.set(k, p) } return p.cloneNode(false) }
  const shallow = (i) => {
    const tr = proto("tr")
    const td1 = proto("td", "col-md-1"); td1.insertBefore(document.createTextNode(String(i)), null); tr.insertBefore(td1, null)
    const td2 = proto("td", "col-md-4"); const a = proto("a"); a.insertBefore(document.createTextNode("label " + i), null); td2.insertBefore(a, null); tr.insertBefore(td2, null)
    const td3 = proto("td", "col-md-1"); const a2 = proto("a"); const span = proto("span", "glyphicon glyphicon-remove", "true"); a2.insertBefore(span, null); td3.insertBefore(a2, null); tr.insertBefore(td3, null)
    tr.insertBefore(proto("td", "col-md-6"), null)
    return [tr]
  }
  const variants = { build, cloneFull, cloneTags, shallow }
  const times = Object.fromEntries(Object.keys(variants).map((k) => [k, []]))
  const keys = Object.keys(variants)
  for (let r = 0; r < reps; r++) {
    for (let j = 0; j < keys.length; j++) {
      const k = keys[(r + j) % keys.length]
      tbody.textContent = ""
      const f = variants[k]
      const start = performance.now()
      for (let i = 0; i < count; i++) tbody.insertBefore(f(i)[0], null)
      times[k].push(performance.now() - start)
    }
  }
  tbody.textContent = ""
  const med = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  return Object.fromEntries(keys.map((k) => [k, med(times[k])]))
}, [reps, count])
await browser.close()
const base = result.build
for (const [k, t] of Object.entries(result)) console.log(k.padEnd(10), t.toFixed(3), "ms", ((t / base - 1) * 100).toFixed(1) + "% vs build")
