import * as Cause from "../../Cause.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import { Abandon } from "../ClusterSchema.ts"
import type * as Reply from "../Reply.ts"

// Annotate before opening the interruptible region. An interrupt already
// pending on an uninterruptible fiber fires as soon as the region opens, and
// the annotation is merged into that pending cause instead of being lost.
export const interrupt: Effect.Effect<never> = Effect.withFiber((fiber) => {
  fiber.interruptUnsafe(fiber.id, Abandon.annotation)
  return Effect.interruptible(Effect.never)
})

export const isCause = (cause: Cause.Cause<unknown>): boolean =>
  cause.reasons.some((reason) => reason._tag === "Interrupt" && reason.annotations.has(Abandon.key))

// The exit of a non-persisted request that its entity can no longer serve.
// Whoever delivers replies to the sender routes the request to the next owner
// instead of answering it.
export const handBack: Exit.Exit<never> = Exit.failCause(Cause.annotate(Cause.interrupt(), Abandon.annotation))

// Compares by reference, as a handler can fail with an `Abandon` interrupt of
// its own. Routing that one again would run the handler in a loop.
export const isHandBack = (reply: Reply.Reply<any>): boolean => reply._tag === "WithExit" && reply.exit === handBack
