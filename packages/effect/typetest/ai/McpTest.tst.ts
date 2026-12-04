import { hole } from "effect"
import { McpProtocol, type McpSchema, McpTest } from "effect/ai"
import type * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { describe, expect, it } from "tstyche"

describe("McpTest", () => {
  it("should expose input pauses only for the stateless protocol", () => {
    const protocols = [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25] as const
    expect(McpTest.makeClient(Layer.empty, { protocols })).type.toBeAssignableTo<
      Effect.Effect<McpTest.Client<"2026-07-28">, any, any>
    >()
    expect(McpTest.makeClient(Layer.empty, { protocols, protocolVersion: "2025-11-25" })).type.toBeAssignableTo<
      Effect.Effect<McpTest.Client<"2025-11-25">, any, any>
    >()
    const requested = hole<"2025-11-25" | undefined>()
    expect(McpTest.makeClient(Layer.empty, { protocols, protocolVersion: requested })).type.toBeAssignableTo<
      Effect.Effect<McpTest.Client<"2026-07-28" | "2025-11-25">, any, any>
    >()
    expect(McpTest.makeClient(Layer.empty, { protocols, protocolVersion: requested })).type.not.toBeAssignableTo<
      Effect.Effect<McpTest.Client<"2025-11-25">, any, any>
    >()
    // Explicit type arguments fall back to every configured version.
    expect(McpTest.makeClient<typeof protocols>(Layer.empty, { protocols, protocolVersion: "2025-11-25" })).type
      .not.toBeAssignableTo<Effect.Effect<McpTest.Client<"2025-11-25">, any, any>>()
    expect(McpTest.makeClient<typeof protocols>(Layer.empty, { protocols, protocolVersion: requested })).type
      .toBeAssignableTo<Effect.Effect<McpTest.Client<"2026-07-28" | "2025-11-25">, any, any>>()
    expect(McpTest.makeClient<typeof protocols>(Layer.empty, { protocols })).type
      .toBeAssignableTo<Effect.Effect<McpTest.Client<"2026-07-28">, any, any>>()
    expect(McpTest.makeClient<typeof protocols, never, never, never, "2025-11-25">(Layer.empty, { protocols })).type
      .not.toBeAssignableTo<Effect.Effect<McpTest.Client<"2025-11-25">, any, any>>()

    const modern = hole<McpTest.Client<"2026-07-28">>()
    expect(modern.callTool({ name: "tool", requestState: "step-1", inputResponses: {} })).type.toBe<
      Effect.Effect<McpSchema.CallToolResult, McpSchema.McpError | McpSchema.InputRequired>
    >()
    expect(modern.getPrompt({ name: "prompt", requestState: "step-1" })).type.toBe<
      Effect.Effect<McpSchema.GetPromptResult, McpSchema.McpError | McpSchema.InputRequired>
    >()

    const stateful = hole<McpTest.Client<"2025-11-25">>()
    expect(stateful.callTool({ name: "tool" })).type.toBe<
      Effect.Effect<McpSchema.CallToolResult, McpSchema.McpError>
    >()
    expect(stateful.getPrompt).type.not.toBeCallableWith({ name: "prompt", requestState: "step-1" })

    const unparameterised = hole<McpTest.Client>()
    expect(unparameterised.callTool({ name: "tool", requestState: "step-1" })).type.toBe<
      Effect.Effect<McpSchema.CallToolResult, McpSchema.McpError | McpSchema.InputRequired>
    >()
  })
})
