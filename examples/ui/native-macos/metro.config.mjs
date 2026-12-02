import { NativeMetro } from "@effect/ui-native/node"
import { getDefaultConfig, mergeConfig } from "@react-native/metro-config"
import * as Path from "node:path"

const root = Path.resolve(import.meta.dirname, "../../..")

// Resolve React Native from this app: the workspace version is newer
// than react-native-macos supports.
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
