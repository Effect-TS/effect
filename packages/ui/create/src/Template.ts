// The examples `create-effect-ui` starts projects from, and the files a new
// project gets from one.

/** Where an example runs. */
export type Target = "web" | "terminal" | "native"

/** A package manager a project can be installed with. */
export type PackageManager = "pnpm" | "npm" | "yarn" | "bun"

/** Every supported package manager, the default first. */
export const packageManagers: ReadonlyArray<PackageManager> = ["pnpm", "npm", "yarn", "bun"]

/** A text file, or a binary one in base64. */
export type File = string | { readonly base64: string }

/** An example ready to be written out as a standalone project. */
export interface Template {
  readonly name: string
  readonly description: string
  readonly target: Target
  readonly component: string
  /** The script that starts the app, such as `dev`. */
  readonly start: string
  /** File contents by path relative to the project root. */
  readonly files: Readonly<Record<string, File>>
}

/**
 * Reads the package manager that started this process from
 * `npm_config_user_agent`, which `npm create`, `pnpm create`, `yarn create`
 * and `bun create` all set.
 */
export const detectPackageManager = (userAgent: string | undefined): PackageManager | undefined => {
  const name = userAgent?.split("/")[0]
  return packageManagers.find((packageManager) => packageManager === name)
}

/** The directory and package name of a project when none is given. */
export const defaultName = "effect-ui-app"

/** Turns a directory name into a valid npm package name. */
export const packageName = (directory: string): string =>
  directory.toLowerCase().replace(/[^a-z0-9._~-]+/g, "-").replace(/^[._-]+|-+$/g, "") || defaultName

/** The command that runs a package.json script. */
export const runScript = (packageManager: PackageManager, script: string): string =>
  packageManager === "pnpm" || packageManager === "yarn"
    ? `${packageManager} ${script}`
    : `${packageManager} run ${script}`

// pnpm fails installs with unapproved build scripts. dprint's only copies its
// binary, which it does not need.
const pnpmWorkspace = `allowBuilds:
  dprint: false
`

// Yarn Berry's Plug'n'Play cannot resolve the packages Vite and Metro load.
const yarnrc = `nodeLinker: node-modules
`

/** The files of a new project named `name`, set up for `packageManager`. */
export const render = (
  template: Template,
  options: { readonly name: string; readonly packageManager: PackageManager }
): Record<string, File> => {
  const files: Record<string, File> = { ...template.files }
  const { name: _, ...manifest } = JSON.parse(template.files["package.json"] as string)
  files["package.json"] = JSON.stringify({ name: options.name, ...manifest }, null, 2) + "\n"
  files["README.md"] = readme(template, options.name, options.packageManager, manifest.scripts, {
    ...manifest.dependencies,
    ...manifest.devDependencies
  })
  if (options.packageManager === "pnpm") files["pnpm-workspace.yaml"] = pnpmWorkspace
  if (options.packageManager === "yarn") files[".yarnrc.yml"] = yarnrc
  return files
}

export const prerequisites = (template: Template): string => {
  if (template.target === "terminal") return "The start script requires Node.js 26.4+."
  if (template.name === "native-macos") return "Requires macOS, Xcode and CocoaPods."
  if (template.name === "native") {
    return "Android requires the Android SDK and a JDK. iOS requires macOS, Xcode and CocoaPods."
  }
  return ""
}

export const firstRun = (template: Template, manager: PackageManager): Array<string> => {
  const run = (script: string) => runScript(manager, script)
  if (template.name === "native-macos") return [run("pods"), run("macos")]
  if (template.name === "native") return [run("android"), `# Or for iOS: ${run("ios")}`]
  return [run(template.start)]
}

const readme = (
  template: Template,
  name: string,
  manager: PackageManager,
  scripts: Record<string, string>,
  dependencies: Record<string, string>
) => {
  const { component, files, target } = template
  const run = (script: string) => `\`${runScript(manager, script)}\``
  const paths = Object.keys(files)
  const test = paths.find((path) => /\.test\.tsx?$/.test(path))
  const cases = paths.find((path) => path.endsWith(".cases.ts"))
  const entry = "src/entry.client.ts" in files ? "src/entry.client.ts" : "src/main.ts"
  const sections = [
    `# ${name}`,
    `${template.description}. [View the original Effect UI project](https://github.com/Effect-TS/effect/tree/main/examples/ui/${template.name}).`,
    "## Run locally",
    prerequisites(template),
    `If you skipped installation, run \`${manager} install\` first.`,
    `\`\`\`sh\n${firstRun(template, manager).join("\n")}\n\`\`\``,
    target === "web" ? "Open the local URL printed by Vite." : "",
    target === "native"
      ? `The first run builds and launches the app. Once it is installed, ${run("start")} starts Metro on its own.`
      : "",
    "start:bun" in scripts ? `With Bun installed, you can also use ${run("start:bun")}.` : "",
    "## Make a change",
    `Start in [\`${component}\`](${component}). The model holds the state. The view renders it and sends messages when you interact with the app. The matching update handler computes the next model, and the view refreshes. See [\`${entry}\`](${entry}) for startup.`,
    template.name === "virtual-list"
      ? "Open `?demo=chat` to see how loading older messages preserves your scroll position."
      : "",
    template.name === "starter"
      ? "Type your name and follow `ChangedName` from the input to the update handler. Try changing the greeting in `view`."
      : "",
    "src/styles.css" in files ? "Edit [`src/styles.css`](src/styles.css) to change the styles." : "",
    "## Check your changes",
    test && "test" in scripts ? `Run ${run("test")} for the test suite. Start with [\`${test}\`](${test}).` : "",
    `Run ${run("typecheck")} to check types and ${run("lint")} to check lint rules and formatting. Use ${
      run("format")
    } to format files.`,
    "bundle" in scripts ? `Run ${run("bundle")} to check the release JavaScript bundle.` : "",
    "build" in scripts && "preview" in scripts
      ? `Use ${run("build")} for a production build and ${run("preview")} to serve it locally.`
      : ""
  ]
  if (target === "web" && "@effect/ui-devtools" in dependencies) {
    sections.push(
      "## DevTools",
      "Open the DevTools overlay in the corner of the page during development to inspect messages and model changes."
    )
    if (cases) {
      sections.push(
        `Open \`/__workbench/\` on the dev server to explore the component states defined in [\`${cases}\`](${cases}).`
      )
    }
  }
  if ("devtools" in scripts) {
    sections.push(
      "## DevTools",
      `Run ${run("devtools")} in another terminal and open the URL it prints to inspect the app.`
    )
  }
  return sections.filter(Boolean).join("\n\n") + "\n"
}
