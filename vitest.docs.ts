import * as Doctest from "@effect/doctest/Plugin"
import * as NativeVitest from "@effect/ui-native/node/NativeVitest"
import { defineConfig } from "vitest/config"

export default defineConfig({
  // NativeVitest loads the React Native modules @effect/ui-native's examples import.
  plugins: [Doctest.plugin(), NativeVitest.plugin()],
  resolve: {
    tsconfigPaths: true
  },
  test: {
    // One reused worker evaluates the module graph once instead of once per file.
    // Keep a single worker: with more, Vitest re-evaluates a source file when its
    // own doctests run, which leaves two copies of that module in the worker.
    isolate: false,
    maxWorkers: 1,
    passWithNoTests: true,
    testTimeout: 10_000,
    include: [],
    includeSource: [
      "packages/*/src/**/*.ts",
      "packages/*/*/src/**/*.ts"
    ]
  }
})
