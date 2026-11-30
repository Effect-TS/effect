import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import * as SqlError from "effect/sql/SqlError"

type ReasonCase = {
  readonly tag: SqlError.SqlErrorReason["_tag"]
  readonly isRetryable: boolean
  readonly make: (args: {
    readonly cause: unknown
    readonly message?: string | undefined
    readonly operation?: string | undefined
  }) => SqlError.SqlErrorReason
}

const uniqueViolationConstraint = "users_email_key"

const assertUniqueViolation = (reason: SqlError.SqlErrorReason, constraint: string) => {
  assert.strictEqual(reason._tag, "UniqueViolation")
  if (reason._tag === "UniqueViolation") {
    assert.strictEqual(reason.constraint, constraint)
  }
}

const reasonCases = [
  { tag: "ConnectionError", isRetryable: true, make: (args) => new SqlError.ConnectionError(args) },
  { tag: "AuthenticationError", isRetryable: false, make: (args) => new SqlError.AuthenticationError(args) },
  { tag: "AuthorizationError", isRetryable: false, make: (args) => new SqlError.AuthorizationError(args) },
  { tag: "SqlSyntaxError", isRetryable: false, make: (args) => new SqlError.SqlSyntaxError(args) },
  {
    tag: "UniqueViolation",
    isRetryable: false,
    make: (args) => new SqlError.UniqueViolation({ ...args, constraint: uniqueViolationConstraint })
  },
  { tag: "ConstraintError", isRetryable: false, make: (args) => new SqlError.ConstraintError(args) },
  { tag: "DeadlockError", isRetryable: true, make: (args) => new SqlError.DeadlockError(args) },
  { tag: "SerializationError", isRetryable: true, make: (args) => new SqlError.SerializationError(args) },
  { tag: "LockTimeoutError", isRetryable: true, make: (args) => new SqlError.LockTimeoutError(args) },
  { tag: "StatementTimeoutError", isRetryable: true, make: (args) => new SqlError.StatementTimeoutError(args) },
  { tag: "UnknownError", isRetryable: false, make: (args) => new SqlError.UnknownError(args) }
] as const satisfies ReadonlyArray<ReasonCase>

