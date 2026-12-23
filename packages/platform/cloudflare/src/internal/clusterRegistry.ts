/** @internal */
import * as Context from "effect/Context"
import * as WorkflowEngine from "effect/workflow/WorkflowEngine"
import type { EntityRegistration } from "./entityRegistry.ts"
import { makeRegistry } from "./registry.ts"
import type { SingletonRegistration } from "./singletonRegistry.ts"
import type { WorkflowRegistration } from "./workflowRegistry.ts"

/** @internal */
export const makeRegistrations = () => ({
  entities: makeRegistry<EntityRegistration>(),
  workflows: makeRegistry<WorkflowRegistration>(),
  /** How long a workflow's completed executions are kept, in milliseconds. */
  retentions: makeRegistry<number>(),
  singletons: makeRegistry<SingletonRegistration>(),
  deferredState: WorkflowEngine.makeDeferredState()
})

/** @internal */
export type Registrations = ReturnType<typeof makeRegistrations>

// The bundled Worker and its Durable Objects initialize independently.
export const sharedRegistry = makeRegistrations()

/**
 * The registrations a layer adds to. Isolated clusters provide their own; every
 * other layer uses the shared ones.
 *
 * @internal
 */
export const CurrentRegistrations = Context.Reference<Registrations>(
  "@effect/platform-cloudflare/internal/clusterRegistry/CurrentRegistrations",
  { defaultValue: () => sharedRegistry }
)
