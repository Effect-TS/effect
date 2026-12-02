import * as ChildProcess from "node:child_process"
import * as Fs from "node:fs"
import * as Path from "node:path"

/**
 * Appends a section to each package's new changelog entry that thanks the
 * people whose issues were fixed by maintainer-authored pull requests. External
 * pull request authors are already thanked by `@changesets/changelog-github`.
 *
 * Runs after `changeset version`. `changesets/action` uses the changelog
 * entry as the GitHub release body.
 */

const repo = "Effect-TS/effect"
const heading = "### Thanks to these issue reporters"

export interface Actor {
  readonly login: string
}

export interface Issue {
  readonly number: number
  readonly url: string
  readonly author: Actor | null
  readonly authorAssociation: string
  readonly repository: { readonly nameWithOwner: string }
}

export interface PullRequest {
  readonly number: number
  readonly author: Actor | null
  readonly authorAssociation: string
  readonly closingIssuesReferences: { readonly nodes: ReadonlyArray<Issue> }
}

// The association depends on the token: a token without org access reports
// members with private membership as `CONTRIBUTOR`.
const isMaintainer = (association: string) =>
  association === "OWNER" || association === "MEMBER" || association === "COLLABORATOR"

const entryRange = (changelog: string, version: string) => {
  const start = changelog.indexOf(`\n## ${version}\n`)
  if (start === -1) return undefined
  const next = changelog.indexOf("\n## ", start + 1)
  return { start, end: next === -1 ? changelog.length : next + 1 }
}

/** Pull requests credited by release lines in the changelog entry for `version`. */
export const pullRequestNumbers = (changelog: string, version: string): Array<number> => {
  const range = entryRange(changelog, version)
  if (range === undefined) return []
  const entry = changelog.slice(range.start, range.end)
  // Only the generated `- [#123](...)` prefix, not links in descriptions
  const pattern = new RegExp(`^- \\[#(\\d+)\\]\\(https://github\\.com/${repo}/pull/\\d+\\)`, "gm")
  return [...new Set(Array.from(entry.matchAll(pattern), (match) => Number(match[1])))]
}

/**
 * Adds the reporter section to the changelog entry for `version`, using the
 * pull requests that entry references.
 */
export const addReporterSection = (
  changelog: string,
  version: string,
  pullRequests: ReadonlyMap<number, PullRequest>
): string => {
  const range = entryRange(changelog, version)
  if (range === undefined) return changelog
  const entry = changelog.slice(range.start, range.end)
  if (entry.includes(`\n${heading}\n`)) return changelog

  const reporters = new Map<string, Map<number, string>>()
  for (const number of pullRequestNumbers(changelog, version)) {
    const pr = pullRequests.get(number)
    if (pr === undefined || !isMaintainer(pr.authorAssociation)) continue
    for (const issue of pr.closingIssuesReferences.nodes) {
      const login = issue.author?.login
      if (
        login === undefined ||
        login === pr.author?.login ||
        issue.repository.nameWithOwner !== repo ||
        isMaintainer(issue.authorAssociation)
      ) continue
      let issues = reporters.get(login)
      if (issues === undefined) reporters.set(login, issues = new Map())
      issues.set(issue.number, issue.url)
    }
  }
  if (reporters.size === 0) return changelog

  const lines = Array.from(reporters, ([login, issues]) => {
    const links = Array.from(issues).sort(([a], [b]) => a - b).map(([number, url]) => `[#${number}](${url})`)
    return `- @${login} for ${links.join(", ")}`
  })
  const section = `${heading}\n\n${lines.join("\n")}\n`
  const rest = changelog.slice(range.end)
  return `${changelog.slice(0, range.start)}${entry.trimEnd()}\n\n${section}${rest === "" ? "" : `\n${rest}`}`
}

const fetchPullRequests = async (numbers: ReadonlyArray<number>): Promise<Map<number, PullRequest>> => {
  const token = process.env.GITHUB_TOKEN
  if (!token) throw new Error("GITHUB_TOKEN is required to find issue reporters")
  const [owner, name] = repo.split("/")
  const fields = "number author { login } authorAssociation " +
    "closingIssuesReferences(first: 100) { nodes { number url author { login } authorAssociation repository { nameWithOwner } } }"
  const query = `query { repository(owner: "${owner}", name: "${name}") { ${
    numbers.map((number) => `pr${number}: pullRequest(number: ${number}) { ${fields} }`).join(" ")
  } } }`
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query })
  })
  const result = await response.json() as {
    readonly data?: { readonly repository: Record<string, PullRequest | null> }
    readonly errors?: ReadonlyArray<unknown>
  }
  if (!response.ok || result.errors !== undefined || result.data === undefined) {
    throw new Error(`Failed to fetch pull requests: ${response.status} ${JSON.stringify(result.errors ?? result)}`)
  }
  const pullRequests = new Map<number, PullRequest>()
  for (const pr of Object.values(result.data.repository)) {
    if (pr !== null) pullRequests.set(pr.number, pr)
  }
  return pullRequests
}

if (import.meta.main) {
  // Changelogs written by `changeset version` in this run
  const changelogs = ChildProcess.execFileSync(
    "git",
    ["ls-files", "--modified", "--others", "--exclude-standard", "--", "*CHANGELOG.md"],
    { encoding: "utf8" }
  ).split("\n").filter((file) => file !== "").map((file) => {
    const { version } = JSON.parse(Fs.readFileSync(Path.join(Path.dirname(file), "package.json"), "utf8"))
    return { file, version: version as string, content: Fs.readFileSync(file, "utf8") }
  })
  const numbers = [...new Set(changelogs.flatMap(({ content, version }) => pullRequestNumbers(content, version)))]
  if (numbers.length > 0) {
    const pullRequests = await fetchPullRequests(numbers)
    for (const { content, file, version } of changelogs) {
      const updated = addReporterSection(content, version, pullRequests)
      if (updated !== content) Fs.writeFileSync(file, updated)
    }
  }
}
