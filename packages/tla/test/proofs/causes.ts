import { add, induct, type Path, Term } from "#tla/induction"
import { type Env, Evaluator, type Sources } from "#tla/symbolic"
import ts from "@typescript/typescript6"
import { fiberRuntime } from "./all.runtime.ts"

const core = "node_modules/effect/src/internal/core.ts"
const kinds = ["Fail", "Done", "Die", "Interrupt"] as const
type Kind = typeof kinds[number]
type Reason = {
  _tag: "Fail" | "Die" | "Interrupt"
  error?: unknown
  defect?: unknown
  fiberId?: unknown
  annotations: Map<string, unknown>
  "~effect/Equal"?: (other: Reason) => boolean
}

// Model the equality relation on inputs independently of object identity.
// Equal leaves always have the same hash. Unequal leaves may collide.
export function reason(kind: Kind, value: unknown, hash = 1): Reason {
  const data = kind === "Done" ? { "~effect/Cause/Done": "~effect/Cause/Done", value } : value
  const tag = kind === "Done" ? "Fail" : kind
  const field = tag === "Fail" ? "error" : tag === "Die" ? "defect" : "fiberId"
  const leaf = {
    _tag: tag,
    [field]: data,
    annotations: new Map(),
    "~effect/Hash": () => hash,
    "~effect/Equal": (other: Reason) => other._tag === tag && other[field] === data
  }
  return leaf
}

// Specification for a single position in the output of causeElectDefects.
function elected(actual: Reason, input: Reason, hasDefect: boolean) {
  if (
    !hasDefect || input._tag !== "Fail" ||
    (typeof input.error === "object" && input.error !== null && "~effect/Cause/Done" in input.error)
  ) {
    return actual === input
  }
  return actual?._tag === "Die" && actual.defect === input.error && actual.annotations === input.annotations
}

export function retained(actual: Array<Reason>, prior: Array<Reason>, late: Array<Reason> = []) {
  const extra = late.filter((r) => r._tag !== "Interrupt")
  if (!extra.length) return actual.length === prior.length && prior.every((r, i) => actual[i] === r)
  const input = prior.length === 0 ?
    extra :
    [...prior, ...extra].filter((r, i, all) =>
      !all.slice(0, i).some((prev) => prev === r || prev["~effect/Equal"]?.(r))
    )
  const elect = input.some((r) => r._tag === "Die")
  return actual.length === input.length && input.every((r, i) => elected(actual[i], r, elect))
}

function machine(
  sources: Sources,
  effect: string,
  p: Path,
  loop: (node: ts.IterationStatement, env: Env) => void,
  read: (obj: any, k: any) => any = (obj, k) => obj[k]
) {
  return new Evaluator(sources, {
    path: p,
    runtime: fiberRuntime(effect, p, {}, () => {
      throw new Error("Unexpected fork during cause proof")
    }),
    globals: {
      undefined,
      Array,
      Map,
      Set,
      WeakMap,
      WeakSet,
      ArrayBuffer,
      Date,
      RegExp,
      Object,
      Symbol,
      Reflect,
      Math,
      globalThis: { Array }
    },
    loop,
    read,
    write(obj, key, value) {
      obj[key] = value
    }
  })
}

