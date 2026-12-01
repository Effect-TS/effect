import { TaggedClass } from "../../Data.ts"

// Here rather than in `Command.ts`, which re-exports it, so `devOn.ts` can
// import it without a cycle through `commandRun.ts` and `kernel.ts`.
export class InterruptedByRemount extends TaggedClass("InterruptedByRemount")<{
  readonly message: string
  /** The path of the instance that unmounted. */
  readonly path: string
  /** The path of the instance mounted in its place. It differs from `path` when the child moved into or out of a slot. */
  readonly remountedAt: string
  /** The stopped runs, each with the path of the instance that issued it. */
  readonly commands: ReadonlyArray<{ readonly path: string; readonly command: string }>
}> {}
