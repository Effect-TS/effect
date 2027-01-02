import * as NativeVitest from "@effect/ui-native/node/NativeVitest"
import { defineConfig } from "vitest/config"

// Tests load react-native-macos in place of react-native, as Metro does.
export default defineConfig({
  plugins: [NativeVitest.plugin({ platform: "macos" })]
})
