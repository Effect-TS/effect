import * as ChildProcess from "node:child_process"
import * as Fs from "node:fs"
import * as Path from "node:path"

/**
 * Publishes the given package directories to pkg.pr.new.
 *
 * pkg.pr.new can store every package and still answer with an error, and it
 * rejects publishing the same commit again. When the publisher fails, the step
 * therefore succeeds only if every package is available for this commit.
 */

const apiUrl = process.env.API_URL ?? "https://pkg.pr.new"

const publicPackageNames = (directories: ReadonlyArray<string>): Array<string> =>
  directories.flatMap((directory) => {
    const path = Path.join(directory, "package.json")
    if (!Fs.existsSync(path)) return []
    const { name, private: isPrivate } = JSON.parse(Fs.readFileSync(path, "utf8"))
    return isPrivate ? [] : [name]
  })

/** The commit and ref that pkg.pr.new publishes this workflow run under. */
const publishTarget = (): { readonly sha: string; readonly ref: string } => {
  const { GITHUB_EVENT_PATH, GITHUB_REF_NAME, GITHUB_SHA } = process.env
  const { pull_request: pullRequest } = JSON.parse(Fs.readFileSync(GITHUB_EVENT_PATH!, "utf8"))
  // `GITHUB_SHA` is the merge commit on pull requests, but previews use the head commit
  return pullRequest
    ? { sha: pullRequest.head.sha, ref: String(pullRequest.number) }
    : { sha: GITHUB_SHA!, ref: GITHUB_REF_NAME! }
}

const headPreview = async (name: string, version: string): Promise<Response> => {
  const url = new URL(`/${process.env.GITHUB_REPOSITORY}/${name}@${encodeURIComponent(version)}`, apiUrl)
  for (let attempt = 1;; attempt++) {
    try {
      const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10_000) })
      if (response.status < 500 || attempt === 3) return response
    } catch (error) {
      if (attempt === 3) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 1000))
  }
}

const directories = process.argv.slice(2)
const { error, status } = ChildProcess.spawnSync(
  "pnpm",
  ["exec", "pkg-pr-new", "publish", "--pnpm", "--comment=off", ...directories],
  { stdio: "inherit" }
)
if (error) throw error

if (status !== 0) {
  // Stays set unless every package is verified below
  process.exitCode = status ?? 1

  const names = publicPackageNames(directories)
  const { ref, sha } = publishTarget()
  const responses = await Promise.all(names.map((name) => headPreview(name, sha)))
  const unavailable = names.flatMap((name, i) => responses[i].ok ? [] : [`${name} (${responses[i].status})`])

  if (names.length === 0 || unavailable.length > 0) {
    console.log(
      `::error::Snapshot of ${sha} is incomplete. Unavailable packages: ${unavailable.join(", ") || "none found"}`
    )
  } else {
    process.exitCode = 0
    console.log(`::warning::The publisher failed, but all ${names.length} packages are available for ${sha}`)

    // Refs are updated after the packages are stored, and publishing again cannot repair them
    const latest = await headPreview(names[0], ref).catch(() => undefined)
    if (!latest?.headers.get("x-commit-key")?.endsWith(`:${sha}`)) {
      console.log(
        `::warning::Could not confirm that snapshots for "${ref}" point to ${sha}. Install by commit instead.`
      )
    }
  }
}
