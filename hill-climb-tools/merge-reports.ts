// Merges hostperf reports of the same tree into one, as if their rounds had come from a
// single run, so chunks measured at different times can be compared as one sample:
//   node hill-climb-tools/merge-reports.ts OUT.json CHUNK.json [CHUNK.json ...]
import { readFileSync, writeFileSync } from "node:fs"
import { median } from "../packages/effect/benchmark/hostperf/stats.ts"

const [out, ...chunks] = process.argv.slice(2)
const reports = chunks.map((path) => JSON.parse(readFileSync(path, "utf8")))
const merged = reports[0]
// Chunks may cover different hosts (alternate-lanes.sh runs one host per chunk), so
// rounds are counted per host
const hostRounds = new Map<string, number>(merged.hosts.map((h: any) => [h.host, merged.settings.rounds]))
for (const report of reports.slice(1)) {
  merged.durationMs += report.durationMs
  merged.git.dirty ||= report.git.dirty
  for (const host of report.hosts) {
    hostRounds.set(host.host, (hostRounds.get(host.host) ?? 0) + report.settings.rounds)
    const target = merged.hosts.find((h: any) => h.host === host.host)
    if (target === undefined) {
      merged.hosts.push(host)
      continue
    }
    target.durationMs += host.durationMs
    target.errors.push(...host.errors)
    for (const result of host.cases) {
      target.cases.find((c: any) => c.name === result.name).rounds.push(...result.rounds)
    }
  }
}
merged.settings.rounds = Math.max(...hostRounds.values())
const hostOrder = ["node", "bun", "chromium", "webkit"]
merged.hosts.sort((a: any, b: any) => hostOrder.indexOf(a.host) - hostOrder.indexOf(b.host))
for (const host of merged.hosts) {
  for (const result of host.cases) {
    const samples: Array<number> = result.rounds.flatMap((round: any) => round.samples)
    result.medianNs = median(samples)
    result.minNs = Math.min(...samples)
    result.maxNs = Math.max(...samples)
  }
}
writeFileSync(out, JSON.stringify(merged, null, 2))
