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

// pnpm fails an install that has unapproved build scripts. dprint's only copies
// its binary, which the `dprint` command finds without it.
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
  if (options.packageManager === "pnpm") files["pnpm-workspace.yaml"] = pnpmWorkspace
  if (options.packageManager === "yarn") files[".yarnrc.yml"] = yarnrc
  return files
}
