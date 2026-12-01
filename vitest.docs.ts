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
    passWithNoTests: true,
    testTimeout: 10_000,
    include: [],
    includeSource: [
      "packages/*/src/**/*.ts",
      "packages/*/*/src/**/*.ts"
    ]
  }
})
