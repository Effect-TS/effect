import { induct, type Path, Term } from "#tla/induction"
import { Evaluator, type Sources } from "#tla/symbolic"
import { fiberRuntime } from "./all.runtime.ts"

// Startup lemma shared by both revisions. The first observer delivers a
// failure *inside* the second fork. The second worker has already started,
// but its handle has not returned. Neither continuation is allowed to
// publish before that worker acknowledges its interruption.
export function startup(sources: Sources, effect: string) {
  return induct((path: Path) => {
    const capacity = new Term("capacity")
    path.assume(2, capacity)
    let first: ((exit: unknown) => void) | undefined
    let second: ((exit: unknown) => void) | undefined
    let started = 0
    let requested = 0
    let publications = 0
    let pending = 0
    const parent = { id: Symbol() }
    const input = [{}, {}]
    const failure = { _tag: "Failure", cause: { reasons: [{ _tag: "Fail", error: 1 }] } }
    const fork = (child: unknown) => {
      path.check("no admission after failure", child === input[started])
      const index = started++
      pending++
      if (index === 1) {
        path.check("first observer installed", !!first)
        pending--
        first!(failure)
      }
      return {
        addObserver(observer: (exit: unknown) => void) {
          if (index === 0) first = observer
          else second = observer
        },
        interruptUnsafe(id: unknown) {
          path.check("interrupt only live sibling", index === 1 && id === parent.id)
          requested++
        }
      }
    }
    const runtime = fiberRuntime(effect, path, parent, fork)
    const vm = new Evaluator(sources, {
      path,
      runtime,
      globals: {
        undefined,
        globalThis: { Array },
        Array,
        Set,
        Reflect,
        Symbol,
        Math: { max: (a: number, b: Term) => path.le(a, b) ? b : a },
        Object
      },
      read: (obj, k) => obj[k],
      write: (obj, k, v) => {
        obj[k] = v
      },
      loop(node) {
        path.step("head", node.getStart())
      }
    })
    const root = effect.slice(0, -"internal/effect.ts".length)
    const program = vm.exported(root + "Effect.ts", "all")(input, { concurrency: capacity })
    const core = (name: string) => vm.load(root + "internal/core.ts", name)
    const run = program[core("evaluate")]({})
    const asyncEffect = run[core("args")]
    asyncEffect.register((exit: unknown) => {
      path.check("join in-flight fork", pending === 0)
      path.check("publish first failure once", exit === failure && publications++ === 0)
    })
    path.check("interrupt in-flight fork", requested === 1 && !!second && publications === 0)
    pending--
    second!({ _tag: "Failure", cause: { reasons: [{ _tag: "Interrupt" }] } })
    path.check("settle after acknowledgement", publications === 1)
  })
}
