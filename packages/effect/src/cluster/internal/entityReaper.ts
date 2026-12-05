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
    // Closed while no registered entity is resident, so an idle runner does not
    // wake every `currentResolution`
    const resident = Latch.makeUnsafe(false)

    const register = (options: {
      readonly maxIdleTime: number
      readonly servers: Map<EntityId, EntityState>
      readonly entities: ResourceMap<EntityAddress, EntityState, any>
    }) =>
      Effect.sync(() => {
        currentResolution = Math.max(Math.min(currentResolution, options.maxIdleTime), 5000)
        registered.push(options)
        if (options.servers.size > 0) {
          resident.openUnsafe()
        }
      })

    const entityResident = (): void => {
      resident.openUnsafe()
    }

    const clock = yield* Clock
    yield* Effect.gen(function*() {
      while (true) {
        while (!registered.some(({ servers }) => servers.size > 0)) {
          resident.closeUnsafe()
          yield* resident.await
        }
        yield* Effect.sleep(currentResolution)
        const now = clock.currentTimeMillisUnsafe()
        for (const { entities, maxIdleTime, servers } of registered) {
          for (const state of servers.values()) {
            if (!isIdle(state, now, maxIdleTime)) continue
            // Recheck when the entry is detached, as a request may have arrived since.
            yield* Effect.forkChild(
              entities.removeIgnore(
                state.address,
                (current) => current === state && isIdle(state, clock.currentTimeMillisUnsafe(), maxIdleTime)
              )
            )
          }
        }
      }
    }).pipe(
      Effect.forkScoped
    )

    return { register, entityResident } as const
  })
}) {
  static readonly layer: Layer.Layer<EntityReaper> = Layer.effect(this)(this.make)
}

const isIdle = (state: EntityState, now: number, maxIdleTime: number): boolean =>
  state.keepAliveRequestId === undefined && state.activeRequests.size === 0 &&
  now - state.lastActiveCheck >= maxIdleTime
