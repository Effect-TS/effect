import { TestConfig } from "effect/testing/runner"

export default TestConfig.make({
  projects: [{ name: "unit", files: ["src/math.test.ts"].values(), timeout: "1 second" }]
})