// Induct over the concatenation, allowing duplicates in either operand.
// The prefix invariant is one ordered output entry per equality class and
// the same members grouped by hash. Only the selected bucket can change.
function dedupe(sources: Sources, effect: string, p: Path) {
  const size = new Term("reasonCount")
  const i = new Term("reasonIndex")
  p.assume(0, i)
  p.assume(i, size)
  const kind = p.choose("reason kind", kinds)
  const current = reason(kind, "current")
  const mode = p.le(1, i) ? p.choose("bucket", ["new", "collision", "equal"] as const) : "new"
  const existing = mode === "equal" ? { ...current } : reason(kind, "other")
  const left: Array<Reason> = []
  const right: Array<Reason> = []
  const hasOther = p.le(mode === "new" ? 1 : 2, i)
  const untouched = [reason("Interrupt", "unrelated", 2)]
  let joined = false
  let selected: Array<Reason> | undefined
  let entered = false
  let visited = false
  let prefix: Array<Reason> = []
  const vm = machine(sources, effect, p, (node, env) => {
    if (node.getSourceFile().fileName !== core || !ts.isForOfStatement(node)) return
    const buckets: Map<number, Array<Reason>> = env.read("buckets")
    const out: Array<Reason> = env.read("out")
    if (!entered) {
      p.check("empty dedupe base", !out.length && !buckets.size)
      entered = true
      prefix = out
      if (hasOther) {
        buckets.set(2, untouched)
        out.push(untouched[0])
      }
      if (mode !== "new") {
        selected = [existing]
        buckets.set(1, selected)
        out.push(existing)
      }
      return
    }
    const bucket = buckets.get(1)
    const appended = mode !== "equal"
    p.check(
      "update selected bucket",
      joined && visited && buckets.size === (hasOther ? 2 : 1) &&
        (!hasOther || buckets.get(2) === untouched) && !!bucket &&
        bucket.length === (mode === "collision" ? 2 : 1) &&
        (mode === "new" || bucket[0] === existing) && (!appended || bucket.at(-1) === current)
    )
    const before = [...(hasOther ? untouched : []), ...(mode === "new" ? [] : [existing])]
    p.check(
      "retain ordered prefix",
      prefix === out && out.length === before.length + Number(appended) &&
        before.every((r, j) => out[j] === r) && (!appended || out.at(-1) === current)
    )
    p.prove("cause scan decreases", add(i, 1), size)
    p.cut()
  }, (obj, k) => {
    if (obj === prefix || obj === selected) {
      if (k === "push") return obj.push
      if (obj === selected && k === "some") {
        return (predicate: (r: Reason) => boolean) => {
          vm.requireUnaryArrow(predicate)
          return predicate(existing)
        }
      }
      return p.fail("unsupported prefix access")
    }
    if (obj !== left || k !== "concat") return obj[k]
    return (other: unknown) => {
      p.check("scan both causes in order", !joined && other === right)
      joined = true
      return {
        [Symbol.iterator]: () => ({
          next() {
            if (p.le(size, i)) return { done: true }
            visited = true
            return { done: false, value: current }
          }
        })
      }
    }
  })
  const out = vm.load(core, "dedupeReasons")(left, right)
  p.equal("all reasons visited", i, size)
  p.check("return accumulated reasons", joined && entered && out === prefix)
}

// At the loop head no earlier reason is a typed failure. Check the first
// match, the next iteration and exhaustion for an arbitrary prefix length.
function firstError(sources: Sources, effect: string, p: Path) {
  const n = new Term("causeLength")
  const i = new Term("cursor")
  p.assume(0, i)
  p.assume(i, n)
  const reasons: Array<Reason> = []
  const input = { reasons }
  const current = reason(p.choose("current kind", kinds), {})
  let entered = false
  const vm = machine(sources, effect, p, (node, env) => {
    if (!ts.isForStatement(node) || node.getSourceFile().fileName !== effect) throw new Error("Unexpected scan")
    if (!entered) {
      p.equal("error scan base", env.read("i"), 0)
      entered = true
      env.write("i", i)
      return
    }
    p.check("only skip non-failures", current._tag !== "Fail")
    p.equal("advance error scan", env.read("i"), add(i, 1))
    p.prove("error scan decreases", add(i, 1), n)
    p.cut()
  }, (obj, key) => {
    if (obj !== reasons) return obj[key]
    if (key === "length") return n
    p.equal("inspect current reason", key, i)
    p.prove("read within cause", add(i, 1), n)
    return current
  })
  const result = vm.load(effect, "findError")(input)
  p.check(
    "first typed error",
    entered && (p.le(n, i)
      ? result._tag === "Failure" && result.failure === input
      : current._tag === "Fail" && result._tag === "Success" && result.success === current.error)
  )
}

// Instantiate the exit invariant of dedupeReasons inside causeCombine.
// Reusing the left cause is safe only for an identical ordered sequence.
// When lengths agree, every checks an arbitrary position or a mismatch witness.
function combine(sources: Sources, effect: string, p: Path) {
  const n = new Term("priorLength")
  const m = new Term("extraLength")
  const count = new Term("uniqueLength")
  const i = new Term("position")
  p.assume(0, n)
  p.assume(0, m)
  p.assume(1, count)
  const left: Array<Reason> = []
  const right: Array<Reason> = []
  const member = reason("Fail", {})
  let output: Array<Reason> | undefined
  let joined = false
  let same = false
  let comparing = false
  const vm = machine(sources, effect, p, (node, env) => {
    p.check(
      "instantiate dedupe exit",
      joined && !output && ts.isForOfStatement(node) &&
        node.getSourceFile().fileName === core && env.read("self") === left && env.read("that") === right
    )
    output = env.read("out")
  }, (obj, key) => {
    if (obj === left && key === "concat") {
      return (that: unknown) => {
        p.check("combine ordered operands", that === right)
        joined = true
        // The loop step and exhaustion are checked independently in dedupe.
        return []
      }
    }
    if (obj === left && comparing) {
      p.equal("compare same position", key, i)
      return same ? member : reason("Fail", {})
    }
    if (obj === left || obj === right || (output && obj === output)) {
      if (key === "length") return obj === left ? n : obj === right ? m : count
      if (obj === output && key === "every") {
        return (predicate: (r: Reason, index: Term) => boolean) => {
          p.equal("compare equal lengths", n, count)
          p.assume(0, i)
          p.assume(add(i, 1), count)
          same = p.choose("all identical or mismatch", [true, false])
          comparing = true
          const answer = predicate(member, i)
          comparing = false
          p.check("reuse exactly identical members", answer === same)
          return answer
        }
      }
      return p.fail("unsupported combine access")
    }
    return obj[key]
  })
  const result = vm.load(core, "causeCombine")({ reasons: left }, { reasons: right })
  if (p.le(n, 0)) p.check("empty prior", result.reasons === right)
  else if (p.le(m, 0)) p.check("empty extra", result.reasons === left)
  else {
    p.check("use deduplicated reasons", !!output && result.reasons === (same ? left : output))
    if (same) p.equal("preserve reason count", count, n)
  }
}

