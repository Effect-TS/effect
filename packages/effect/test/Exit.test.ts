import { describe, it } from "@effect/vitest"
import { Cause, Exit } from "effect"
import { Assert } from "effect/testing"
import { inspect } from "node:util"

describe("Exit", () => {
  it("uses reasons in failed runtime JSON and Node inspection", () => {
    const exit = Exit.fail("boom")
    const json = {
      _id: "Exit",
      _tag: "Failure",
      cause: { _id: "Cause", reasons: [{ _tag: "Fail", error: "boom" }] }
    }
    Assert.strictEquals(JSON.stringify(exit.toJSON()), JSON.stringify(json))
    Assert.strictEquals(JSON.stringify(exit), JSON.stringify(json))
    Assert.strictEquals(inspect(exit), inspect(json))
  })

  it("toString", () => {
    Assert.strictEquals(Exit.succeed(1).toString(), "Success(1)")
    Assert.strictEquals(Exit.fail("error").toString(), `Failure(Cause([Fail("error")]))`)
    Assert.strictEquals(Exit.die("error").toString(), `Failure(Cause([Die("error")]))`)
    Assert.strictEquals(Exit.interrupt(1).toString(), `Failure(Cause([Interrupt(1)]))`)
    Assert.strictEquals(Exit.interrupt(undefined).toString(), `Failure(Cause([Interrupt(undefined)]))`)
  })

  it("error mapping keeps defects and interrupts", () => {
    const defect = new Error("boom")
    const self = Exit.failCause(Cause.fromReasons([
      Cause.makeFailReason("error"),
      Cause.makeInterruptReason(1),
      Cause.makeDieReason(defect)
    ]))
    const onFailure = () => "mapped"
    const expected = Exit.failCause(Cause.fromReasons([
      Cause.makeFailReason("mapped"),
      Cause.makeInterruptReason(1),
      Cause.makeDieReason(defect)
    ]))
    Assert.equals(Exit.mapError(self, onFailure), expected)
    Assert.equals(Exit.mapBoth(self, { onFailure, onSuccess: (a) => a }), expected)
  })
})
