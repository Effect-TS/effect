// A configuration module, as TestConfig.load imports it
import { TestConfig } from "effect/testing"

export default TestConfig.make({
  projects: [{ name: "unit", include: ["**/*.test.ts"], timeout: "5 seconds" }],
  maxWorkers: 2
})
