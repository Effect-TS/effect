// Add the app's own hosted view, `AppBadge.swift`, to the iOS project and
// register it before React Native starts. The shared app renders it on
// Controls with `Native.hostedView("AppBadge")`.
const { IOSConfig, withAppDelegate, withDangerousMod, withXcodeProject } = require("expo/config-plugins")
const Fs = require("node:fs")
const Path = require("node:path")
const insertAfter = require("./insertAfter.cjs")

const source = Path.join(__dirname, "AppBadge.swift")

module.exports = (config) => {
  config = withDangerousMod(config, [
    "ios",
    (config) => {
      const name = IOSConfig.XcodeUtils.getProjectName(config.modRequest.projectRoot)
      Fs.copyFileSync(source, Path.join(config.modRequest.platformProjectRoot, name, "AppBadge.swift"))
      return config
    }
  ])
  config = withXcodeProject(config, (config) => {
    const name = IOSConfig.XcodeUtils.getProjectName(config.modRequest.projectRoot)
    const filepath = `${name}/AppBadge.swift`
    if (!config.modResults.hasFile(filepath)) {
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath,
        groupName: name,
        project: config.modResults
      })
    }
    return config
  })
  return withAppDelegate(config, (config) => {
    // The template may write `internal import Expo`. AppBadge.swift imports
    // EffectUINative plainly, and Swift rejects a module imported with
    // different access levels, so this import stays plain too.
    let contents = insertAfter(config.modResults.contents, /^(\w+ )?import Expo$/m, "import EffectUINative", "AppDelegate")
    contents = insertAfter(
      contents,
      /didFinishLaunchingWithOptions[^{]*\{/,
      "    EffectUI.register(\"AppBadge\", props: [\"count\", \"badgeColor\"]) { AppBadge($0) }",
      "AppDelegate"
    )
    config.modResults.contents = contents
    return config
  })
}