// An elected defect may inherit annotations already associated with the
// same object. The incoming map wins on overlapping keys.
function annotations(sources: Sources, effect: string, p: Path) {
  const vm = machine(sources, effect, p, () => p.fail("unexpected annotation loop"))
  const value = p.choose("error payload", [{}, null, "primitive"])
  const input = reason("Fail", value)
  const cached = p.choose("previous annotations", [true, false]) && value !== null && typeof value === "object"
  if (cached) vm.load(core, "annotationsMap").set(value, new Map([["old", 1], ["shared", 1]]))
  if (p.choose("annotated", [true, false])) input.annotations = new Map([["shared", 2], ["new", 2]])
  const result = vm.load(effect, "causeElectDefects")({ reasons: [input, reason("Die", {})] }).reasons[0]
  const expected = new Map(input.annotations)
  if (cached && expected.size) expected.set("old", 1)
  p.check(
    "preserve defect annotations",
    result._tag === "Die" && result.defect === value &&
      result.annotations.size === expected.size && [...expected].every(([key, v]) => result.annotations.get(key) === v)
  )
}

export function causeInduction(sources: Sources, effect: string) {
  return [
    ...induct((p) => dedupe(sources, effect, p)),
    ...induct((p) => firstError(sources, effect, p)),
    ...induct((p) => combine(sources, effect, p)),
    ...induct((p) => annotations(sources, effect, p)),
    ...induct((p) => composite(sources, effect, p))
  ]
}

// For pointwise map/filter and existential tag tests the support is the
// subset of reason kinds present, including the empty subset. Check each
// representative by identity. Order-sensitive scans have separate inductions.
const supports = Array.from({ length: 1 << kinds.length }, (_, mask) => kinds.filter((_, i) => (mask & (1 << i)) !== 0))

