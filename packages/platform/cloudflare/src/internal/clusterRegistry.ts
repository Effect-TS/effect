/** @internal */
import * as WorkflowEngine from "effect/workflow/WorkflowEngine"
import type { EntityRegistration } from "./entityRegistry.ts"
import { makeRegistry } from "./registry.ts"
import type { SingletonRegistration } from "./singletonRegistry.ts"
import type { WorkflowRegistration } from "./workflowRegistry.ts"

/** @internal */
export const makeRegistrations = () => ({
  entities: makeRegistry<EntityRegistration>(),
  workflows: makeRegistry<WorkflowRegistration>(),
  singletons: makeRegistry<SingletonRegistration>(),
  deferredState: WorkflowEngine.makeDeferredState()
})

/** @internal */
export type Registrations = ReturnType<typeof makeRegistrations>

// The bundled Worker and its Durable Objects initialize independently.
export const sharedRegistry = makeRegistrations()
