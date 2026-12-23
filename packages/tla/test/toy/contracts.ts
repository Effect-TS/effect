import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Sources } from "../../src/compiler/evaluator.ts"
import * as S from "../../src/compiler/schema.ts"
import * as T from "../../src/compiler/term.ts"
import { type Client, main } from "../../src/contracts.ts"

const file = fileURLToPath(new URL("./program.ts", import.meta.url))
const stacks = new WeakMap<object, Array<unknown>>()

export const client: Client = {
  directory: fileURLToPath(new URL(".", import.meta.url)),
  facts: ["NoFields"],
  opaque: ["Front", "Last"],
  world: (contract) => ({
    sources: new Sources({ get: (f: string) => readFileSync(f, "utf8") }),
    root: fileURLToPath(new URL("../../../..", import.meta.url)),
    globals: { undefined },
    ...(contract ? { contract } : {}),
    // The program state is one array of unknown length.
    state: (run) => {
      const stack = run.array("stack", S.object({}))
      stacks.set(run, stack)
      return {
        roots: [stack],
        generalize: () => run.refreshArray(stack),
        view: () => T.rec([["stack", run.print(stack)]])
      }
    },
    keys: (o) => Object.keys(o),
    loop: () => ({ kind: "generalize", bindings: {} })
  }),
  constructors: [
    {
      name: "packages/tla/test/toy/program#pair",
      as: "pair",
      contract: "PairContract",
      enter: (run) => ({
        fn: run.load(file, "pair"),
        self: undefined,
        args: [run.unknown("a", S.payload), run.unknown("b", S.payload)]
      })
    }
  ],
  contracts: [
    {
      title: "drain",
      name: "packages/tla/test/toy/program#drain",
      enter: (run) => ({
        fn: run.load(file, "drain"),
        self: undefined,
        args: [stacks.get(run), run.unknown("keep", S.callback(S.boolean))]
      }),
      module: "Toy",
      operator: "Drain"
    },
    {
      title: "pair",
      name: "packages/tla/test/toy/program#pair",
      enter: (run) => ({
        fn: run.load(file, "pair"),
        self: undefined,
        args: [run.unknown("a", S.payload), run.unknown("b", S.payload)]
      }),
      module: "Toy",
      operator: "Pair",
      of: "pair"
    },
    {
      title: "twice",
      name: "packages/tla/test/toy/program#twice",
      enter: (run) => ({ fn: run.load(file, "twice"), self: undefined, args: [run.unknown("x", S.payload)] }),
      module: "Toy",
      operator: "Twice"
    }
  ]
}

if (import.meta.main) await main(client)
