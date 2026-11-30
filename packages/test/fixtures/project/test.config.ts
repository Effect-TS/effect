// A configuration, as effect-test loads it
import { TestConfig } from "effect/testing"

export default TestConfig.make({
  projects: [{ name: "math", include: ["specs/**/*.test.ts"] }]
})
