import { NativeMetro } from "@effect/ui-native/node"
import { getDefaultConfig, mergeConfig } from "@react-native/metro-config"
import * as Path from "node:path"

const root = Path.resolve(import.meta.dirname, "../../..")

// The screens are examples/ui/native's. Metro serves the workspace's sources, and
// resolves React Native from this app for all of them: the workspace's own
// React Native is a later version than react-native-macos tracks.
export default NativeMetro.withEffectUi(
  mergeConfig(getDefaultConfig(import.meta.dirname), {
    watchFolders: [root],
    resolver: {
      nodeModulesPaths: [Path.join(import.meta.dirname, "node_modules")]
    }
  }),
  // A release pre-bundles the CLI's `--entry-file`, index.js.
  { platforms: ["macos"] }
)
