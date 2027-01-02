// Turns the examples in examples/ui into templates: standalone projects that
// install from npm instead of linking workspace packages.
import * as Jsonc from "effect/encoding/Jsonc"
import * as Result from "effect/Result"
import { execFileSync } from "node:child_process"
import * as Fs from "node:fs"
import * as Path from "node:path"
import type { File, Target, Template } from "../src/Template.ts"

export interface Options {
  readonly root: string
  /** The version workspace dependencies are replaced with. */
  readonly version: string
  /** The development tools every project gets, with their version ranges. */
  readonly tools: Readonly<Record<string, string>>
}

// Examples that run another example's sources. Their projects get a copy of
// these files at the same paths, and refer to them there.
const borrowed: Record<string, { readonly example: string; readonly files: ReadonlyArray<string> }> = {
  "native-macos": { example: "native", files: ["src"] },
  "snake-tui": { example: "snake", files: ["src/SnakeGameLogic.ts", "src/constants.ts", "src/domain"] }
}

// Lines only the repository needs, removed from the project. The build fails
// when one no longer matches.
const repositoryOnly: Record<string, Record<string, string>> = {
  "native-macos": {
    "metro.config.mjs": `    // The screens are in ../native, and pnpm links the workspace packages from
    // the repository.
    watchFolders: [Path.resolve(import.meta.dirname, "../../..")],
`
  }
}

const read = (file: string) => Fs.readFileSync(file, "utf8")

/** The examples in examples/ui that become templates. */
export const exampleNames = (root: string): Array<string> =>
  Fs.readdirSync(Path.join(root, "examples/ui"), { withFileTypes: true })
    // The launch site reads files from other examples and is deployed from here.
    .filter((entry) => entry.isDirectory() && entry.name !== "launch")
    .map((entry) => entry.name)

// tsconfig.json and oxlintrc.json allow comments.
const parseJsonc = (text: string): any => Result.getOrThrow(Jsonc.parse(text))

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n"

const sortKeys = <A>(record: Record<string, A>) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))

export const readTemplates = (options: Options): Array<Template> => {
  const context: Context = {
    ...options,
    workspace: workspacePackages(options.root),
    shared: {
      web: sharedFiles(options.root, "web"),
      terminal: sharedFiles(options.root, "terminal"),
      native: sharedFiles(options.root, "native")
    }
  }
  const templates: Array<Template> = []
  const errors: Array<string> = []
  for (const name of exampleNames(options.root)) {
    try {
      templates.push(readTemplate(context, name))
    } catch (error) {
      errors.push(String((error as Error).message))
    }
  }
  if (errors.length > 0) throw new Error(errors.join("\n"))
  return templates
}

// The files git tracks at `paths` in `directory`, or would.
const readFiles = (directory: string, paths: ReadonlyArray<string> = ["."]) => {
  const files: Record<string, File> = {}
  const tracked = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...paths],
    {
      cwd: directory,
      encoding: "utf8"
    }
  )
  for (const file of tracked.split("\0").filter((file) => file !== "")) {
    const bytes = Fs.readFileSync(Path.join(directory, file))
    files[file] = bytes.includes(0) ? { base64: bytes.toString("base64") } : bytes.toString("utf8")
  }
  return files
}

interface Context extends Options {
  readonly workspace: ReadonlyMap<string, WorkspacePackage>
  readonly shared: Record<Target, Record<string, string>>
}

// The component to edit first when an example uses a different file than App.ts.
const components: Record<string, string> = {
  "canvas-art": "CanvasArt",
  counter: "Counter",
  counters: "Counters",
  "file-preview": "FilePreview",
  "interrupting-commands": "Uploads",
  snake: "SnakeGame",
  "snake-tui": "SnakeGame",
  "virtual-list": "ChatDemo",
  weather: "Weather",
  "web-components": "QrDesigner"
}

