import { SchemaIssue } from "effect"
import { Assert } from "effect/testing"

export function assertSchemaIssueError(
  self: unknown,
  expectedIssueMessage: string
): asserts self is Error & { readonly cause: SchemaIssue.Issue } {
  Assert.instanceOf(self, Error)
  Assert.strictEquals(self.message, "Schema validation failed")
  Assert.isTrue(SchemaIssue.isIssue(self.cause))
  Assert.strictEquals(SchemaIssue.defaultFormatter(self.cause), expectedIssueMessage)
}
