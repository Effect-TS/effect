import type { DurableObjectState } from "@cloudflare/workers-types"
import * as Programs from "@effect/platform-cloudflare/CloudflareDurableObjectPrograms"
import { DurableObject } from "cloudflare:workers"
import { Effect } from "effect"

export class HostQueue extends DurableObject<unknown> {
  readonly #runtime: Promise<Programs.ClusterDurableQueueProgram>
  #alarms = 0

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env)
    this.#runtime = ctx.blockConcurrencyWhile(() =>
      Programs.makeDurableQueueRuntime({ name: ctx.id.name }).pipe(
        Effect.provideService(Programs.Sql, ctx.storage),
        Effect.provideService(Programs.Alarms, ctx.storage),
        Effect.runPromise
      )
    )
  }

  async offer(id: string, value: string) {
    const runtime = await this.#runtime
    await Effect.runPromise(runtime.offer(id, value, 250))
  }

  async take() {
    const runtime = await this.#runtime
    const item = await Effect.runPromise(runtime.take("consumer", 3, 60_000))
    await Effect.runPromise(runtime.complete(item.id, "consumer"))
    return { item, alarms: this.#alarms }
  }

  override async alarm() {
    const runtime = await this.#runtime
    this.#alarms++
    await Effect.runPromise(runtime.alarm())
  }
}
