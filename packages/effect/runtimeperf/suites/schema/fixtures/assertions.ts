import * as Cause from "effect/Cause"
import * as SchemaIssue from "effect/SchemaIssue"
import assert from "node:assert/strict"

export const assertParserFailure = (result, path) => {
  assert.equal(result._tag, "Failure")
  const issue = Cause.squash(result.cause)
  assert(SchemaIssue.isIssue(issue))
  if (path) {
    assert.deepEqual(SchemaIssue.makeFormatterStandardSchemaV1()(issue).issues[0].path, path)
  }
}
