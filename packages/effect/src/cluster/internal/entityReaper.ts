import { Clock } from "../../Clock.ts"
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Latch from "../../Latch.ts"
import * as Layer from "../../Layer.ts"
import type { EntityAddress } from "../EntityAddress.ts"
import type { EntityId } from "../EntityId.ts"
import type { EntityState } from "./entityManager.ts"
import type { ResourceMap } from "./resourceMap.ts"

/**
 * @internal
 */
export class EntityReaper extends Context.Service<EntityReaper>()("effect/cluster/EntityReaper", {
  make: Effect.gen(function*() {
    let currentResolution = 30_000
    const registered: Array<{
      readonly maxIdleTime: number
      readonly servers: Map<EntityId, EntityState>
      readonly entities: ResourceMap<EntityAddress, EntityState, any>
    }> = []
    const latch = yield* Latch.make()

    const register = (options: {
      readonly maxIdleTime: number
      readonly servers: Map<EntityId, EntityState>
      readonly entities: ResourceMap<EntityAddress, EntityState, any>
    }) =>
      Effect.suspend(() => {
        currentResolution = Math.max(Math.min(currentResolution, options.maxIdleTime), 5000)
        registered.push(options)
        return latch.open
      })

    const clock = yield* Clock
    yield* Effect.gen(function*() {
      while (true) {
        yield* Effect.sleep(currentResolution)
        for (const { entities, maxIdleTime, servers } of registered) {
          const isIdle = (state: EntityState) =>
            state.keepAliveRequestId === undefined && state.activeRequests.size === 0 &&
            clock.currentTimeMillisUnsafe() - state.lastActiveCheck >= maxIdleTime
          for (const state of servers.values()) {
            if (!isIdle(state)) continue
            yield* Effect.forkChild(
              entities.removeIgnore(state.address, (current) => current === state && isIdle(state))
            )
          }
        }
      }
    }).pipe(
      latch.whenOpen,
      Effect.forkScoped
    )

    return { register } as const
  })
}) {
  static readonly layer: Layer.Layer<EntityReaper> = Layer.effect(this)(this.make)
}
