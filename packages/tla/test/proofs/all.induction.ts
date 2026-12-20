import { analyze, type Client, type Library, publicModule } from "#tla/contracts"
import type * as Effect from "effect/Effect"
import { type Child, type Event, type Input, type Invocation, type Options, specification } from "./all.contract.ts"

export type All = (input: Input, options?: Options) => Child
export type Api = Pick<typeof Effect, "isEffect" | "runPromiseExit"> & { readonly all: All }

export const client: Client<Api, Invocation, Child, Event, typeof specification.inputs[number]> = {
  input(domain, shape) {
    return {
      input: domain.collection<Input>(shape),
      options: domain.oneOf(true, false) ? undefined : {
        ...domain.optional(
          "concurrency",
          () =>
            domain.oneOf<Options["concurrency"]>(
              undefined,
              "unbounded",
              domain.integer("capacity"),
              domain.opaque<number>("other numbers")
            )
        ),
        ...domain.optional("discard", () => domain.oneOf(undefined, false, true)),
        ...domain.optional("mode", () => domain.oneOf<Options["mode"]>(undefined, "default", "result"))
      },
      interruptible: domain.oneOf(true, false)
    }
  },
  invoke: (api, call) => call.options === undefined ? api.all(call.input) : api.all(call.input, call.options),
  execute: (api, program, call, emit) =>
    api.runPromiseExit(program, { uninterruptible: !call.interruptible }).then((exit) =>
      emit({ type: "publish", exit })
    )
}

export const checkout = publicModule<Api>(import.meta.resolve("effect/Effect"))
export const proveAll = (library: Library<Api> = checkout) => analyze(library, client, specification)

if (import.meta.main) {
  const report = await proveAll()
  console.log(JSON.stringify(report, null, 2))
  if (report.status !== "proved") process.exitCode = 1
}