const readTemplate = (options: Context, name: string): Template => {
  const directory = Path.join(options.root, "examples/ui", name)
  const files = readFiles(directory)
  for (const [file, lines] of Object.entries(repositoryOnly[name] ?? {})) {
    const content = files[file]
    if (typeof content !== "string" || !content.includes(lines)) {
      throw new Error(`examples/ui/${name}/${file} no longer has the lines create-effect-ui removes:\n${lines}`)
    }
    files[file] = content.replace(lines, "")
  }

  const manifest = JSON.parse(files["package.json"] as string)
  const borrow = borrowed[name]
  if (borrow !== undefined) copyBorrowed(options.root, name, borrow, files, manifest)
  if (typeof manifest.description !== "string") {
    throw new Error(`examples/ui/${name}/package.json needs a description for the example picker`)
  }
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies }
  const target: Target = "@effect/ui-opentui" in dependencies
    ? "terminal"
    : "@effect/ui-native" in dependencies
    ? "native"
    : "web"

  // Browser checks such as `check-history` run against the repository's
  // Playwright, so they stay here with the files they run.
  const scripts: Record<string, string> = {}
  for (const [script, command] of Object.entries<string>(manifest.scripts ?? {})) {
    if (script.startsWith("check-")) delete files[command.replace(/^node /, "")]
    else scripts[script] = command
  }
  if (target === "web") {
    scripts.build ??= "vite build"
    scripts.preview ??= "vite preview"
  }
  const tests = Object.keys(files).some((file) => /\.test\.tsx?$/.test(file))
  Object.assign(scripts, {
    typecheck: "effect-tsgo tsc",
    ...(tests ? { test: "vitest run" } : {}),
    lint: "effect-tsgo oxlint && dprint check",
    format: "dprint fmt"
  })

  if (name === "starter") scripts.check = [scripts.typecheck, scripts.lint, scripts.test].join(" && ")

  if (target === "terminal" && "@effect/ui-devtools" in dependencies) scripts.devtools = "effect-ui-devtools"
  checkDependencies(options, name, files, manifest)
  const fromWorkspace = (record: Record<string, string> | undefined) =>
    record &&
    sortKeys(Object.fromEntries(
      Object.entries(record).map((
        [dependency, range]
      ) => [dependency, range.startsWith("workspace:") ? `^${options.version}` : range])
    ))
  // Other examples in the repository import from some, which an app does not need.
  delete manifest.exports
  files["package.json"] = json({
    ...manifest,
    // OpenTUI runs on Node's FFI.
    ...(target === "terminal" ? { engines: { node: ">=26.4" } } : {}),
    scripts,
    dependencies: fromWorkspace(manifest.dependencies),
    devDependencies: sortKeys({ ...fromWorkspace(manifest.devDependencies), ...options.tools })
  })
  files["tsconfig.json"] = json(flattenTsconfig(options.root, Path.join(directory, "tsconfig.json"), borrow?.example))

  for (const [file, content] of Object.entries(options.shared[target])) {
    if (file in files) throw new Error(`examples/ui/${name}/${file} would be replaced by the shared ${file}`)
    files[file] = content
  }
  // The repository READMEs assume pnpm and include workspace-only commands.
  delete files["README.md"]
  files["AGENTS.md"] = agents("test" in scripts)
  const component = `src/${components[name] ?? "App"}.ts`
  if (!(component in files)) throw new Error(`Missing README entry point examples/ui/${name}/${component}`)

  return {
    name,
    description: manifest.description,
    target,
    component,
    start: "dev" in scripts ? "dev" : "start",
    files: sortKeys(files)
  }
}

const copyBorrowed = (
  root: string,
  name: string,
  { example, files: paths }: typeof borrowed[string],
  files: Record<string, File>,
  manifest: Record<string, Record<string, string>>
) => {
  // Paths into the other example, such as `../native/src/main.ts`.
  for (const [file, content] of Object.entries(files)) {
    if (typeof content === "string" && !file.includes("/")) files[file] = content.replaceAll(`"../${example}/`, "\"./")
  }

  const source = Path.join(root, "examples/ui", example)
  for (const path of paths) {
    const copied = Object.entries(readFiles(source, [path]))
    if (copied.length === 0) throw new Error(`examples/ui/${example}/${path} no longer exists for ${name} to use`)
    for (const [file, content] of copied) {
      if (file in files) throw new Error(`examples/ui/${name}/${file} would be replaced by ${example}'s`)
      files[file] = content
    }
  }

  // Imports such as `"#domain/*": "snake/domain/*"` go through the other
  // example's exports, which name the files copied above.
  const { exports } = JSON.parse(read(Path.join(source, "package.json")))
  for (const [specifier, target] of Object.entries(manifest.imports ?? {})) {
    if (!target.startsWith(example + "/")) continue
    const file = exports?.["." + target.slice(example.length)]
    if (file === undefined) throw new Error(`examples/ui/${example} does not export ${target}, which ${name} imports`)
    manifest.imports![specifier] = file
  }
  delete manifest.dependencies?.[example]
}

