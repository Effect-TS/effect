// Prints self and inclusive ms per function of a .cpuprofile. Usage: node prof.mjs <file> [top]
import fs from "node:fs"
const file = process.argv[2]
const top = Number(process.argv[3] ?? 40)
const p = JSON.parse(fs.readFileSync(file, "utf8"))
const byId = new Map(p.nodes.map(n => [n.id, n]))
const parent = new Map()
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
const self = new Map(), incl = new Map()
let total = 0
for (let i = 1; i < p.samples.length; i++) {
  const dt = p.timeDeltas[i] ?? 0
  let id = p.samples[i]
  const n = byId.get(id)
  const fn = n.callFrame.functionName
  if (fn === "(idle)" || fn === "(program)") continue
  total += dt
  const key = (n) => (n.callFrame.functionName || "(anon)") + ":" + n.callFrame.lineNumber
  self.set(key(n), (self.get(key(n)) ?? 0) + dt)
  const seen = new Set()
  while (id !== undefined) {
    const k = key(byId.get(id))
    if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + dt) }
    id = parent.get(id)
  }
}
console.log("total busy ms", (total/1000).toFixed(2))
const pr = (m, label) => { console.log("--", label); for (const [k, v] of [...m].sort((a,b)=>b[1]-a[1]).slice(0, top)) console.log((v/1000).toFixed(3).padStart(8), k) }
pr(self, "self"); pr(incl, "inclusive")