function composite(sources: Sources, effect: string, p: Path) {
  const members = p.choose("incoming support", supports)
  const phase = p.choose("cause phase", ["result", "initial", "cancelled", "failed"] as const)
  const previous = phase === "failed" ? p.choose("prior support", supports) : []
  const prior = previous.map((kind) => reason(kind, {}))
  const incoming = members.map((kind) => {
    const index = previous.indexOf(kind)
    // An equal leaf may be a different object. Keep the earlier one.
    if (kind !== "Interrupt" && index >= 0 && p.choose("already retained", [true, false])) return { ...prior[index] }
    return reason(kind, {})
  })
  if (
    phase === "result" && members.includes("Fail") && members.includes("Done") && p.choose("Done first", [false, true])
  ) incoming.reverse()
  // Each array represents an ordered sequence with these member classes.
  // Its length is independent of the number of representatives. No indexing,
  // slicing or reordering is available outside the separately proved scans.
  const lengths = new Map<Array<Reason>, Term>()
  const sequence = (members: Array<Reason>) => {
    const length = new Term("members" + lengths.size)
    lengths.set(members, length)
    p.assume(members.length, length)
    if (!members.length) p.assume(length, 0)
    return members
  }
  sequence(incoming)
  sequence(prior)
  let filtered: Array<Reason> | undefined
  let joined: Array<Reason> | undefined
  const first = incoming.find((r) => r._tag === "Fail")
  let cursor: Term | undefined
  let comparison: Term | undefined
  const vm = machine(sources, effect, p, (node, env) => {
    if (ts.isForStatement(node) && node.getSourceFile().fileName === effect) {
      if (phase !== "result" && env.owner("items")) return
      // Apply firstError at the first match or at exhaustion.
      p.check("scan original cause", env.read("self").reasons === incoming)
      cursor = new Term("firstMatch")
      p.assume(0, cursor)
      if (first) p.assume(add(cursor, 1), lengths.get(incoming)!)
      env.write("i", first ? cursor : lengths.get(incoming)!)
      return
    }
    if (ts.isForOfStatement(node) && node.getSourceFile().fileName === core) {
      // Apply the ordered first-occurrence invariant proved by dedupe.
      p.check("aggregate filtered operands", !!joined && env.read("self") === prior && env.read("that") === filtered)
      env.write("out", joined)
      return
    }
    if (node.getSourceFile().fileName.endsWith("/Hash.ts")) return
    if (!ts.isWhileStatement(node) || node.getSourceFile().fileName !== effect) {
      return p.fail("unexpected cause loop " + node.getSourceFile().fileName + node.getText().slice(0, 80))
    }
    const initial = phase === "failed" ? failure(prior) : phase === "cancelled" ? success(undefined) : undefined
    env.write("terminal", initial)
    env.read("record")({}, exit, 0)
    const terminal = env.read("terminal")
    const extra = incoming.filter((r) => r._tag !== "Interrupt")
    if (!initial) p.check("preserve first composite cause", terminal === exit)
    else if (!extra.length) p.check("ignore late interruptions", terminal === initial)
    else if (phase === "cancelled") {
      p.check(
        "retain non-interrupt reasons after cancellation",
        terminal?._tag === "Failure" &&
          terminal.cause.reasons.length === extra.length && extra.every((r, i) => terminal.cause.reasons[i] === r)
      )
    } else {
      p.check(
        "combine composite causes",
        terminal?._tag === "Failure" && retained(terminal.cause.reasons, prior, incoming)
      )
    }
    p.cut()
  }, (obj, key) => {
    if (!lengths.has(obj)) return obj[key]
    const members: Array<Reason> = obj
    if (key === "length") return lengths.get(members)
    if (members === incoming && cursor && key instanceof Term) {
      p.equal("select first match", key, cursor)
      p.check("found typed reason", !!first)
      return first
    }
    if (key === "some" || key === "filter" || key === "map") {
      return (fn: (r: Reason) => any) => {
        vm.requireUnaryArrow(fn)
        if (key === "some") return members.some(fn)
        if (key === "filter") {
          p.check("filter incoming cause", members === incoming)
          filtered = sequence(members.filter(fn))
          return filtered
        }
        return sequence(members.map(fn))
      }
    }
    if (members === prior && key === "concat") {
      return (extra: Array<Reason>) => {
        p.check("append filtered reasons", extra === filtered)
        const fresh = extra.filter((r) => !prior.some((old) => old["~effect/Equal"]!(r)))
        joined = sequence([...prior, ...fresh])
        return []
      }
    }
    if (members === prior && key instanceof Term && comparison) {
      p.equal("compare prior position", key, comparison)
      return prior[0]
    }
    if (members === joined && key === "every") {
      return (predicate: (r: Reason, index: Term) => boolean) => {
        comparison = new Term("comparedPosition")
        p.assume(0, comparison)
        p.assume(add(comparison, 1), lengths.get(prior)!)
        // A fresh member witnesses a mismatch. If none is fresh, the
        // identical sequence and the deduplicated sequence agree pointwise.
        const identical = members.length === prior.length
        const answer = predicate(identical ? prior[0] : members.at(-1)!, comparison)
        p.check("compare retained causes", answer === identical)
        return answer
      }
    }
    return p.fail("unsupported reason sequence access")
  })
  const success = vm.load(core, "exitSucceed")
  const failure = (reasons: Array<Reason>) => vm.load(core, "exitFailCause")(vm.load(core, "causeFromReasons")(reasons))
  const exit = failure(incoming)
  if (phase === "result") {
    const result = vm.load(effect, "result")
    const hasDefect = incoming.some((r) => r._tag === "Die")
    for (const actual of [result(exit), result({})[vm.load(core, "contE")](exit.cause, { succeedWith: success })]) {
      if (first && !hasDefect) {
        p.check(
          "recover first typed error",
          actual._tag === "Success" && actual.value._tag === "Failure" &&
            actual.value.failure === first.error
        )
      } else {
        p.check(
          "propagate unrecoverable cause",
          actual._tag === "Failure" &&
            actual.cause.reasons.length === incoming.length &&
            incoming.every((r, i) => elected(actual.cause.reasons[i], r, hasDefect))
        )
      }
    }
    return
  }
  // Enter the real pump and invoke its captured record closure at the
  // first loop head, before creating a worker.
  const start = vm.load(effect, "forEachConcurrent")({ f: (a: unknown) => a }, [{}], { concurrency: 2 })
  start.register(() => p.fail("unexpected publication"))
  p.fail("missing record closure")
}