// Optional peers that an entry point loads.
const optionalPeers: Record<string, ReadonlyArray<string>> = {
  // A release build pre-bundles with Vite.
  "@effect/ui-native/node": ["vite"]
}

// pnpm hoists packages an example does not declare, which a standalone project
// cannot import.
const checkDependencies = (
  options: Context,
  name: string,
  files: Record<string, File>,
  manifest: Record<string, Record<string, string>>
) => {
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(options.tools)
  ])
  const needed = new Map<string, string>()
  const need = (dependency: string, reason: string) => {
    if (!declared.has(dependency) && !needed.has(dependency)) needed.set(dependency, reason)
  }
  const packageOf = (specifier: string) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/")

  for (const [file, content] of Object.entries(files)) {
    if (typeof content !== "string" || !/\.[cm]?[jt]sx?$/.test(file)) continue
    if (/\.test\.tsx?$/.test(file)) {
      need("vitest", file + " is a test")
      need("vite", "vitest needs it as a peer")
    }
    for (const [, specifier] of content.matchAll(/(?:\bfrom|\bimport\s*\(?|\brequire\()\s*"([^"\s]+)"/g)) {
      if (specifier!.startsWith(".")) {
        if (Path.posix.join(Path.posix.dirname(file), specifier!).startsWith("..")) {
          throw new Error(`examples/ui/${name}/${file} imports ${specifier}, which is outside the example`)
        }
      } else if (!/^#|:/.test(specifier!)) {
        need(packageOf(specifier!), file + " imports it")
        for (const peer of optionalPeers[specifier!] ?? []) need(peer, `${specifier} loads it`)
      }
    }
  }
  const tsconfig = parseJsonc(files["tsconfig.json"] as string)
  for (const types of tsconfig.compilerOptions?.types ?? []) {
    need(types === "node" ? "@types/node" : packageOf(types), "tsconfig.json loads its types")
  }

  for (const [dependency, range] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
    if (!range.startsWith("workspace:")) continue
    const peer = options.workspace.get(dependency)
    if (peer === undefined) throw new Error(`examples/ui/${name} depends on ${dependency}, which is not published`)
    // Others are optional, or imported where the example needs them.
    for (const [peerDependency, peerRange] of Object.entries(peer.manifest.peerDependencies ?? {})) {
      if (peerRange.startsWith("workspace:")) need(peerDependency, dependency + " needs it as a peer")
    }
  }

  if (needed.size > 0) {
    throw new Error(
      `examples/ui/${name}/package.json must declare:\n` +
        [...needed].map(([dependency, reason]) => `  ${dependency} (${reason})`).join("\n")
    )
  }
}

export interface WorkspacePackage {
  readonly directory: string
  readonly manifest: {
    readonly name: string
    readonly private?: boolean
    readonly dependencies?: Record<string, string>
    readonly peerDependencies?: Record<string, string>
  }
}

/** The published packages in the repository, by name. */
export const workspacePackages = (root: string): Map<string, WorkspacePackage> => {
  const packages = new Map<string, WorkspacePackage>()
  for (const file of Fs.globSync("packages/{*,*/*}/package.json", { cwd: root })) {
    const manifest: WorkspacePackage["manifest"] = JSON.parse(read(Path.join(root, file)))
    if (!manifest.private) packages.set(manifest.name, { directory: Path.join(root, Path.dirname(file)), manifest })
  }
  return packages
}

// The repository's build settings are left out: a project only type checks.
const buildOptions = [
  "outDir",
  "rootDir",
  "incremental",
  "composite",
  "declaration",
  "declarationMap",
  "sourceMap",
  "stripInternal"
]

