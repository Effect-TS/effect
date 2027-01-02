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
import { exampleNames, workspacePackages } from "./templates.ts"

const directory = Path.resolve(import.meta.dirname, "..")
const root = Path.resolve(directory, "../../..")
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { "package-manager": { type: "string", default: "pnpm" } }
})
const packageManager = values["package-manager"] as PackageManager
const examples = positionals.length > 0 ? positionals : exampleNames(root)

const temporary = Fs.mkdtempSync(Path.join(Os.tmpdir(), "create-effect-ui-"))

// Packs the published workspace packages the projects depend on, and theirs.
const workspace = workspacePackages(root)
const tarballs = new Map<string, string>()
const pack = (name: string) => {
  if (tarballs.has(name)) return
  const { directory: packageDirectory, manifest } = workspace.get(name)!
  const output = execFileSync("pnpm", ["pack", "--pack-destination", Path.join(temporary, "packs")], {
    cwd: packageDirectory,
    encoding: "utf8"
  })
  tarballs.set(name, output.trim().split("\n").at(-1)!)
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
  // Alone in its directory, so imports from outside it fail.
  const project = Path.join(Fs.mkdtempSync(Path.join(temporary, "project-")), example)
  execFileSync(process.execPath, [
    Path.join(directory, "dist/bin.js"),
    project,
    ...(example === "starter" ? [] : ["--example", example]),
    "--package-manager",
    packageManager,
    "--no-install",
    "--yes"
  ], { stdio: "inherit" })

  const file = Path.join(project, "package.json")
  const manifest = JSON.parse(Fs.readFileSync(file, "utf8"))
  for (const section of ["dependencies", "devDependencies"]) {
    for (const name of Object.keys(manifest[section] ?? {})) {
      if (!workspace.has(name)) continue
      pack(name)
      manifest[section][name] = `file:${tarballs.get(name)}`
    }
  }
  const local = Object.fromEntries([...tarballs].map(([name, tarball]) => [name, `file:${tarball}`]))
  // Overrides reach the packages that depend on each other, too.
  if (packageManager === "pnpm") {
    Fs.appendFileSync(
      Path.join(project, "pnpm-workspace.yaml"),
      "overrides:\n" + Object.entries(local).map(([name, spec]) => `  "${name}": "${spec}"\n`).join("")
    )
  } else {
    manifest[packageManager === "yarn" ? "resolutions" : "overrides"] = local
  }
  Fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n")

  const dprint = JSON.parse(Fs.readFileSync(Path.join(project, "dprint.json"), "utf8"))
  if (
    "exec" in dprint || Fs.existsSync(Path.join(project, "scripts/stack-chains.mjs")) ||
    !/^npm:@effect\/dprint@\d+\.\d+\.\d+$/.test(dprint.plugins[0])
  ) {
    failures.push(`${example}: expected a pinned @effect/dprint plugin without a local formatter`)
  }
  // Snapshot the starter before installation adds node_modules and a lockfile.
  const starterFiles = example === "starter"
    ? Fs.readdirSync(project, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => Path.join(entry.parentPath, entry.name))
      .map((path) => ({ path, contents: Fs.readFileSync(path) }))
    : []
  if (!step(project, packageManager, ["install"])) continue
  if (example === "starter") {
    step(project, packageManager, ["run", "check"])
    step(project, packageManager, ["run", "format"])
    for (const { contents, path } of starterFiles) {
      if (!contents.equals(Fs.readFileSync(path))) failures.push(`format changed ${path}`)
    }
  } else {
    for (const script of ["typecheck", "test", "lint"]) {
      if (script in manifest.scripts) step(project, packageManager, ["run", script])
    }
  }
  // The template gives every web app a build. The macOS app bundles its
  // JavaScript, as a Release build does.
  for (const script of ["build", "bundle"]) {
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
