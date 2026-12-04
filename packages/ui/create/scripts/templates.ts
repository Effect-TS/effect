// Turns the examples in examples/ui into templates: standalone projects that
// install from npm instead of linking workspace packages.
import { execFileSync } from "node:child_process"
import * as Fs from "node:fs"
import * as Path from "node:path"
import type { File, Target, Template } from "../src/Template.ts"

export interface Options {
  /** The repository root. */
  readonly root: string
  /** The version workspace dependencies are replaced with. */
  readonly version: string
  /** The development tools every project gets, with their version ranges. */
  readonly tools: Readonly<Record<string, string>>
}

// The launch site reads files from other examples and is deployed from here.
const excluded = new Set(["launch"])

// native-macos runs the screens in ../native/src. Its project gets a copy in
// src/, and its references to them point there.
const borrowed: Record<string, { readonly example: string; readonly directory: string }> = {
  "native-macos": { example: "native", directory: "src" }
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

// tsconfig.json and oxlintrc.json allow comments and trailing commas.
export const parseJsonc = (text: string) =>
  JSON.parse(
    text
      .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match) => match.startsWith("\"") ? match : "")
      .replace(/,(\s*[}\]])/g, "$1")
  )

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n"

const sortKeys = (record: Record<string, string>) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))

/** Every example in examples/ui as a template. */
export const readTemplates = (options: Options): Array<Template> => {
  const directory = Path.join(options.root, "examples/ui")
  const templates: Array<Template> = []
  const errors: Array<string> = []
  for (const entry of Fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || excluded.has(entry.name)) continue
    try {
      templates.push(readTemplate(options, entry.name))
    } catch (error) {
      errors.push(String((error as Error).message))
    }
  }
  if (errors.length > 0) throw new Error(errors.join("\n"))
  return templates
}

// The files git tracks in `directory`, or would.
const readFiles = (directory: string) => {
  const files: Record<string, File> = {}
  const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "."], {
    cwd: directory,
    encoding: "utf8"
  })
  for (const file of tracked.split("\0").filter((file) => file !== "")) {
    const bytes = Fs.readFileSync(Path.join(directory, file))
    files[file] = bytes.includes(0) ? { base64: bytes.toString("base64") } : bytes.toString("utf8")
  }
  return files
}

/** One example in examples/ui as a template. */
export const readTemplate = (options: Options, name: string): Template => {
  const directory = Path.join(options.root, "examples/ui", name)
  const files = readFiles(directory)

  const borrow = borrowed[name]
  const relocate = (text: string) =>
    borrow === undefined
      ? text
      : text.replaceAll(`../${borrow.example}/${borrow.directory}/`, `./${borrow.directory}/`)
  for (const [file, content] of Object.entries(files)) {
    if (typeof content === "string") files[file] = relocate(content)
  }
  for (const [file, lines] of Object.entries(repositoryOnly[name] ?? {})) {
    const content = files[file]
    if (typeof content !== "string" || !content.includes(lines)) {
      throw new Error(`examples/ui/${name}/${file} no longer has the lines create-effect-ui removes:\n${lines}`)
    }
    files[file] = content.replace(lines, "")
  }
  if (borrow !== undefined) {
    const from = Path.join(options.root, "examples/ui", borrow.example, borrow.directory)
    for (const [file, content] of Object.entries(readFiles(from))) {
      const target = `${borrow.directory}/${file}`
      if (target in files) throw new Error(`examples/ui/${name}/${target} would be replaced by its copy from ${from}`)
      files[target] = content
    }
  }

  const manifest = JSON.parse(files["package.json"] as string)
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
  files["tsconfig.json"] = json(flattenTsconfig(options.root, Path.join(directory, "tsconfig.json"), relocate))

  for (const [file, content] of Object.entries(sharedFiles(options.root, target))) {
    if (file in files) throw new Error(`examples/ui/${name}/${file} would be replaced by the shared ${file}`)
    files[file] = content
  }
  files["README.md"] ??= readme(name, manifest.description, scripts)

  return {
    name,
    description: manifest.description,
    target,
    start: "dev" in scripts ? "dev" : "start",
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))
  }
}

// Inside the repository an example can use packages it does not declare,
// because pnpm hoists them to the root. A standalone project cannot.
// Optional peers that an entry point loads.
const optionalPeers: Record<string, ReadonlyArray<string>> = {
  // A release build pre-bundles with Vite.
  "@effect/ui-native/node": ["vite"]
}

