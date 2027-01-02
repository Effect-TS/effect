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

export const workbenchCase = (template: Template) =>
  template.target === "web" ? Object.keys(template.files).find((path) => path.endsWith(".cases.ts")) : undefined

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
  const cases = workbenchCase(template)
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
      ? "Enter your name and choose **Say hello**. Try **Ada** to see the first request fail, then choose **Retry**. Reload to repeat the failure.\n\n" +
        "Follow `ChangedName` from the input to `update`. Submitting the form sends `SubmittedName`, which sets the greeting to `Loading` and runs the `SayHello` Command. Its Layer connects it to the local [Greeter](src/Greeter.ts). The Command sends a success or failure message back to `update`."
      : "",
    "src/styles.css" in files ? "Edit [`src/styles.css`](src/styles.css) to change the styles." : "",
    "## Check your changes",
    template.name === "starter"
      ? `Run ${run("check")} for types, lint and tests. To run only the tests, use ${run("test")}.

- Use a [Story](src/App.story.test.ts) to check the model. Send messages and resolve the Command by hand.
- Use a [Scene](src/App.scene.test.ts) to catch broken labels, bindings and rendering. Type and submit through the view, then decide when the reply arrives.
- Use a [Play](src/App.play.test.ts) to test the whole interaction. It mounts the filled case on TestHost and runs the real Command with a Layer that skips the delay.`
      : test && "test" in scripts
      ? `Run ${run("test")} for the test suite. Start with [\`${test}\`](${test}).`
      : "",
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
  if (template.name === "starter") {
    sections.push(
      "Open `/__workbench/App/filled` and click **Say hello**, then **Retry**. Select **loading** to inspect the pending state for as long as you like.",
      "## Try it",
      "Change the greeting in `src/Greeter.ts` to say “Welcome”. Run " + run("test") +
        " and see which test notices. Update its expectation and the success case to match.",
      "## Learn more",
      "See [AGENTS.md](AGENTS.md) for project guidance. After installation, open `node_modules/effect/AGENTS.md` for Effect and `node_modules/effect/ai-docs/src/90_ui` for runnable UI guides. Both match your installed version."
    )
  }
  if ("devtools" in scripts) {
    sections.push(
      "## DevTools",
      `Run ${run("devtools")} in another terminal and open the URL it prints to inspect the app.`
    )
  }
  return sections.filter(Boolean).join("\n\n") + "\n"
}
