// The tests of effect/testing, run by effect-test itself (self-hosted). Vitest
// runs them through SelfHosted.test.ts, and leaves the files alone otherwise
// (effectSelfHostedTests in vitest.config.ts).
import { TestConfig } from "effect/testing"

export default TestConfig.make({
  projects: [{
    name: "effect/testing",
    // every test file here, except the ones vitest runs
    files: ["*.test.ts", "!TestSchema.test.ts", "!SelfHosted.test.ts"],
    timeout: "1 minute"
  }]
})
