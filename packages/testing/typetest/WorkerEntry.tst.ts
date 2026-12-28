import { WorkerEntry } from "@effect/testing"
import * as ViteTestLoader from "@effect/testing/ViteTestLoader"
import type { Layer } from "effect"
import { TestConfig, TestRpc } from "effect/testing/runner"
import { describe, expect, it } from "tstyche"

declare const missingDependency: Layer.Layer<never, never, "Missing">

describe("WorkerEntry.layer", () => {
  it("supports either loader on both worker platforms in every shipped environment", () => {
    for (const platform of ["threads", "processes"] as const) {
      for (
        const environment of [
          "node",
          "@effect/testing/environments/jsdom",
          "@effect/testing/environments/happy-dom",
          "other-package",
          new URL("file:///environment.ts")
        ] as const
      ) {
        const workers = WorkerEntry.layer({ platform, environment, setup: [new URL("file:///setup.js")] })
        expect(TestConfig.make).type.toBeCallableWith({ projects: [{ name: "native", files: "*.ts", workers }] })
        expect(TestConfig.make).type.toBeCallableWith({
          projects: [{ name: "web", files: "*.tsx", workers, loader: ViteTestLoader.layerConfig() }]
        })
      }
    }
  })

  it("rejects worker-only settings in the host, including when passed through variables", () => {
    expect(WorkerEntry.layer).type.toBeCallableWith({ platform: "in-process", environment: "node" })
    const host = { platform: "in-process" } as const
    const workers = WorkerEntry.layer(host)
    expect(TestConfig.make).type.toBeCallableWith({
      projects: [{ name: "host", files: "*.ts", workers, loader: ViteTestLoader.layerConfig() }]
    })
    const environment = new URL("file:///environment.ts")
    expect(WorkerEntry.layer).type.not.toBeCallableWith({ ...host, environment })
    expect(WorkerEntry.layer).type.not.toBeCallableWith({ environment: missingDependency })
    expect(missingDependency).type.not.toBeAssignableTo<WorkerEntry.Environment>()
    const invalid = { ...host, setup: [new URL("file:///setup.ts")] }
    expect(WorkerEntry.layer).type.not.toBeCallableWith(invalid)
    expect(WorkerEntry.layer).type.not.toBeCallableWith({
      ...host,
      environment: "@effect/testing/environments/happy-dom"
    })
    expect(WorkerEntry.layer).type.not.toBeCallableWith({ ...host, environment: "@effect/testing/environments/jsdom" })
    expect(WorkerEntry.layer).type.not.toBeCallableWith({ ...host, setup: [new URL("file:///setup.js")] })
    expect(WorkerEntry.layer).type.not.toBeCallableWith({ ...host, startTimeout: 50 })
    expect(WorkerEntry.layer).type.not.toBeCallableWith({ platform: "browser" })
    expect(WorkerEntry.layer).type.not.toBeCallableWith({ ...host, environment: "other-package" })
    expect(TestConfig.make).type.not.toBeCallableWith({
      projects: [{
        name: "wrong",
        files: "*.ts",
        workers: ViteTestLoader.layerConfig(),
        loader: TestRpc.layerWorkersInProcess()
      }]
    })
  })
})
