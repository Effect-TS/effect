// A configuration file for `TestConfig.load`
import { TestConfig } from "effect/testing/runner"

export default TestConfig.make({ projects: [{ name: "unit", files: "**/*.test.ts" }], bail: 3 })
