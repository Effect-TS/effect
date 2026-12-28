import type { TestAnnotation } from "effect/testing"
import { TestReport } from "effect/testing/runner"
import { describe, expect, it } from "tstyche"

declare const run: TestReport.Run<TestAnnotation.Encoded>
declare const file: TestReport.File<TestAnnotation.Encoded>
declare const report: TestReport.Report
declare const node: TestReport.Node

describe("TestReport", () => {
  it("looks up a test or a suite in one file, never across the files of a run", () => {
    expect(TestReport.test(file, ["math", "adds"])).type.toBe<TestReport.Test<TestAnnotation.Encoded> | undefined>()
    expect(TestReport.suite(file, "")).type.toBe<TestReport.Suite<TestAnnotation.Encoded> | undefined>()
    expect(TestReport.test(report, "0")).type.toBe<TestReport.Test | undefined>()
    expect(TestReport.suite(node, ["math"])).type.toBe<TestReport.Suite | undefined>()

    expect(TestReport.test).type.not.toBeCallableWith(run, ["math", "adds"])
    expect(TestReport.suite).type.not.toBeCallableWith(run, "")
  })
})
