// Real core test files, translated to effect/testing, run by effect-test
import { TestConfig } from "effect/testing"

export default TestConfig.make({
  projects: [{ name: "core", include: ["*.spec.ts"], timeout: "30 seconds" }]
})
