// A configuration file without a default export
import { TestConfig } from "effect/testing/runner"

export const config = TestConfig.make({ projects: [] })
