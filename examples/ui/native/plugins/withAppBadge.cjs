// Add the app's own hosted view, `AppBadge.swift`, to the iOS project and
// register it before React Native starts. The shared app renders it on
// Controls with `Native.hostedView("AppBadge")`.
const { IOSConfig, withAppDelegate, withDangerousMod, withXcodeProject } = require("expo/config-plugins")
const Fs = require("node:fs")
const Path = require("node:path")

const source = Path.join(__dirname, "AppBadge.swift")

const insertAfter = (contents, anchor, line) => {
  if (contents.includes(line)) return contents
  const match = contents.match(anchor)
  if (match === null) throw new Error("withAppBadge: no place to register AppBadge in AppDelegate")
  const end = match.index + match[0].length
  return contents.slice(0, end) + "\n" + line + contents.slice(end)
}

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
    // Match the template's access modifier, as in `internal import Expo`.
    const expo = /^(\w+ )?import Expo$/m
    const modifier = config.modResults.contents.match(expo)?.[1] ?? ""
    let contents = insertAfter(config.modResults.contents, expo, `${modifier}import EffectUINative`)
    contents = insertAfter(
      contents,
      /didFinishLaunchingWithOptions[^{]*\{/,
      "    EffectUI.register(\"AppBadge\", props: [\"count\", \"badgeColor\"]) { AppBadge($0) }"
    )
    config.modResults.contents = contents
    return config
  })
}
