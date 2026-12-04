import * as Context from "effect/Context"
import type * as Schema from "effect/Schema"

/** @internal */
export type SessionStatus = "active" | "processing" | "suspended" | "closed"

/** @internal */
export interface PostOptions {
  readonly notify?: {
    readonly users?: ReadonlyArray<string> | undefined
    readonly groups?: ReadonlyArray<string> | undefined
    readonly broadcast?: boolean | undefined
  } | undefined
  readonly unfurl?: boolean | undefined
  readonly nativeStream?: boolean | undefined
  readonly recipientTeamId?: string | undefined
  readonly sessionStatusAtEnd?: SessionStatus | undefined
  readonly metadata?: {
    readonly eventType: string
    readonly payload: { readonly [key: string]: Schema.Json }
  } | undefined
  readonly author?: {
    readonly name: string
    readonly iconUrl?: string | undefined
  } | undefined
  readonly blocks?: ReadonlyArray<object> | undefined
}

/** @internal */
export const CurrentPostOptions = Context.Reference<PostOptions>("@effect/chat-slack/CurrentPostOptions", {
  defaultValue: () => ({})
})
