// A configuration, as effect-test loads it
import { TestConfig } from "effect/testing"

export default TestConfig.make({
  projects: [{ name: "math", files: "specs/**/*.test.ts" }]
})
