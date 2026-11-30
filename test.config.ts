// The test files effect-test runs in this repository (`pnpm effect-test`):
// `*.etest.ts` files, which vitest does not collect.
import * as PathFilter from "effect/PathFilter"
import * as TestConfig from "effect/testing/TestConfig"

export default TestConfig.make({
  projects: [{
    name: "effect",
    files: PathFilter.restrict("packages/*/test/**/*.etest.ts", TestConfig.ignored),
    timeout: "1 minute"
  }]
})
