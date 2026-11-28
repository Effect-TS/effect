// Self time of the frames matching a pattern, grouped by caller chain, from a .cpuprofile:
//   node cpu-callers.mjs <file> <substring of "functionName url:line"> [depth] [top]
// Shows which call path makes a helper hot when cpu-functions.mjs only names the helper.
import fs from "node:fs"
const [file, pattern, depth = "6", top = "8"] = process.argv.slice(2)
const profile = JSON.parse(fs.readFileSync(file))
const byId = new Map(profile.nodes.map((node) => [node.id, node]))
const parent = new Map()
for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id)
const self = new Map()
for (let i = 0; i < profile.samples.length; i++) {
  self.set(profile.samples[i], (self.get(profile.samples[i]) ?? 0) + (profile.timeDeltas[i] ?? 0))
}
const chains = new Map()
for (const node of profile.nodes) {
  const frame = node.callFrame
  if (!`${frame.functionName} ${frame.url}:${frame.lineNumber}`.includes(pattern)) continue
  const chain = []
  for (let id = node.id, n = 0; n < Number(depth) && id !== undefined; n++, id = parent.get(id)) {
    const { functionName, lineNumber } = byId.get(id).callFrame
    chain.push(`${functionName || "(anonymous)"}:${lineNumber}`)
  }
  const key = chain.join(" < ")
  chains.set(key, (chains.get(key) ?? 0) + (self.get(node.id) ?? 0))
}
for (const [chain, micros] of [...chains].sort((a, b) => b[1] - a[1]).slice(0, Number(top))) {
  console.log(`${(micros / 1000).toFixed(0).padStart(7)}ms ${chain}`)
}