const checkDependencies = (
  options: Options,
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

  const workspace = workspacePackages(options.root)
  for (const [dependency, range] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
    if (!range.startsWith("workspace:")) continue
    const peer = workspace.get(dependency)
    if (peer === undefined) throw new Error(`examples/ui/${name} depends on ${dependency}, which is not published`)
    // Others are optional, or imported where the example needs them.
    for (const [peerDependency, peerRange] of Object.entries(peer.peerDependencies ?? {})) {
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

interface Manifest {
  readonly private?: boolean
  readonly peerDependencies?: Record<string, string>
}

const workspacePackages = (root: string) => {
  const packages = new Map<string, Manifest>()
  for (const file of Fs.globSync("packages/{*,*/*}/package.json", { cwd: root })) {
    const manifest: Manifest & { readonly name: string } = JSON.parse(read(Path.join(root, file)))
    if (!manifest.private) packages.set(manifest.name, manifest)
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

// Merges an example's tsconfig.json with the configs it extends.
const flattenTsconfig = (root: string, file: string, relocate: (pattern: string) => string) => {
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
          relocate(Path.relative(example, Path.resolve(directory, pattern.replace("${configDir}", example))))
            .replace(/^\.\//, "")
        )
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
  const base = parseJsonc(read(Path.join(root, "dprint.json")))
  const examples = parseJsonc(read(Path.join(root, "examples/dprint.json")))
  const dprint = {
    $schema: base.$schema,
    incremental: base.incremental,
    includes: base.includes,
    indentWidth: base.indentWidth,
    lineWidth: examples.lineWidth,
    newLineKind: base.newLineKind,
    exec: {
      ...examples.exec,
      cwd: "${configDir}",
      // As in examples/dprint.json, tests keep their chains as written.
      associations: ["**/*.{ts,tsx}", "!**/*.test.{ts,tsx}"]
    },
    typescript: base.typescript,
    excludes: ["**/node_modules", "**/dist", "**/build", "**/coverage", "**/*.tsbuildinfo", ...nativeOutputs[target]],
    plugins: [...examples.plugins, ...base.plugins]
  }

  // The repository's rules, without its private `effect/` plugin, and the
  // Effect rules of @effect/tsgo.
  const shared = parseJsonc(read(Path.join(root, "packages/tools/oxc/oxlintrc.json")))
  const oxlint = {
    $schema: "./node_modules/oxlint/configuration_schema.json",
    extends: ["./node_modules/@effect/tsgo/oxlint-presets/recommended.json"],
    plugins: shared.plugins,
    categories: shared.categories,
    // Listed so that linting never walks node_modules, with or without a .gitignore.
    ignorePatterns: ["**/node_modules", "**/dist", "**/build", "**/coverage", ...nativeOutputs[target]],
    rules: {
      ...Object.fromEntries(Object.entries(shared.rules).filter(([rule]) => !rule.startsWith("effect/"))),
      // An app logs, as the examples do.
      "eslint/no-console": "off",
      // TypeScript already checks that a switch over a union returns in every
      // case, which this rule reports as a missing return.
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
    ".gitignore":
      ["node_modules/", "dist/", "build/", "coverage/", "*.tsbuildinfo", ".DS_Store", ...nativeOutputs[target]]
        .join("\n") + "\n",
    ".oxlintrc.json": json(oxlint),
    "AGENTS.md": agents,
    "dprint.json": json(dprint),
    "scripts/stack-chains.mjs": read(Path.join(root, "scripts/stack-chains.mjs"))
  }
}

// What Expo, CocoaPods and react-native-macos generate.
const nativeOutputs: Record<Target, ReadonlyArray<string>> = {
  web: [],
  terminal: [],
  native: [".expo/", "android/", "ios/", "macos/Pods/", "macos/Podfile.lock"]
}

const agents = `# AGENTS.md

This app is built with Effect UI (\`effect/ui\`). The installed \`effect\` package ships its documentation, which matches the installed version:

- \`node_modules/effect/AGENTS.md\` covers Effect itself.
- \`node_modules/effect/ai-docs/src/90_ui\` has the Effect UI guides, with runnable examples.

Read them before writing Effect UI code, rather than relying on other sources.

After a change, run the \`typecheck\`, \`lint\` and \`test\` scripts. The \`format\` script fixes formatting.
`

const readme = (name: string, description: string, scripts: Record<string, string>) =>
  `# ${name}

${description}

This project started from the [\`${name}\` example](https://github.com/Effect-TS/effect/tree/main/examples/ui/${name}) of Effect UI.

## Scripts

${Object.entries(scripts).map(([script, command]) => `- \`${script}\`: \`${command}\``).join("\n")}
`
