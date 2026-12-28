import * as Context from "../../Context.ts"
import { registerFailureKey } from "../../internal/arbitrary/runner.ts"
import type { Report } from "../TestConcurrent.ts"
import type * as Recipe from "./checkRecipe.ts"

export const concurrent = Symbol.for("effect/testing/concurrentCheck")
export const Expected = Context.Reference<Recipe.Schedule | undefined>("effect/testing/concurrentSchedule", {
  defaultValue: () => undefined
})

export class ConcurrentFailure extends Error {
  readonly report: Report<unknown, unknown, unknown>
  constructor(report: Report<unknown, unknown, unknown>) {
    const verdict = report.verdict
    const kind = verdict._tag === "Invariant" ?
      verdict.phase :
      verdict._tag === "Inconclusive"
      ? verdict.reason
      : undefined
    super(verdict._tag + (kind === undefined ? "" : " " + kind))
    this.name = "ConcurrentFailure"
    this.report = report
    registerFailureKey(this, JSON.stringify(["concurrent", report.schedule.version, verdict._tag, kind]))
  }
}
