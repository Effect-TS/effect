// Include linked workspace sources in Gradle's bundle inputs so changes
// outside this app trigger a release rebuild.
const { withAppBuildGradle } = require("expo/config-plugins")
const Fs = require("node:fs")
const Path = require("node:path")

const begin = "// @generated begin withWorkspaceSources"
const end = "// @generated end withWorkspaceSources"

const workspacePackages = (directory, found = new Set()) => {
  const manifest = JSON.parse(
    Fs.readFileSync(Path.join(directory, "package.json"), "utf8")
  )
  for (
    const name of Object.keys({
      ...manifest.dependencies,
      ...manifest.peerDependencies
    })
  ) {
    const link = Path.join(directory, "node_modules", name)
    if (!Fs.existsSync(link)) continue
    const real = Fs.realpathSync(link)
    if (real.split(Path.sep).includes("node_modules") || found.has(real)) {
      continue
    }
    found.add(real)
    workspacePackages(real, found)
  }
  return found
}

module.exports = (config) =>
  withAppBuildGradle(config, (config) => {
    const projectRoot = config.modRequest.projectRoot
    const directories = [...workspacePackages(projectRoot)].map((directory) =>
      JSON.stringify(
        Path.relative(projectRoot, directory).split(Path.sep).join("/")
      )
    )
    const block = [
      begin,
      "tasks.withType(com.facebook.react.tasks.BundleHermesCTask).configureEach {",
      `    [${directories.join(", ")}].each { directory ->`,
      "        inputs.files(fileTree(new File(rootDir.parentFile, directory)) {",
      "            include \"**/*.js\", \"**/*.jsx\", \"**/*.ts\", \"**/*.tsx\"",
      "            exclude \"**/android/**\", \"**/ios/**\", \"**/build/**\", \"**/node_modules/**\"",
      "        })",
      "    }",
      "}",
      end
    ].join("\n")
    const contents = config.modResults.contents
    const start = contents.indexOf(begin)
    config.modResults.contents = start === -1
      ? contents.trimEnd() + "\n\n" + block + "\n"
      : contents.slice(0, start) + block +
        contents.slice(contents.indexOf(end) + end.length)
    return config
  })
