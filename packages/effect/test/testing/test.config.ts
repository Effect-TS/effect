// The tests of effect/testing, run by effect-test itself (self-hosted). Vitest
// runs them through SelfHosted.test.ts, and leaves the files alone otherwise.
import { TestConfig } from "effect/testing"

export default TestConfig.make({
  projects: [{
    name: "effect/testing",
    files: [
      "Test.test.ts",
      "TestAnnotation.test.ts",
      "TestConfig.test.ts",
      "TestExecutor.test.ts",
      "TestReporter.test.ts",
      "TestRpc.test.ts",
      "TestRunner.test.ts"
    ],
    timeout: "1 minute"
  }]
})
