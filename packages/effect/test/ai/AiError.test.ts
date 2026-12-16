import { describe, it } from "@effect/vitest"
import { Duration, Effect, Redacted, Schema } from "effect"
import { AiError } from "effect/ai"
import { HttpClientError, HttpClientRequest } from "effect/http"
import { Assert } from "effect/testing"

describe("AiError", () => {
  describe("reason types", () => {
    it("exposes each reason's _tag and retryability", () => {
      const cases: ReadonlyArray<readonly [AiError.AiErrorReason, string, boolean]> = [
        [new AiError.RateLimitError({}), "RateLimitError", true],
        [new AiError.QuotaExhaustedError({}), "QuotaExhaustedError", false],
        [new AiError.AuthenticationError({ kind: "InvalidKey" }), "AuthenticationError", false],
        [new AiError.ContentPolicyError({ description: "violation" }), "ContentPolicyError", false],
        [new AiError.InvalidRequestError({}), "InvalidRequestError", false],
        [new AiError.InternalProviderError({ description: "Server error" }), "InternalProviderError", true],
        [new AiError.InvalidOutputError({ description: "Invalid JSON" }), "InvalidOutputError", true],
        [
          new AiError.StructuredOutputError({ description: "Invalid JSON", responseText: "{\"invalid\":}" }),
          "StructuredOutputError",
          true
        ],
        [new AiError.UnsupportedSchemaError({ description: "Unions" }), "UnsupportedSchemaError", false],
        [new AiError.UnknownError({}), "UnknownError", false],
        [new AiError.ToolNotFoundError({ toolName: "T", availableTools: [] }), "ToolNotFoundError", true],
        [
          new AiError.ToolParameterValidationError({ toolName: "T", description: "Expected string" }),
          "ToolParameterValidationError",
          true
        ],
        [
          new AiError.InvalidToolResultError({ toolName: "T", description: "missing field" }),
          "InvalidToolResultError",
          false
        ],
        [
          new AiError.ToolResultEncodingError({ toolName: "T", toolResult: {}, description: "Cannot encode" }),
          "ToolResultEncodingError",
          false
        ],
        [
          new AiError.ToolConfigurationError({ toolName: "T", description: "Invalid ID" }),
          "ToolConfigurationError",
          false
        ]
      ]
      Assert.equals(
        cases.map(([error]) => [error._tag, error.isRetryable]),
        cases.map(([, tag, retryable]) => [tag, retryable])
      )
    })

    describe("NetworkError", () => {
      it("keeps only the method and url from request errors", () => {
        const request = HttpClientRequest.get("https://example.com/models").pipe(
          HttpClientRequest.setUrlParam("remote", Redacted.make("param-secret")),
          HttpClientRequest.setHeader("authorization", "Bearer header-secret")
        )
        const error = AiError.NetworkError.fromRequestError(new HttpClientError.TransportError({ request }))
        Assert.strictEquals(error.method, "GET")
        Assert.strictEquals(error.url, "https://example.com/models")
        const output = JSON.stringify(error)
        Assert.notIncludes(output, "param-secret")
        Assert.notIncludes(output, "header-secret")
      })

      it("keeps fromRequestError usable as a callback", () => {
        const reasons: ReadonlyArray<HttpClientError.RequestError> = [
          new HttpClientError.TransportError({ request: HttpClientRequest.get("https://example.com/a") }),
          new HttpClientError.InvalidUrlError({ request: HttpClientRequest.get("https://example.com/b") })
        ]
        const errors = reasons.map(AiError.NetworkError.fromRequestError)
        Assert.equals(errors.map((error) => error.cause), [undefined, undefined])
      })

      it.effect("round-trips an extension method", () =>
        Effect.gen(function*() {
          const error = new AiError.NetworkError({
            reason: "TransportError",
            method: "PROPFIND",
            url: "https://api.example.com/resources"
          })
          const encoded = yield* Schema.encodeEffect(AiError.NetworkError)(error)
          Assert.strictEquals(encoded.method, "PROPFIND")
          const decoded = yield* Schema.decodeEffect(AiError.NetworkError)(encoded)
          Assert.strictEquals(decoded.method, "PROPFIND")
          Assert.isUndefined(decoded.cause)
        }))
    })

    describe("RateLimitError", () => {
      it("should format message with retryAfter", () => {
        const error = new AiError.RateLimitError({
          retryAfter: Duration.seconds(60)
        })
        Assert.match(error.message, /Retry after/)
      })
    })

    describe("QuotaExhaustedError", () => {
      it("should format message correctly", () => {
        const error = new AiError.QuotaExhaustedError({})
        Assert.match(error.message, /Quota exhausted/)
      })
    })

    describe("AuthenticationError", () => {
      it("should format message based on kind", () => {
        const invalidKey = new AiError.AuthenticationError({ kind: "InvalidKey" })
        Assert.match(invalidKey.message, /InvalidKey/)

        const expiredKey = new AiError.AuthenticationError({ kind: "ExpiredKey" })
        Assert.match(expiredKey.message, /ExpiredKey/)

        const missingKey = new AiError.AuthenticationError({ kind: "MissingKey" })
        Assert.match(missingKey.message, /MissingKey/)

        const insufficientPermissions = new AiError.AuthenticationError({ kind: "InsufficientPermissions" })
        Assert.match(insufficientPermissions.message, /InsufficientPermissions/)
      })

      it("should render the description after the kind suggestion when present", () => {
        const error = new AiError.AuthenticationError({
          kind: "InsufficientPermissions",
          description: "anthropic.claude-sonnet-5 is not available for this account"
        })
        Assert.strictEquals(
          error.message,
          "InsufficientPermissions: Your API key lacks required permissions. anthropic.claude-sonnet-5 is not available for this account"
        )
      })

      it("should render the message unchanged when description is absent", () => {
        const error = new AiError.AuthenticationError({ kind: "InsufficientPermissions" })
        Assert.strictEquals(
          error.message,
          "InsufficientPermissions: Your API key lacks required permissions"
        )
        Assert.isUndefined(error.description)
      })

      it("should round-trip the description through the schema", () => {
        const error = new AiError.AuthenticationError({
          kind: "ExpiredKey",
          description: "The security token included in the request is expired"
        })
        const encoded = Schema.encodeUnknownSync(AiError.AuthenticationError)(error)
        const decoded = Schema.decodeUnknownSync(AiError.AuthenticationError)(encoded)
        Assert.strictEquals(decoded.description, "The security token included in the request is expired")
      })
    })

    describe("ContentPolicyError", () => {
      it("should format message with description", () => {
        const error = new AiError.ContentPolicyError({
          description: "Input contains prohibited content"
        })
        Assert.match(error.message, /Content policy violation/)
        Assert.match(error.message, /Input contains prohibited content/)
      })
    })

    describe("InvalidRequestError", () => {
      it("should format message with parameter details", () => {
        const error = new AiError.InvalidRequestError({
          parameter: "temperature",
          constraint: "must be between 0 and 2",
          description: "Value 5 is invalid"
        })
        Assert.match(error.message, /parameter 'temperature'/)
        Assert.match(error.message, /must be between 0 and 2/)
        Assert.match(error.message, /Value 5 is invalid/)
      })
    })

    describe("InternalProviderError", () => {
      it("should format message with description", () => {
        const error = new AiError.InternalProviderError({
          description: "Unexpected server failure"
        })
        Assert.match(error.message, /Internal provider error/)
        Assert.match(error.message, /Unexpected server failure/)
      })
    })

    describe("InvalidOutputError", () => {
      it("should format message with description", () => {
        const error = new AiError.InvalidOutputError({
          description: "Expected string but got number"
        })
        Assert.match(error.message, /Invalid output/)
        Assert.match(error.message, /Expected string but got number/)
      })

      it.effect("should create from SchemaError", () =>
        Effect.gen(function*() {
          const TestSchema = Schema.Struct({ name: Schema.String })
          const result = yield* Effect.exit(
            Schema.decodeUnknownEffect(TestSchema)({ name: 123 })
          )

          if (result._tag === "Failure") {
            const cause = result.cause
            if ("error" in cause && Schema.isSchemaError(cause.error)) {
              const parseError = AiError.InvalidOutputError.fromSchemaError(cause.error)
              Assert.strictEquals(parseError._tag, "InvalidOutputError")
              Assert.isString(parseError.description)
            }
          }
        }))
    })

    describe("InvalidResponseError", () => {
      const http = {
        response: { status: 200, headers: { "x-request-id": "req_123" } },
        body: "{\"choices\":\"none\"}"
      }

      it.effect("should create from SchemaError", () =>
        Effect.gen(function*() {
          const TestSchema = Schema.Struct({ choices: Schema.Array(Schema.String) })
          const schemaError = yield* Schema.decodeUnknownEffect(TestSchema)({ choices: "none" }).pipe(Effect.flip)
          const error = AiError.InvalidResponseError.fromSchemaError(schemaError)
          Assert.strictEquals(error._tag, "InvalidResponseError")
          Assert.strictEquals(error.description, schemaError.message)
          Assert.isFalse(error.isRetryable)
          Assert.isFalse(AiError.make({ module: "Test", method: "test", reason: error }).isRetryable)
          Assert.isTrue(AiError.isAiErrorReason(error))
        }))

      it("should preserve classification and HTTP context through schema round trip", () => {
        const error = new AiError.InvalidResponseError({
          description: "Unexpected response envelope",
          http
        })
        const encoded = Schema.encodeUnknownSync(AiError.AiErrorReason)(error)
        const decoded = Schema.decodeUnknownSync(AiError.AiErrorReason)(encoded)
        Assert.ok(decoded._tag === "InvalidResponseError")
        Assert.isFalse(decoded.isRetryable)
        Assert.equals(decoded.http, http)
      })
    })

    describe("UnknownError", () => {
      it("should format message with description", () => {
        const error = new AiError.UnknownError({
          description: "Something unexpected happened"
        })
        Assert.strictEquals(error.message, "Something unexpected happened")
      })

      it("should use default message without description", () => {
        const error = new AiError.UnknownError({})
        Assert.strictEquals(error.message, "Unknown error")
      })
    })

    describe("ToolNotFoundError", () => {
      it("should format message with available tools", () => {
        const error = new AiError.ToolNotFoundError({
          toolName: "UnknownTool",
          availableTools: ["GetWeather", "GetTime"]
        })
        Assert.match(error.message, /Tool 'UnknownTool' not found/)
        Assert.match(error.message, /Available tools: GetWeather, GetTime/)
      })

      it("should format message with no available tools", () => {
        const error = new AiError.ToolNotFoundError({
          toolName: "UnknownTool",
          availableTools: []
        })
        Assert.match(error.message, /Available tools: none/)
      })
    })

    describe("ToolParameterValidationError", () => {
      it("should format message with tool name and validation message", () => {
        const error = new AiError.ToolParameterValidationError({
          toolName: "GetWeather",
          description: "Expected string, got number"
        })
        Assert.match(error.message, /Invalid parameters for tool 'GetWeather'/)
        Assert.match(error.message, /Expected string, got number/)
      })
    })

    describe("InvalidToolResultError", () => {
      it("should format message with tool name and description", () => {
        const error = new AiError.InvalidToolResultError({
          toolName: "GetWeather",
          description: "missing 'temperature' field"
        })
        Assert.match(error.message, /Tool 'GetWeather' returned invalid result/)
        Assert.match(error.message, /missing 'temperature' field/)
      })
    })

    describe("ToolResultEncodingError", () => {
      it("should format message with tool name and description", () => {
        const error = new AiError.ToolResultEncodingError({
          toolName: "GetWeather",
          toolResult: { circular: "ref" },
          description: "Cannot encode circular reference"
        })
        Assert.match(error.message, /Failed to encode result for tool 'GetWeather'/)
        Assert.match(error.message, /Cannot encode circular reference/)
      })
    })

    describe("ToolConfigurationError", () => {
      it("should format message with tool name and description", () => {
        const error = new AiError.ToolConfigurationError({
          toolName: "OpenAiWebSearch",
          description: "search_context_size must be between 1 and 10"
        })
        Assert.match(error.message, /Invalid configuration for tool 'OpenAiWebSearch'/)
        Assert.match(error.message, /search_context_size must be between 1 and 10/)
      })
    })

    describe("StructuredOutputError", () => {
      it("should format message with description", () => {
        const error = new AiError.StructuredOutputError({
          description: "Expected a valid JSON object",
          responseText: "{\"test\":true}"
        })
        Assert.match(error.message, /Structured output validation failed/)
        Assert.match(error.message, /Expected a valid JSON object/)
      })

      it.effect("should create from SchemaError", () =>
        Effect.gen(function*() {
          const TestSchema = Schema.Struct({ name: Schema.String })
          const result = yield* Effect.exit(
            Schema.decodeUnknownEffect(TestSchema)({ name: 123 })
          )

          if (result._tag === "Failure") {
            const cause = result.cause
            if ("error" in cause && Schema.isSchemaError(cause.error)) {
              const parseError = AiError.StructuredOutputError.fromSchemaError(cause.error, "{\"name\":123}")
              Assert.strictEquals(parseError._tag, "StructuredOutputError")
              Assert.isString(parseError.description)
              Assert.strictEquals(parseError.responseText, "{\"name\":123}")
            }
          }
        }))
    })

    describe("UnsupportedSchemaError", () => {
      it("should format message with description", () => {
        const error = new AiError.UnsupportedSchemaError({
          description: "Unions are not supported in Anthropic structured output"
        })
        Assert.match(error.message, /Unsupported schema/)
        Assert.match(error.message, /Unions are not supported in Anthropic structured output/)
      })
    })
  })

  describe("delegation", () => {
    it("should delegate isRetryable to reason", () => {
      const retryableError = new AiError.AiError({
        module: "OpenAI",
        method: "completion",
        reason: new AiError.RateLimitError({})
      })
      Assert.isTrue(retryableError.isRetryable)

      const nonRetryableError = new AiError.AiError({
        module: "OpenAI",
        method: "completion",
        reason: new AiError.AuthenticationError({ kind: "InvalidKey" })
      })
      Assert.isFalse(nonRetryableError.isRetryable)
    })

    it("should delegate retryAfter to reason", () => {
      const errorWithRetryAfter = new AiError.AiError({
        module: "OpenAI",
        method: "completion",
        reason: new AiError.RateLimitError({
          retryAfter: Duration.seconds(60)
        })
      })
      Assert.defined(errorWithRetryAfter.retryAfter)

      const errorWithoutRetryAfter = new AiError.AiError({
        module: "OpenAI",
        method: "completion",
        reason: new AiError.AuthenticationError({ kind: "InvalidKey" })
      })
      Assert.isUndefined(errorWithoutRetryAfter.retryAfter)
    })

    it("should format message with module, method, and reason", () => {
      const error = new AiError.AiError({
        module: "OpenAI",
        method: "completion",
        reason: new AiError.RateLimitError({})
      })
      Assert.match(error.message, /OpenAI\.completion:/)
      Assert.match(error.message, /Rate limit exceeded/)
    })
  })

  describe("constructors", () => {
    describe("make", () => {
      it("should create AiError", () => {
        const error = AiError.make({
          module: "OpenAI",
          method: "completion",
          reason: new AiError.RateLimitError({})
        })
        Assert.strictEquals(error._tag, "AiError")
        Assert.strictEquals(error.module, "OpenAI")
        Assert.strictEquals(error.method, "completion")
        Assert.strictEquals(error.reason._tag, "RateLimitError")
      })
    })

    describe("reasonFromHttpStatus", () => {
      it("should map 400 to InvalidRequestError", () => {
        const reason = AiError.reasonFromHttpStatus({ status: 400 })
        Assert.strictEquals(reason._tag, "InvalidRequestError")
      })

      it("should map 401 to AuthenticationError with InvalidKey", () => {
        const reason = AiError.reasonFromHttpStatus({ status: 401 })
        Assert.strictEquals(reason._tag, "AuthenticationError")
        if (reason._tag === "AuthenticationError") {
          Assert.strictEquals(reason.kind, "InvalidKey")
        }
      })

      it("should map 403 to AuthenticationError with InsufficientPermissions", () => {
        const reason = AiError.reasonFromHttpStatus({ status: 403 })
        Assert.strictEquals(reason._tag, "AuthenticationError")
        if (reason._tag === "AuthenticationError") {
          Assert.strictEquals(reason.kind, "InsufficientPermissions")
        }
      })

      it("should thread the description into 401/403 AuthenticationError", () => {
        const reason = AiError.reasonFromHttpStatus({
          status: 403,
          description: "User is not authorized to perform: bedrock:InvokeModel"
        })
        Assert.strictEquals(reason._tag, "AuthenticationError")
        if (reason._tag === "AuthenticationError") {
          Assert.strictEquals(reason.description, "User is not authorized to perform: bedrock:InvokeModel")
          Assert.includes(reason.message, "User is not authorized to perform: bedrock:InvokeModel")
        }
      })

      it("should map 429 to RateLimitError", () => {
        const reason = AiError.reasonFromHttpStatus({ status: 429 })
        Assert.strictEquals(reason._tag, "RateLimitError")
      })

      it("should map 5xx to InternalProviderError", () => {
        Assert.strictEquals(
          AiError.reasonFromHttpStatus({ status: 500 })._tag,
          "InternalProviderError"
        )
        Assert.strictEquals(
          AiError.reasonFromHttpStatus({ status: 502 })._tag,
          "InternalProviderError"
        )
        Assert.strictEquals(
          AiError.reasonFromHttpStatus({ status: 503 })._tag,
          "InternalProviderError"
        )
      })

      it("should map unknown status to UnknownError", () => {
        const reason = AiError.reasonFromHttpStatus({ status: 418 })
        Assert.strictEquals(reason._tag, "UnknownError")
      })
    })
  })

  describe("type guards", () => {
    describe("isAiError", () => {
      it("should return true for AiError", () => {
        const error = new AiError.AiError({
          module: "Test",
          method: "test",
          reason: new AiError.UnknownError({})
        })
        Assert.isTrue(AiError.isAiError(error))
      })

      it("should return false for non-AiError values", () => {
        Assert.isFalse(AiError.isAiError(new Error("regular error")))
        Assert.isFalse(AiError.isAiError(null))
        Assert.isFalse(AiError.isAiError(undefined))
        Assert.isFalse(AiError.isAiError({ _tag: "FakeError" }))
      })

      it("should return false for reason types", () => {
        const networkError = new AiError.NetworkError({
          reason: "TransportError",
          method: "GET",
          url: "https://example.com"
        })
        Assert.isFalse(AiError.isAiError(networkError))
      })
    })
  })

  describe("supporting schemas", () => {
    describe("ProviderMetadata", () => {
      it.effect("should encode and decode roundtrip", () =>
        Effect.gen(function*() {
          const metadata = {
            name: "OpenAI",
            errorCode: "rate_limit_exceeded",
            errorType: "rate_limit",
            requestId: "req_123abc"
          }
          const encoded = yield* Schema.encodeEffect(AiError.ProviderMetadata)(metadata)
          const decoded = yield* Schema.decodeEffect(AiError.ProviderMetadata)(encoded)
          Assert.equals(decoded, metadata)
        }))
    })

    describe("UsageInfo", () => {
      it.effect("should encode and decode roundtrip", () =>
        Effect.gen(function*() {
          const usage = {
            promptTokens: 100,
            completionTokens: 50,
            totalTokens: 150
          }
          const encoded = yield* Schema.encodeEffect(AiError.UsageInfo)(usage)
          const decoded = yield* Schema.decodeEffect(AiError.UsageInfo)(encoded)
          Assert.equals(decoded, usage)
        }))
    })

    describe("HttpContext", () => {
      it.effect("should encode and decode roundtrip", () =>
        Effect.gen(function*() {
          const context = {
            response: {
              status: 200,
              headers: { "Content-Type": "application/json" }
            },
            body: "{\"result\": \"success\"}"
          }
          const encoded = yield* Schema.encodeEffect(AiError.HttpContext)(context)
          const decoded = yield* Schema.decodeEffect(AiError.HttpContext)(encoded)
          Assert.equals(decoded, context)
        }))
    })
  })

  describe("schema roundtrip", () => {
    it.effect("RateLimitError roundtrip", () =>
      Effect.gen(function*() {
        const error = new AiError.RateLimitError({
          retryAfter: Duration.seconds(60)
        })
        const encoded = yield* Schema.encodeEffect(AiError.RateLimitError)(error)
        const decoded = yield* Schema.decodeEffect(AiError.RateLimitError)(encoded)
        Assert.strictEquals(decoded._tag, "RateLimitError")
        Assert.defined(decoded.retryAfter)
      }))

    it.effect("AiErrorReason union roundtrip", () =>
      Effect.gen(function*() {
        const rateLimitError: AiError.AiErrorReason = new AiError.RateLimitError({})
        const encoded = yield* Schema.encodeEffect(AiError.AiErrorReason)(rateLimitError)
        const decoded = yield* Schema.decodeEffect(AiError.AiErrorReason)(encoded)
        Assert.strictEquals(decoded._tag, "RateLimitError")

        const authError: AiError.AiErrorReason = new AiError.AuthenticationError({
          kind: "ExpiredKey"
        })
        const authEncoded = yield* Schema.encodeEffect(AiError.AiErrorReason)(authError)
        const authDecoded = yield* Schema.decodeEffect(AiError.AiErrorReason)(authEncoded)
        Assert.strictEquals(authDecoded._tag, "AuthenticationError")
      }))

    it.effect("AiError roundtrip", () =>
      Effect.gen(function*() {
        const error = new AiError.AiError({
          module: "OpenAI",
          method: "completion",
          reason: new AiError.RateLimitError({})
        })
        const encoded = yield* Schema.encodeEffect(AiError.AiError)(error)
        const decoded = yield* Schema.decodeEffect(AiError.AiError)(encoded)
        Assert.strictEquals(decoded._tag, "AiError")
        Assert.strictEquals(decoded.module, "OpenAI")
        Assert.strictEquals(decoded.method, "completion")
        Assert.strictEquals(decoded.reason._tag, "RateLimitError")
      }))

    it.effect("ToolNotFoundError roundtrip", () =>
      Effect.gen(function*() {
        const error = new AiError.ToolNotFoundError({
          toolName: "UnknownTool",
          availableTools: ["GetWeather", "GetTime"]
        })
        const encoded = yield* Schema.encodeEffect(AiError.ToolNotFoundError)(error)
        const decoded = yield* Schema.decodeEffect(AiError.ToolNotFoundError)(encoded)
        Assert.strictEquals(decoded._tag, "ToolNotFoundError")
        Assert.strictEquals(decoded.toolName, "UnknownTool")
        Assert.equals(decoded.availableTools, ["GetWeather", "GetTime"])
      }))

    it.effect("ToolParameterValidationError roundtrip", () =>
      Effect.gen(function*() {
        const error = new AiError.ToolParameterValidationError({
          toolName: "GetWeather",
          description: "Expected string"
        })
        const encoded = yield* Schema.encodeEffect(AiError.ToolParameterValidationError)(error)
        const decoded = yield* Schema.decodeEffect(AiError.ToolParameterValidationError)(encoded)
        Assert.strictEquals(decoded._tag, "ToolParameterValidationError")
        Assert.strictEquals(decoded.toolName, "GetWeather")
        Assert.strictEquals(decoded.description, "Expected string")
      }))

    it.effect("InvalidToolResultError roundtrip", () =>
      Effect.gen(function*() {
        const error = new AiError.InvalidToolResultError({
          toolName: "GetWeather",
          description: "missing required field"
        })
        const encoded = yield* Schema.encodeEffect(AiError.InvalidToolResultError)(error)
        const decoded = yield* Schema.decodeEffect(AiError.InvalidToolResultError)(encoded)
        Assert.strictEquals(decoded._tag, "InvalidToolResultError")
        Assert.strictEquals(decoded.toolName, "GetWeather")
        Assert.strictEquals(decoded.description, "missing required field")
      }))

    it.effect("ToolResultEncodingError roundtrip", () =>
      Effect.gen(function*() {
        const error = new AiError.ToolResultEncodingError({
          toolName: "GetWeather",
          toolResult: { temp: 72 },
          description: "Circular reference"
        })
        const encoded = yield* Schema.encodeEffect(AiError.ToolResultEncodingError)(error)
        const decoded = yield* Schema.decodeEffect(AiError.ToolResultEncodingError)(encoded)
        Assert.strictEquals(decoded._tag, "ToolResultEncodingError")
        Assert.strictEquals(decoded.toolName, "GetWeather")
        Assert.strictEquals(decoded.description, "Circular reference")
      }))

    it.effect("ToolConfigurationError roundtrip", () =>
      Effect.gen(function*() {
        const error = new AiError.ToolConfigurationError({
          toolName: "OpenAiCodeInterpreter",
          description: "Invalid container ID format"
        })
        const encoded = yield* Schema.encodeEffect(AiError.ToolConfigurationError)(error)
        const decoded = yield* Schema.decodeEffect(AiError.ToolConfigurationError)(encoded)
        Assert.strictEquals(decoded._tag, "ToolConfigurationError")
        Assert.strictEquals(decoded.toolName, "OpenAiCodeInterpreter")
        Assert.strictEquals(decoded.description, "Invalid container ID format")
      }))

    it.effect("StructuredOutputError roundtrip", () =>
      Effect.gen(function*() {
        const error = new AiError.StructuredOutputError({
          description: "Invalid JSON structure",
          responseText: "{\"invalid\":}"
        })
        const encoded = yield* Schema.encodeEffect(AiError.StructuredOutputError)(error)
        const decoded = yield* Schema.decodeEffect(AiError.StructuredOutputError)(encoded)
        Assert.strictEquals(decoded._tag, "StructuredOutputError")
        Assert.strictEquals(decoded.description, "Invalid JSON structure")
        Assert.strictEquals(decoded.responseText, "{\"invalid\":}")
      }))

    it.effect("UnsupportedSchemaError roundtrip", () =>
      Effect.gen(function*() {
        const error = new AiError.UnsupportedSchemaError({
          description: "Unions are not supported"
        })
        const encoded = yield* Schema.encodeEffect(AiError.UnsupportedSchemaError)(error)
        const decoded = yield* Schema.decodeEffect(AiError.UnsupportedSchemaError)(encoded)
        Assert.strictEquals(decoded._tag, "UnsupportedSchemaError")
        Assert.strictEquals(decoded.description, "Unions are not supported")
      }))

    it.effect("AiErrorReason union with tool errors roundtrip", () =>
      Effect.gen(function*() {
        const toolNotFound: AiError.AiErrorReason = new AiError.ToolNotFoundError({
          toolName: "Unknown",
          availableTools: ["A", "B"]
        })
        const encoded = yield* Schema.encodeEffect(AiError.AiErrorReason)(toolNotFound)
        const decoded = yield* Schema.decodeEffect(AiError.AiErrorReason)(encoded)
        Assert.strictEquals(decoded._tag, "ToolNotFoundError")

        const paramError: AiError.AiErrorReason = new AiError.ToolParameterValidationError({
          toolName: "Test",
          description: "Error"
        })
        const paramEncoded = yield* Schema.encodeEffect(AiError.AiErrorReason)(paramError)
        const paramDecoded = yield* Schema.decodeEffect(AiError.AiErrorReason)(paramEncoded)
        Assert.strictEquals(paramDecoded._tag, "ToolParameterValidationError")
      }))
  })
})
