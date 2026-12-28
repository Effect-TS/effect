import { TestConfig } from "effect/testing/runner"

export default TestConfig.make({
  projects: [
    { name: "laws", files: "laws.ts" },
    { name: "store", files: "model.ts" }
  ]
})
