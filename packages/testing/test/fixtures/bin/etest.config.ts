// The configuration of the fixture project of the `etest` binary: `unit` on
// the default workers, `dom` on the shipped happy-dom entry
import { WorkerEntry } from "@effect/testing"
import { TestConfig } from "effect/testing/runner"

export default TestConfig.make({
  projects: [
    { name: "unit", files: "*-specs.ts" },
    {
      name: "dom",
      files: "dom/*-specs.ts",
      workers: WorkerEntry.layer({ environment: "@effect/testing/environments/happy-dom" })
    }
  ]
})
