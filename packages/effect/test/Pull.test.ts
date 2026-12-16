import { describe, it } from "@effect/vitest"
import { Cause, Exit, Result } from "effect"
import * as Pull from "effect/Pull"
import { Assert } from "effect/testing"

describe("Pull", () => {
  describe("filterDone", () => {
    it("succeeds when the done signal is the only failure", () => {
      const result = Pull.filterDone(Cause.fail(Cause.Done("leftover")))
      Assert.equals(result, Result.succeed(Cause.Done("leftover")))
    })

    it("strips the done signal when merged with other failures", () => {
      const cause = Cause.combine(Cause.fail(Cause.Done("leftover")), Cause.die("boom"))
      const result = Pull.filterDone(cause)
      Assert.equals(result, Result.fail(Cause.die("boom")))
    })

    it("fails with the original cause when no done signal is present", () => {
      const cause = Cause.fail("error")
      Assert.failure(Pull.filterDone(cause), cause)
    })

    it("succeeds when the done signal is merged only with interruptions", () => {
      const cause = Cause.combine(Cause.interrupt(1), Cause.fail(Cause.Done("leftover")))
      Assert.success(Pull.filterDone(cause), Cause.Done("leftover"))
    })
  })

  describe("doneExitFromCause", () => {
    it("treats a pure done cause as success", () => {
      const exit = Pull.doneExitFromCause(Cause.fail(Cause.Done("leftover")))
      Assert.equals(exit, Exit.succeed("leftover"))
    })

    it("fails with the stripped cause when the done signal was merged with a failure", () => {
      const cause = Cause.combine(Cause.fail(Cause.Done("leftover")), Cause.die("boom"))
      Assert.exitFailure(Pull.doneExitFromCause(cause), Cause.die("boom"))
    })
  })
})
