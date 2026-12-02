// A configuration whose reporters show an annotation of its tests
import { TestConfig } from "effect/testing"
import { issue } from "./annotations.ts"

export default TestConfig.make({
  projects: [{ name: "payments", files: "specs/**/*.test.ts" }],
  annotations: [issue]
})
