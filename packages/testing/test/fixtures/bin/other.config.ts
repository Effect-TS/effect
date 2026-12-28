// A configuration that `--config` names: the passing file only
import { TestConfig } from "effect/testing/runner"

export default TestConfig.make({ projects: [{ name: "other", files: "passing-specs.ts" }] })
