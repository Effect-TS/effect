// A finite language of real Effect programs. Each leaf and constructor costs
// one node. A forest shares a budget across all of its workers.
export const deferred = ["await", "resolve", "reject", "wait"] as const
const core = ["succeed", "fail", "die", "interrupt", ...deferred, "yield"] as const
const resources = ["read", "write", "take", "offer", "acquire", "release", "listen", "open"] as const
export const atoms = [...core, ...resources] as const
const unary = ["suspend", "uninterruptible", "onInterrupt", "ensuring"] as const

export type Atom = typeof atoms[number]
export type Program = Atom | readonly [typeof unary[number], Program] | readonly ["then", Program, Program]

export function* programs(atoms: ReadonlyArray<Atom>, size: number, workers: number) {
  const trees: Array<Array<Program>> = [[], [...atoms]]
  function* forest(size: number, count: number): Generator<Array<Program>> {
    if (count === 1) {
      for (const tree of trees[size]) yield [tree]
      return
    }
    for (let i = 1; i <= size - count + 1; i++) {
      for (const head of trees[i]) {
        for (const tail of forest(size - i, count - 1)) yield [head, ...tail]
      }
    }
  }
  for (let nodes = 2; nodes < size; nodes++) {
    const next: Array<Program> = []
    for (const op of unary) for (const child of trees[nodes - 1]) next.push([op, child])
    for (let i = 1; i < nodes - 1; i++) {
      for (const left of trees[i]) for (const right of trees[nodes - i - 1]) next.push(["then", left, right])
    }
    trees.push(next)
  }
  for (let count = 2; count <= Math.min(workers, size); count++) yield* forest(size, count)
}
