import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as WorkflowEngine from "effect/workflow/WorkflowEngine"
import type { Registry } from "../CloudflareCluster.ts"
import type { EntityRegistration } from "./entityRegistry.ts"
import { makeRegistry } from "./registry.ts"
import type { SingletonRegistration } from "./singletonRegistry.ts"
import type { WorkflowRegistration } from "./workflowRegistry.ts"

/** @internal */
export const makeRegistrations = () => ({
  "~@effect/platform-cloudflare/CloudflareCluster/Registry": true as const,
  entities: makeRegistry<EntityRegistration>(),
  workflows: makeRegistry<WorkflowRegistration>(),
  /** How long a workflow's completed executions are kept, in milliseconds. */
  retentions: makeRegistry<number>(),
  singletons: makeRegistry<SingletonRegistration>(),
  deferredState: WorkflowEngine.makeDeferredState()
})

/**
 * The contents of the public, opaque `Registry`.
 *
 * @internal
 */
export type Registrations = ReturnType<typeof makeRegistrations>

/**
 * The bundled Worker and its Durable Objects initialize independently.
 *
 * @internal
 */
export const sharedRegistry = makeRegistrations()

// Defined here so that `CloudflareWorkflowEngine` can read it without importing
// `CloudflareCluster`, which imports the engine. `CloudflareCluster` re-exports
// it, so this class and the `Context` import must survive `stripInternal`.
export class ClusterRegistry extends Context.Service<ClusterRegistry, Registry>()(
  "@effect/platform-cloudflare/CloudflareCluster/ClusterRegistry"
) {}

// Only `makeRegistrations` creates a `Registry`.
const toRegistrations = (registry: Registry) => registry as Registrations

/** @internal */
export const registrations = Effect.map(ClusterRegistry, toRegistrations)

/**
 * The registrations a layer adds to. Isolated clusters provide their own; every
 * other layer uses the shared ones.
 *
 * @internal
 */
export const registrationsOrShared = Effect.map(
  Effect.serviceOption(ClusterRegistry),
  Option.match({ onNone: () => sharedRegistry, onSome: toRegistrations })
)