describe("SqlError", () => {
  it("reason classes expose expected tags and retryability", () => {
    for (const reasonCase of reasonCases) {
      const reason = reasonCase.make({
        cause: { tag: reasonCase.tag },
        message: `${reasonCase.tag} message`,
        operation: "execute"
      })

      assert.strictEqual(reason._tag, reasonCase.tag)
      assert.strictEqual(reason.isRetryable, reasonCase.isRetryable)
      assert.strictEqual(reason.message, `${reasonCase.tag} message`)
      assert.strictEqual(reason.operation, "execute")
      assert.deepStrictEqual(reason.cause, { tag: reasonCase.tag })
    }
  })

  it("delegates message, cause and retryability for every reason type", () => {
    for (const reasonCase of reasonCases) {
      const withoutMessage = reasonCase.make({
        cause: { tag: `${reasonCase.tag}-fallback` }
      })
      const withMessage = reasonCase.make({
        cause: { tag: `${reasonCase.tag}-custom` },
        message: `${reasonCase.tag} custom`,
        operation: "execute"
      })
      const withEmptyMessage = reasonCase.make({
        cause: { tag: `${reasonCase.tag}-empty` },
        message: ""
      })
      const fallbackError = new SqlError.SqlError({ reason: withoutMessage })
      const explicitMessageError = new SqlError.SqlError({ reason: withMessage })
      const emptyMessageError = new SqlError.SqlError({ reason: withEmptyMessage })

      assert.strictEqual(fallbackError.message, reasonCase.tag)
      assert.strictEqual(fallbackError.cause, withoutMessage)
      assert.strictEqual(fallbackError.isRetryable, reasonCase.isRetryable)

      assert.strictEqual(explicitMessageError.message, `${reasonCase.tag} custom`)
      assert.strictEqual(explicitMessageError.cause, withMessage)
      assert.strictEqual(explicitMessageError.isRetryable, reasonCase.isRetryable)

      assert.strictEqual(emptyMessageError.message, reasonCase.tag)
      assert.strictEqual(emptyMessageError.cause, withEmptyMessage)
      assert.strictEqual(emptyMessageError.isRetryable, reasonCase.isRetryable)
    }
  })

  it("isSqlError only matches the SqlError wrapper", () => {
    const reason = new SqlError.UnknownError({
      cause: new Error("boom")
    })
    const error = new SqlError.SqlError({ reason })
    const mismatch = new SqlError.ResultLengthMismatch({ expected: 1, actual: 0 })

    assert.strictEqual(SqlError.isSqlError(error), true)
    assert.strictEqual(SqlError.isSqlError(reason), false)
    assert.strictEqual(SqlError.isSqlError(mismatch), false)
  })

  it("isSqlErrorReason only matches reason values", () => {
    const reason = new SqlError.UnknownError({
      cause: new Error("boom")
    })
    const error = new SqlError.SqlError({ reason })

    assert.strictEqual(SqlError.isSqlErrorReason(reason), true)
    assert.strictEqual(SqlError.isSqlErrorReason(error), false)
  })

  it("constructs and recognizes UniqueViolation reasons", () => {
    const reason = new SqlError.UniqueViolation({
      cause: { code: "23505" },
      message: "duplicate key value violates unique constraint",
      operation: "insert",
      constraint: uniqueViolationConstraint
    })

    assert.strictEqual(SqlError.isSqlErrorReason(reason), true)
    assert.strictEqual(reason._tag, "UniqueViolation")
    assert.strictEqual(reason.isRetryable, false)
    assert.strictEqual(reason.constraint, uniqueViolationConstraint)
  })

  it("classifySqliteError maps sqlite unique constraint codes to UniqueViolation", () => {
    const byString = SqlError.classifySqliteError({
      code: "SQLITE_CONSTRAINT_UNIQUE",
      constraint: " " + uniqueViolationConstraint + " "
    })
    const byNumericCode = SqlError.classifySqliteError({ code: 2067, constraint: uniqueViolationConstraint })
    const byErrno = SqlError.classifySqliteError({ errno: 2067, constraint: uniqueViolationConstraint })
    const byExtendedErrno = SqlError.classifySqliteError({
      code: 19,
      errno: 2067,
      constraint: uniqueViolationConstraint
    })
    const unknown = SqlError.classifySqliteError({ code: "NOT_SQLITE" })

    assertUniqueViolation(byString, uniqueViolationConstraint)
    assertUniqueViolation(byNumericCode, uniqueViolationConstraint)
    assertUniqueViolation(byErrno, uniqueViolationConstraint)
    assertUniqueViolation(byExtendedErrno, uniqueViolationConstraint)
    assert.strictEqual(unknown._tag, "UnknownError")
  })

  it("classifySqliteError extracts sqlite unique descriptors from messages", () => {
    const reason = SqlError.classifySqliteError({
      code: "SQLITE_CONSTRAINT_UNIQUE",
      message: "UNIQUE constraint failed: users.email"
    })

    assertUniqueViolation(reason, "users.email")
  })

  it("classifySqliteError prefers explicit sqlite unique constraint identifiers", () => {
    const reason = SqlError.classifySqliteError({
      code: "SQLITE_CONSTRAINT_UNIQUE",
      constraint: " users_email_key ",
      message: "UNIQUE constraint failed: users.email"
    })

    assertUniqueViolation(reason, "users_email_key")
  })

  it("classifySqliteError falls back to unknown for blank or missing sqlite unique identifiers", () => {
    const blank = SqlError.classifySqliteError({
      code: "SQLITE_CONSTRAINT_UNIQUE",
      constraint: "   ",
      message: "UNIQUE constraint failed: users.email"
    })
    const missing = SqlError.classifySqliteError({ code: "SQLITE_CONSTRAINT_UNIQUE" })
    const nonString = SqlError.classifySqliteError({ code: "SQLITE_CONSTRAINT_UNIQUE", constraint: 123 })
    const malformedMessage = SqlError.classifySqliteError({
      code: "SQLITE_CONSTRAINT_UNIQUE",
      message: { text: "UNIQUE constraint failed: users.email" }
    })

    assertUniqueViolation(blank, "unknown")
    assertUniqueViolation(missing, "unknown")
    assertUniqueViolation(nonString, "unknown")
    assertUniqueViolation(malformedMessage, "unknown")
  })

  it("classifySqliteError keeps generic sqlite constraints as ConstraintError", () => {
    const byString = SqlError.classifySqliteError({ code: "SQLITE_CONSTRAINT" })
    const byNumericCode = SqlError.classifySqliteError({ code: 19 })
    const byErrno = SqlError.classifySqliteError({ errno: 19 })
    const primaryKeyString = SqlError.classifySqliteError({ code: "SQLITE_CONSTRAINT_PRIMARYKEY" })
    const primaryKeyNumber = SqlError.classifySqliteError({ code: 1555 })

    assert.strictEqual(byString._tag, "ConstraintError")
    assert.strictEqual(byNumericCode._tag, "ConstraintError")
    assert.strictEqual(byErrno._tag, "ConstraintError")
    assert.strictEqual(primaryKeyString._tag, "ConstraintError")
    assert.strictEqual(primaryKeyNumber._tag, "ConstraintError")
  })

  it("classifySqliteError maps tagged expo-sqlite constraint codes to ConstraintError", () => {
    const directUnique = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 19: UNIQUE constraint failed: users.email"
    })
    const iosPrimaryKey = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message:
        "Calling the 'runAsync' function has failed\n→ Caused by: Error code 19: UNIQUE constraint failed: item.id"
    })
    const androidUnique = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message:
        "Call to function 'ExpoSQLite.runAsync' has been rejected.\n→ Caused by: Error code 19: UNIQUE constraint failed: users.email"
    })
    const notNull = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 19: NOT NULL constraint failed: users.email"
    })
    const foreignKey = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 19: FOREIGN KEY constraint failed"
    })
    const check = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 19: CHECK constraint failed: age >= 0"
    })
    const extendedPrimaryKey = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 1555: UNIQUE constraint failed: item.id"
    })
    const extendedForeignKey = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 787: FOREIGN KEY constraint failed"
    })

    assert.strictEqual(directUnique._tag, "ConstraintError")
    assert.strictEqual(iosPrimaryKey._tag, "ConstraintError")
    assert.strictEqual(androidUnique._tag, "ConstraintError")
    assert.strictEqual(notNull._tag, "ConstraintError")
    assert.strictEqual(foreignKey._tag, "ConstraintError")
    assert.strictEqual(check._tag, "ConstraintError")
    assert.strictEqual(extendedPrimaryKey._tag, "ConstraintError")
    assert.strictEqual(extendedForeignKey._tag, "ConstraintError")
  })

  it("classifySqliteError maps tagged expo-sqlite lock, auth, permission, and open codes", () => {
    const busy = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 5: database is locked"
    })
    const lockedDecoratedLf = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Calling the 'runAsync' function has failed\n→ Caused by: Error code 6: database table is locked"
    })
    const busyExtendedCrLf = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message:
        "Call to function 'ExpoSQLite.runAsync' has been rejected.\r\n→ Caused by: Error code 517: database is locked"
    })
    const auth = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 23: not authorized"
    })
    const perm = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 3: access permission denied"
    })
    const cantOpen = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 14: unable to open database file"
    })
    const iosOpen = SqlError.classifySqliteError({
      code: "E_SQLITE_OPEN_DATABASE",
      message: "Could not open database"
    })
    const androidOpen = SqlError.classifySqliteError({
      code: "ERR_OPEN_DATABASE",
      message: "Could not open database app.db."
    })

    assert.strictEqual(busy._tag, "LockTimeoutError")
    assert.strictEqual(lockedDecoratedLf._tag, "LockTimeoutError")
    assert.strictEqual(busyExtendedCrLf._tag, "LockTimeoutError")
    assert.strictEqual(auth._tag, "AuthenticationError")
    assert.strictEqual(perm._tag, "AuthorizationError")
    assert.strictEqual(cantOpen._tag, "ConnectionError")
    assert.strictEqual(iosOpen._tag, "ConnectionError")
    assert.strictEqual(androidOpen._tag, "ConnectionError")
  })

  it("classifySqliteError maps tagged expo-sqlite extended 2067 to UniqueViolation", () => {
    const direct = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 2067: UNIQUE constraint failed: users.email, users.tenant"
    })
    const decorated = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message:
        "Calling the 'runAsync' function has failed\n→ Caused by: Error code 2067: UNIQUE constraint failed: users.email, users.tenant"
    })
    const explicitConstraint = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      constraint: " users_email_tenant_key ",
      message: "Error code 2067: UNIQUE constraint failed: users.email, users.tenant"
    })
    const missingIdentifier = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      message: "Error code 2067: constraint failed"
    })

    assertUniqueViolation(direct, "users.email, users.tenant")
    assertUniqueViolation(decorated, "users.email, users.tenant")
    assertUniqueViolation(explicitConstraint, "users_email_tenant_key")
    assertUniqueViolation(missingIdentifier, "unknown")
  })

  it("classifySqliteError leaves untagged, non-sqlite, and malformed expo-sqlite errors as UnknownError", () => {
    const cases: ReadonlyArray<unknown> = [
      { code: "E_SQLITE_INVALID_PATH", message: "Invalid database path" },
      { code: "E_SQLITE_DELETE_DATABASE", message: "Could not delete database" },
      { code: "ERR_ACCESS_CLOSED_RESOURCE", message: "Access to closed resource" },
      { code: "ERR_UNAVAILABLE", message: "Module unavailable" },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: "UNIQUE constraint failed: users.email" },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: "Error code 1: near \"FROM\": syntax error" },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: "Error code 1: no such table: users" },
      new Error("Error code 5: database is locked"),
      { code: "OTHER_ERROR", message: "Error code 5: database is locked" },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: "prefix Error code 5: database is locked" },
      { code: "ERR_INTERNAL_SQLITE_ERROR" },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: 5 },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: "Error code 21" },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: "Error code -5: database is locked" },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: "Error code 5.5: database is locked" },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: "Error code 4294967301: database is locked" },
      { code: "ERR_INTERNAL_SQLITE_ERROR", message: "Error code 10000000005: database is locked" }
    ]

    for (const cause of cases) {
      assert.strictEqual(SqlError.classifySqliteError(cause)._tag, "UnknownError")
    }
  })

  it("classifySqliteError prefers structured numeric fields over expo-sqlite message codes", () => {
    const errnoBusyWins = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      errno: 5,
      message: "Error code 2067: UNIQUE constraint failed: u.e"
    })
    const errnoUniqueWins = SqlError.classifySqliteError({
      code: "ERR_INTERNAL_SQLITE_ERROR",
      errno: 2067,
      message: "Error code 5: database is locked"
    })
    const errnoOpenWins = SqlError.classifySqliteError({
      code: "E_SQLITE_OPEN_DATABASE",
      errno: 5,
      message: "Could not open database"
    })

    assert.strictEqual(errnoBusyWins._tag, "LockTimeoutError")
    assertUniqueViolation(errnoUniqueWins, "unknown")
    assert.strictEqual(errnoOpenWins._tag, "LockTimeoutError")
  })

  it("classifySqliteError preserves cause, message, and operation on decorated expo-sqlite errors", () => {
    const cause = Object.assign(
      new Error("Calling the 'runAsync' function has failed\n→ Caused by: Error code 5: database is locked"),
      { code: "ERR_INTERNAL_SQLITE_ERROR" }
    )
    const reason = SqlError.classifySqliteError(cause, {
      message: "Failed to execute statement",
      operation: "execute"
    })

    assert.strictEqual(reason._tag, "LockTimeoutError")
    assert.strictEqual(reason.cause, cause)
    assert.strictEqual(reason.message, "Failed to execute statement")
    assert.strictEqual(reason.operation, "execute")
  })

  for (const reasonCase of reasonCases) {
    it.effect(`schema roundtrip for SqlError wrapping ${reasonCase.tag}`, () =>
      Effect.gen(function*() {
        const cause = { tag: reasonCase.tag }
        const error = new SqlError.SqlError({
          reason: reasonCase.make({
            cause,
            message: `${reasonCase.tag} message`,
            operation: "execute"
          })
        })

        const encoded = yield* Schema.encodeEffect(SqlError.SqlError)(error)
        const decoded = yield* Schema.decodeEffect(SqlError.SqlError)(encoded)

        assert.strictEqual(decoded._tag, "SqlError")
        assert.strictEqual(decoded.reason._tag, reasonCase.tag)
        assert.strictEqual(decoded.reason.message, `${reasonCase.tag} message`)
        assert.strictEqual(decoded.reason.operation, "execute")
        assert.deepStrictEqual(decoded.reason.cause, cause)
        assert.strictEqual(decoded.message, `${reasonCase.tag} message`)
        assert.strictEqual(decoded.isRetryable, reasonCase.isRetryable)
        assert.strictEqual(decoded.cause, decoded.reason)
        if (decoded.reason._tag === "UniqueViolation") {
          assert.strictEqual(decoded.reason.constraint, uniqueViolationConstraint)
        }
      }))
  }
})
