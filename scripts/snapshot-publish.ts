import * as ChildProcess from "node:child_process"
import * as Fs from "node:fs"
import * as Path from "node:path"

/**
 * Publishes the given package directories to pkg.pr.new.
 *
 * pkg.pr.new can store every package and still answer with an error, and it
 * rejects publishing the same commit again. When the upload is answered with
 * such an error, the step therefore succeeds if every package is available for
 * this commit. Any other failure is reported as is.
 */

const apiUrl = process.env.API_URL ?? "https://pkg.pr.new"
const repository = process.env.GITHUB_REPOSITORY!

/**
 * Matches the `/publish` responses that can follow a completed upload:
 *
 * - 5xx: it failed after storing the packages
 * - 404: the publisher retried a 5xx, but the first request used up the workflow key
 * - 409: an earlier attempt of this job already stored the packages
 */
const recoverableFailure = /^Publishing failed \((?:5\d\d|404|409)\)/m

const publish = (directories: ReadonlyArray<string>) =>
  new Promise<{ readonly exitCode: number; readonly stderr: string }>((resolve, reject) => {
    const child = ChildProcess.spawn(
      "pnpm",
      ["exec", "pkg-pr-new", "publish", "--pnpm", "--comment=off", ...directories],
      { stdio: ["inherit", "inherit", "pipe"] }
    )
    let stderr = ""
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk
      process.stderr.write(chunk)
    })
    child.on("error", reject)
    child.on("close", (code) => resolve({ exitCode: code ?? 1, stderr }))
  })

const publicPackageNames = (directories: ReadonlyArray<string>): Array<string> =>
  directories.flatMap((directory) => {
    const path = Path.join(directory, "package.json")
    if (!Fs.existsSync(path)) return []
    const { name, private: isPrivate } = JSON.parse(Fs.readFileSync(path, "utf8"))
    return isPrivate ? [] : [name]
  })

/** The commit and refs that pkg.pr.new publishes this workflow run under. */
const publishTarget = (): { readonly sha: string; readonly refs: ReadonlyArray<string> } => {
  const { GITHUB_EVENT_PATH, GITHUB_REF_NAME, GITHUB_SHA } = process.env
  const { pull_request: pullRequest } = JSON.parse(Fs.readFileSync(GITHUB_EVENT_PATH!, "utf8"))
  if (!pullRequest) return { sha: GITHUB_SHA!, refs: [GITHUB_REF_NAME!] }
  const { head, number } = pullRequest
  return {
    // `GITHUB_SHA` is the merge commit on pull requests, but previews use the head commit
    sha: head.sha,
    // Branches of forks are not published as refs
    refs: head.repo?.full_name === repository ? [String(number), head.ref] : [String(number)]
  }
}

const headPreview = async (name: string, version: string): Promise<Response> => {
  const url = new URL(`/${repository}/${name}@${encodeURIComponent(version)}`, apiUrl)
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

/** Checks that `version` of a package resolves to its preview for `sha`, and returns the problem if not. */
const findProblem = async (name: string, version: string, sha: string): Promise<string | undefined> => {
  const { headers, ok, status } = await headPreview(name, version)
  if (!ok) return `HTTP ${status}`
  const commitKey = headers.get("x-commit-key")
  const nameKey = headers.get("x-pkg-name-key")
  return commitKey === `${repository}:${sha}`.replace("/", ":") && nameKey === name.replace("/", ":")
    ? undefined
    : `resolved to package ${nameKey} at ${commitKey}`
}

const directories = process.argv.slice(2)
const { exitCode, stderr } = await publish(directories)
// Stays set unless every package is verified below
process.exitCode = exitCode

if (exitCode !== 0 && recoverableFailure.test(stderr)) {
  const names = publicPackageNames(directories)
  const { refs, sha } = publishTarget()
  const problems = await Promise.all(names.map((name) => findProblem(name, sha, sha)))
  const unavailable = names.flatMap((name, i) => problems[i] ? [`${name} (${problems[i]})`] : [])

  if (names.length === 0 || unavailable.length > 0) {
    console.log(
      `::error::Snapshot of ${sha} is incomplete. Unavailable packages: ${unavailable.join(", ") || "none found"}`
    )
  } else {
    process.exitCode = 0
    console.log(`::warning::The publisher failed, but all ${names.length} packages are available for ${sha}`)

    // Refs are updated after the packages are stored, and publishing again cannot repair them
    for (const ref of refs) {
      const problem = await findProblem(names[0], ref, sha).catch(String)
      if (problem) {
        console.log(
          `::warning::Could not confirm that snapshots for "${ref}" point to ${sha} (${problem}). Install by commit instead.`
        )
      }
    }
  }
}
