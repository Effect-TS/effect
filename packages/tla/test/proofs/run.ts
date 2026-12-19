import { proofs } from "./cases.ts"
import { pairs, witness } from "./generated.ts"
import { report, search } from "./search.ts"
import { verify } from "./verify.ts"

const discovery = search()
report(discovery)
const checks = {
  ...proofs,
  pairs,
  ...Object.fromEntries([...discovery.failures].map(([rule, failure]) => [rule, witness(failure.programs, rule)]))
}
for (const [name, proof] of Object.entries(checks)) {
  try {
    const result = await verify(proof)
    console.log(JSON.stringify({ name, ...result }))
    if (result.status === "failed") process.exitCode = 1
  } catch (error) {
    console.error(name, error)
    process.exitCode = 1
  }
}
