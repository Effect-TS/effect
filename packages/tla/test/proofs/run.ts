import { proofs } from "./cases.ts"
import { verify } from "./verify.ts"

for (const [name, proof] of Object.entries(proofs)) {
  try {
    const result = await verify(proof)
    console.log(JSON.stringify({ name, ...result }))
    if (result.status === "failed") process.exitCode = 1
  } catch (error) {
    console.error(name, error)
    process.exitCode = 1
  }
}
