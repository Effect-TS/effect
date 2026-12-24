import { Schema } from "effect"
import { HttpStatus } from "effect/http"

export class UserNotFound extends Schema.TaggedError<UserNotFound>()(
  "UserNotFound",
  {},
  // You can specify the status code for this error inline. `HttpStatus`
  // turns a status name into its numeric code, so you don't have to remember
  // what each number means.
  { httpApiStatus: HttpStatus.fromLiteral("NotFound") }
) {}

export class SearchQueryTooShort extends Schema.TaggedError<SearchQueryTooShort>()(
  "SearchQueryTooShort",
  {},
  { httpApiStatus: HttpStatus.fromLiteral("UnprocessableEntity") }
) {
  static readonly minimumLength = 2
}

// Create a wrapper error class for all errors in the Users API.
//
// This prevents adding too many error types to services / endpoint definitions.
//
export class UsersError extends Schema.TaggedError<UsersError>()("UsersError", {
  reason: Schema.Union([UserNotFound, SearchQueryTooShort])
}) {}
