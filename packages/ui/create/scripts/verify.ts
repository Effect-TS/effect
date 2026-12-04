// Scaffolds examples with dist/bin.js and checks that each project installs,
// type checks, tests, lints and builds on its own. The workspace packages are
// packed from this checkout and installed in place of the published ones, so
// an example can use an API that is not released yet.
//
//   node scripts/verify.ts [--package-manager pnpm|npm|yarn|bun] [example...]
//
// Run `pnpm build` at the repository root first.
import { execFileSync, spawnSync } from "node:child_process"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { parseArgs } from "node:util"
import type { PackageManager } from "../src/Template.ts"

const directory = Path.resolve(import.meta.dirname, "..")
const root = Path.resolve(directory, "../../..")
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { "package-manager": { type: "string", default: "pnpm" } }
})
const packageManager = values["package-manager"] as PackageManager
const examples = positionals.length > 0
  ? positionals
  : Fs.readdirSync(Path.join(root, "examples/ui"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "launch")
    .map((entry) => entry.name)

const temporary = Fs.mkdtempSync(Path.join(Os.tmpdir(), "create-effect-ui-"))
const readJson = (file: string) => JSON.parse(Fs.readFileSync(file, "utf8"))
const writeJson = (file: string, value: unknown) => Fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n")

// Packs the published workspace packages the projects depend on, and theirs.
const workspace = new Map<string, string>()
for (const file of Fs.globSync("packages/{*,*/*}/package.json", { cwd: root })) {
  const manifest = readJson(Path.join(root, file))
  if (!manifest.private) workspace.set(manifest.name, Path.join(root, Path.dirname(file)))
}
const tarballs = new Map<string, string>()
const pack = (name: string) => {
  if (tarballs.has(name)) return
  const packageDirectory = workspace.get(name)!
  const output = execFileSync("pnpm", ["pack", "--pack-destination", Path.join(temporary, "packs")], {
    cwd: packageDirectory,
    encoding: "utf8"
  })
  tarballs.set(name, output.trim().split("\n").at(-1)!)
  const manifest = readJson(Path.join(packageDirectory, "package.json"))
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    if (workspace.has(dependency)) pack(dependency)
  }
}

const failures: Array<string> = []
const step = (project: string, command: string, args: ReadonlyArray<string>) => {
  console.log(`\n## ${Path.basename(project)}: ${command} ${args.join(" ")}`)
  // A shell finds `pnpm.cmd` and the like on Windows.
  const result = spawnSync([command, ...args].join(" "), {
    cwd: project,
    stdio: "inherit",
    shell: true,
    // Yarn would refuse to write the lockfile in CI.
    env: { ...process.env, YARN_ENABLE_IMMUTABLE_INSTALLS: "false" }
  })
  if (result.status !== 0) failures.push(`${Path.basename(project)}: ${command} ${args.join(" ")}`)
  return result.status === 0
}

for (const example of examples) {
  // Alone in its directory, so that nothing it reaches outside itself exists.
  const project = Path.join(Fs.mkdtempSync(Path.join(temporary, "project-")), example)
  execFileSync(process.execPath, [
    Path.join(directory, "dist/bin.js"),
    project,
    "--example",
    example,
    "--package-manager",
    packageManager,
    "--no-install",
    "--yes"
  ], { stdio: "inherit" })

  const file = Path.join(project, "package.json")
  const manifest = readJson(file)
  for (const section of ["dependencies", "devDependencies"]) {
    for (const name of Object.keys(manifest[section] ?? {})) {
      if (workspace.has(name)) pack(name)
    }
  }
  const local = Object.fromEntries([...tarballs].map(([name, tarball]) => [name, `file:${tarball}`]))
  for (const section of ["dependencies", "devDependencies"]) {
    for (const name of Object.keys(manifest[section] ?? {})) {
      if (name in local) manifest[section][name] = local[name]
    }
  }
  // Overrides reach the packages that depend on each other, too.
  if (packageManager === "pnpm") {
    Fs.appendFileSync(
      Path.join(project, "pnpm-workspace.yaml"),
      "overrides:\n" + Object.entries(local).map(([name, spec]) => `  "${name}": "${spec}"\n`).join("")
    )
  } else {
    manifest[packageManager === "yarn" ? "resolutions" : "overrides"] = local
  }
  writeJson(file, manifest)

  if (!step(project, packageManager, ["install"])) continue
  // Every web app builds. The macOS app bundles its JavaScript, as a Release build does.
  const required = ["typecheck", "lint", ...(Fs.existsSync(Path.join(project, "index.html")) ? ["build"] : [])]
  for (const script of required) {
    if (!(script in manifest.scripts)) failures.push(`${example}: no ${script} script`)
  }
  for (const script of ["typecheck", "test", "lint", "build", "bundle"]) {
    if (script in manifest.scripts) step(project, packageManager, ["run", script])
  }
  // A new project starts with no warnings either.
  step(project, Path.join("node_modules", ".bin", "effect-tsgo"), ["oxlint", "--deny-warnings"])
}

if (failures.length > 0) {
  console.error(`\nFailed:\n${failures.join("\n")}\nThe projects are in ${temporary}`)
  process.exit(1)
}
Fs.rmSync(temporary, { recursive: true, force: true })
console.log(`\nVerified ${examples.join(", ")} with ${packageManager}`)