const flattenTsconfig = (root: string, file: string, borrowedExample: string | undefined) => {
  const chain: Array<{ readonly directory: string; readonly config: Record<string, any> }> = []
  for (let current: string | undefined = file; current !== undefined;) {
    const config = parseJsonc(read(current))
    chain.unshift({ directory: Path.dirname(current), config })
    current = config.extends && Path.resolve(Path.dirname(current), config.extends)
  }
  const example = Path.dirname(file)
  const compilerOptions: Record<string, unknown> = {}
  let include: Array<string> = []
  for (const { config, directory } of chain) {
    Object.assign(compilerOptions, config.compilerOptions)
    if (config.include?.length) {
      include = config.include
        .map((pattern: string) =>
          Path.relative(example, Path.resolve(directory, pattern.replace("${configDir}", example)))
        )
        .map((pattern: string) => pattern.replace(`../${borrowedExample}/`, ""))
        .filter((pattern: string) => !pattern.startsWith(".."))
    }
  }
  for (const option of buildOptions) delete compilerOptions[option]
  // Its overrides only cover the repository's own packages.
  compilerOptions.plugins = (compilerOptions.plugins as Array<Record<string, unknown>>).map(
    ({ overrides: _, ...plugin }) => plugin
  )
  if (!Path.relative(root, example).startsWith("examples")) throw new Error(`${file} is not an example`)
  return { $schema: chain[0]!.config.$schema, include, compilerOptions }
}

const sharedFiles = (root: string, target: Target): Record<string, string> => {
  // What builds, tests and installs write, and no tool reads.
  const outputs = ["node_modules", "dist", "build", "coverage", ...nativeOutputs[target]]
  const base = parseJsonc(read(Path.join(root, "dprint.json")))
  const examples = parseJsonc(read(Path.join(root, "examples/dprint.json")))
  const dprint = {
    $schema: base.$schema,
    incremental: base.incremental,
    includes: base.includes,
    indentWidth: base.indentWidth,
    lineWidth: examples.lineWidth,
    newLineKind: base.newLineKind,
    effect: {
      importGroups: false,
      // As in examples/dprint.json, tests keep their chains as written.
      associations: ["**/*.{ts,tsx}", "!**/*.test.{ts,tsx}"]
    },
    typescript: base.typescript,
    excludes: [...outputs.map((output) => `**/${output}`), "**/*.tsbuildinfo"],
    plugins: ["npm:@effect/dprint@0.1.0", ...base.plugins]
  }

  // The repository's rules, minus its private `effect/` plugin, plus @effect/tsgo's.
  const shared = parseJsonc(read(Path.join(root, "packages/tools/oxc/oxlintrc.json")))
  const oxlint = {
    $schema: "./node_modules/oxlint/configuration_schema.json",
    extends: ["./node_modules/@effect/tsgo/oxlint-presets/recommended.json"],
    plugins: shared.plugins,
    categories: shared.categories,
    // Skips node_modules even without a .gitignore.
    ignorePatterns: outputs.map((output) => `**/${output}`),
    rules: {
      ...Object.fromEntries(Object.entries(shared.rules).filter(([rule]) => !rule.startsWith("effect/"))),
      // An app logs, as the examples do.
      "eslint/no-console": "off",
      // Reports exhaustive switches as missing a return.
      "typescript/consistent-return": "off",
      // Effect UI's modules are unstable, so every import would be reported.
      "effecttsgo/experimental-api-usage": "off",
      "effecttsgo/unstable-api-usage": "off",
      "effecttsgo/global-error-in-effect-failure": "off"
    },
    overrides: [{
      // A test is an entry point, so it provides its layers.
      files: ["**/*.test.ts"],
      rules: { "effecttsgo/strict-effect-provide": "off" }
    }]
  }

  return {
    ".gitignore": [...outputs, "*.tsbuildinfo", ".DS_Store"].join("\n") + "\n",
    ".oxlintrc.json": json(oxlint),
    "dprint.json": json(dprint)
  }
}

// What Expo, CocoaPods and react-native-macos generate.
const nativeOutputs: Record<Target, ReadonlyArray<string>> = {
  web: [],
  terminal: [],
  native: [".expo", "android", "ios", "macos/Pods", "macos/Podfile.lock"]
}

const agents = (tests: boolean) =>
  `# AGENTS.md

This app is built with Effect UI (\`effect/ui\`). The installed \`effect\` package ships its documentation, which matches the installed version:

- \`node_modules/effect/AGENTS.md\` covers Effect itself.
- \`node_modules/effect/ai-docs/src/90_ui\` has the Effect UI guides, with runnable examples.

Read them before writing Effect UI code, rather than relying on other sources.

After a change, run \`typecheck\` and \`lint\`.${
    tests ? " Run `test` to check behavior." : ""
  } Use \`format\` to fix formatting.
`
