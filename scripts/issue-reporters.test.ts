import { assert, describe, it } from "@effect/vitest"
import { addReporterSection, fetchPullRequests, type Issue, type PullRequest } from "./issue-reporters.ts"

const issue = (number: number, login: string, authorAssociation = "CONTRIBUTOR", repo = "Effect-TS/effect"): Issue => ({
  number,
  url: `https://github.com/${repo}/issues/${number}`,
  author: { login },
  authorAssociation,
  repository: { nameWithOwner: repo }
})

const pullRequests = (
  ...prs: ReadonlyArray<readonly [number, string, string, ReadonlyArray<Issue>]>
): Map<number, PullRequest> =>
  new Map(prs.map(([number, login, authorAssociation, issues]) => [number, {
    number,
    author: { login },
    authorAssociation,
    closingIssuesReferences: { nodes: issues }
  }]))

const line = (number: number, login: string) =>
  `- [#${number}](https://github.com/Effect-TS/effect/pull/${number}) [\`abc1234\`](https://github.com/Effect-TS/effect/commit/abc1234) Thanks @${login}! - Change.\n`

describe("addReporterSection", () => {
  it("thanks reporters of issues closed by maintainer pull requests in effect@4.1.7", () => {
    const changelog = `# effect

## 4.1.7

### Patch Changes

${line(10972, "effect-bot")}
${line(10939, "RhysSullivan")}
${line(10982, "effect-bot")}
${line(10962, "effect-bot")}
${line(10967, "gcanti")}
${line(10961, "effect-bot")}
## 4.1.6

### Patch Changes
`
    // closingIssuesReferences as returned by GitHub for these pull requests
    const result = addReporterSection(
      changelog,
      "4.1.7",
      pullRequests(
        [10972, "effect-bot", "MEMBER", [issue(10964, "RhysSullivan")]],
        [10939, "RhysSullivan", "CONTRIBUTOR", [issue(10938, "RhysSullivan")]],
        [10982, "effect-bot", "MEMBER", [issue(10958, "RhysSullivan")]],
        [10962, "effect-bot", "MEMBER", [issue(10948, "RhysSullivan")]],
        [10967, "gcanti", "MEMBER", [issue(10915, "dmmulroy")]],
        [10961, "effect-bot", "MEMBER", [issue(10950, "RhysSullivan")]]
      )
    )

    assert.strictEqual(
      result,
      changelog.replace(
        "\n## 4.1.6",
        `
### Thanks to these issue reporters

- @RhysSullivan for [#10948](https://github.com/Effect-TS/effect/issues/10948), [#10950](https://github.com/Effect-TS/effect/issues/10950), [#10958](https://github.com/Effect-TS/effect/issues/10958), [#10964](https://github.com/Effect-TS/effect/issues/10964)
- @dmmulroy for [#10915](https://github.com/Effect-TS/effect/issues/10915)

## 4.1.6`
      )
    )
    assert.strictEqual(addReporterSection(result, "4.1.7", new Map()), result)
  })

  it("skips maintainer reporters, the pull request author, other repositories, and pull requests a description links to", () => {
    const changelog = `# effect\n\n## 4.2.0\n\n### Patch Changes\n\n${
      line(1, "effect-bot").replace("Change.", "Follows up on [#5](https://github.com/Effect-TS/effect/pull/5).")
    }`
    const result = addReporterSection(
      changelog,
      "4.2.0",
      pullRequests([1, "effect-bot", "MEMBER", [
        issue(2, "tim-smart", "MEMBER"),
        issue(3, "effect-bot"),
        issue(4, "someone", "CONTRIBUTOR", "Effect-TS/language-service")
      ]], [5, "effect-bot", "MEMBER", [issue(6, "someone")]])
    )
    assert.strictEqual(result, changelog)
  })
})

describe("fetchPullRequests", () => {
  it("fetches later pages of closing issues", async () => {
    const page = (nodes: ReadonlyArray<Issue>, endCursor: string | null) => ({
      nodes,
      pageInfo: { hasNextPage: endCursor !== null, endCursor }
    })
    const queries: Array<unknown> = []
    const result = await fetchPullRequests([1, 2], async (_query, variables) => {
      queries.push(variables)
      return variables === undefined
        ? {
          repository: {
            pr1: {
              number: 1,
              author: { login: "effect-bot" },
              authorAssociation: "MEMBER",
              closingIssuesReferences: page([issue(10, "first")], "cursor")
            },
            pr2: {
              number: 2,
              author: { login: "effect-bot" },
              authorAssociation: "MEMBER",
              closingIssuesReferences: page([issue(20, "other")], null)
            }
          }
        }
        : { repository: { pullRequest: { closingIssuesReferences: page([issue(11, "second")], null) } } }
    })
    assert.deepStrictEqual(result.get(1)?.closingIssuesReferences.nodes, [issue(10, "first"), issue(11, "second")])
    assert.deepStrictEqual(result.get(2)?.closingIssuesReferences.nodes, [issue(20, "other")])
    assert.deepStrictEqual(queries, [undefined, { number: 1, after: "cursor" }])
  })
})
