// The effects of the package that are made with Effectable: each brings its own
// evaluate. What users make is not here: it is the step Outside in Effect.tla.
import type { Run } from "../../src/compiler/run.ts"
import * as S from "../../src/compiler/schema.ts"
import type { Contract } from "../../src/contracts.ts"
import { files, schemas } from "./fiber.ts"

const effect = (run: Run) => schemas(run.load(files.core, "Yield")).effect
const gives = (run: Run) => S.fn(S.event(effect(run)))

const any = (run: Run, hint: string) => run.unknown(hint, S.payload)

const custom = (
  title: string,
  operator: string,
  file: string,
  path: string,
  self: (run: Run) => Record<string, S.Schema>,
  captured: (run: Run) => Record<string, unknown> = () => ({})
): Contract => ({
  title,
  name: file + "#" + path,
  enter: (run) => ({
    fn: run.closure(fileOf(file), path, captured(run)),
    self: run.unknown("self", S.object(self(run))),
    args: [run.state.roots[0]]
  }),
  module: "Custom",
  operator
})
const fileOf = (module: string) =>
  Object.values(files).find((f) => f.endsWith(module.replace(/^effect/, "src") + ".ts"))!

export const customEffects: ReadonlyArray<Contract> = [
  custom(
    "an Effectable class",
    "RunsItsEffect",
    "effect/Effectable",
    "proto.evaluate",
    (run) => ({ asEffect: gives(run) })
  ),
  custom("a service", "SucceedsWithService", "effect/Context", "ServiceProto.evaluate", () => ({})),
  custom("a Config", "Parses", "effect/Config", "Proto.evaluate", (run) => ({ parse: gives(run) })),
  custom("a Prompt", "RunsPrompt", "effect/cli/Prompt", "proto.evaluate", () => ({}), (run) => ({
    run: run.unknown("run", gives(run))
  })),
  custom(
    "a cli command",
    "RunsService",
    "effect/cli/internal/command",
    "Proto.evaluate",
    (run) => ({ service: effect(run) })
  ),
  custom("a child process", "Spawns", "effect/process/ChildProcess", "Proto.evaluate", () => ({}), (run) => ({
    ChildProcessSpawner: run.unknown("ChildProcessSpawner", S.object({}))
  })),
  custom("a sql statement", "Executes", "effect/sql/Statement", "StatementProto.evaluate", (run) => ({
    spanAttributes: S.payload,
    transformRows: S.payload,
    withConnectionSpan: gives(run)
  }), (run) => ({
    SpanNameGenerator: any(run, "SpanNameGenerator"),
    Clock: any(run, "Clock"),
    TracerTimingEnabled: any(run, "TracerTimingEnabled"),
    // Making a span reads the fiber and leaves it as it is.
    internalEffect: { makeSpanUnsafe: run.unknown("makeSpanUnsafe", S.fn(S.rely("Unchanged", S.payload, true))) }
  })),
  custom(
    "a workflow activity",
    "RunsActivity",
    "effect/workflow/internal/activity",
    "make.self.evaluate",
    () => ({}),
    (run) => ({
      execute: run.unknown("execute", effect(run))
    })
  ),
  {
    title: "a function made with fnUntraced",
    name: "effect/internal/effect#fnUntraced.fn.fn1",
    enter: (run) => ({
      fn: run.closure(files.runtime, "fnUntraced.fn.fn1", { body: run.unknown("body", S.fn(S.event(S.payload))) }),
      self: run.unknown("self", S.payload),
      args: [run.unknown("x", S.payload)]
    }),
    module: "Custom",
    operator: "MakesGenerator"
  }
]
