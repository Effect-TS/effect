import { NativeMetro } from "@effect/ui-native/node"
import { getDefaultConfig, mergeConfig } from "@react-native/metro-config"
import * as Path from "node:path"

export default NativeMetro.withEffectUi(
  mergeConfig(getDefaultConfig(import.meta.dirname), {
    // The screens are in ../native, and pnpm links the workspace packages from
    // the repository.
    watchFolders: [Path.resolve(import.meta.dirname, "../../..")],
    resolver: {
      // Resolve React Native from this app: the workspace version is newer
      // than react-native-macos supports.
      nodeModulesPaths: [Path.join(import.meta.dirname, "node_modules")]
    }
  }),
  // A release pre-bundles the CLI's `--entry-file`, index.js.
  { platforms: ["macos"] }
)
