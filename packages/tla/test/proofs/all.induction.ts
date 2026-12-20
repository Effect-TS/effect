import { prove } from "#tla"
import { add, induct, type Integer, type Path, residual, show, Term } from "#tla/induction"
import { type Env, Evaluator, Opaque, Sources } from "#tla/symbolic"
import ts from "@typescript/typescript6"
import { mkdirSync, writeFileSync } from "node:fs"
import { fiberRuntime } from "./all.runtime.ts"
import { causeInduction, reason, retained } from "./causes.ts"
import { startup } from "./reentrant.ts"
import { files } from "./sources.ts"

const root = "node_modules/effect/src/"
export const implementation = root + "internal/effect.ts"
const core = root + "internal/core.ts"
const n = new Term("length")
const limit = new Term("capacity")
type Value = any
type Item = { payload: Opaque; index: Integer; outcome: "success" | "failure" | "pending" }
type Sequence = { length: Integer; at: (index: Integer) => Value }
const parent = { id: Symbol("parent") }

// A write is a linear obligation created by one successful exit. Payloads
// carry their originating position, even if observers finish out of order.
function obligation(sources: Sources, p: Path) {
  p.assume(0, n)
  p.assume(2, limit)
  const discard = p.choose("discard", [false, true])
  const result = p.choose("result", [false, true])
  const kind = p.choose("input", ["array", "iterator", "record"] as const)
  const low = new Term("low")
  const concurrency = p.choose("limit", [limit, low, "unbounded", undefined] as const)
  if (concurrency === low) p.assume(low, 1)
  const sequential = concurrency === low || concurrency === undefined
  // In the integer fragment n + 2 is strictly above every feasible
  // occupancy and distinct from the sequential sentinel, even at n = 0.
  const bound = concurrency === "unbounded" ? add(n, 2) : sequential ? 1 : limit
  const arrays = new Map<Value, Sequence>()
  const sequence = (length: Integer, at: Sequence["at"]) => {
    const array: Array<Value> = []
    arrays.set(array, { length, at })
    return array
  }
  let next: Integer = 0
  let item: Item | undefined
  let owed: Value
  let failed: Value
  let output: Value
  let reconstructed: Value
  let admitted: Integer = 0
  let written: Integer = 0
  let position: Integer = 0

  const record = {}
  let key = new Opaque("record key")
  let inherited = false
  let keyIndex: Integer | undefined
  let keyList: Value
  let cursor: Integer = 0

  const symbols = new Term("symbols")
  const symbolIndex = new Term("symbolIndex")
  const strings = new Term("strings")
  const sym = Symbol("own")
  let enumerated = false
  let pushed = false
  const fields = (i: Integer) => {
    p.equal("input position", i, next)
    if (item && pumping && pumping.read("effect") !== undefined) return item
    p.check("admission stops at terminal", !failed && !cancelled)
    p.equal("start next input", i, admitted)
    p.prove("valid input", add(i, 1), n)
    const outcome = p.choose("input exit", ["success", "failure", "pending"] as const)
    item = { index: i, outcome, payload: new Opaque("payload") }
    if (outcome === "pending") return item
    admitted = add(admitted, 1)
    const exit = outcome === "success" ? success(item.payload) : failure(item.payload)
    if (outcome === "failure" && (!result || exit.cause.reasons[0]?._tag !== "Fail")) failed = exit
    else if (!discard) owed = item.payload
    return exit
  }
  // Count calls, including the call that discovers exhaustion. The
  // iterator owns this cursor. The induction index never drives next().
  let advances: Integer = 0
  let iteratorState: Value
  const iterator = {
    next() {
      const at = advances
      advances = add(advances, 1)
      p.step("store", this, "advances", advances)
      return iteratorState = p.le(n, at) ? { done: true } : {
        done: false,
        get value() {
          return fields(at)
        }
      }
    }
  }
  const iterable = { [Symbol.iterator]: () => iterator }
  const input = kind === "record" ? record : kind === "array" ? sequence(n, fields) : iterable
  const primitive = (name: string) => vm.load(core, name)
  const success = (value: Value) => primitive("exitSucceed")(value)
  const failure = (value: Value) => {
    const kind = p.choose("failure kind", ["Fail", "Die", "Interrupt", "empty"] as const)
    return primitive("exitFailCause")({ reasons: kind === "empty" ? [] : [reason(kind, value)] })
  }
  const previous = () => primitive("exitFailCause")({ reasons: [reason(result ? "Die" : "Fail", "previous")] })
  let late: Value
  const cont = () => primitive("contA")
  const args = () => primitive("args")
  const evaluate = () => primitive("evaluate")
  const frame = { succeedWith: success, _stack: [] as Array<Value> }
  const mapped = (effect: Value, bad: boolean) => {
    const payload = item!.payload
    const exit = bad ? failure(payload) : success(payload)
    if (!result) {
      p.check("unchanged effect", effect === item)
      return exit
    }
    p.check("result input", effect[args()] === item)
    if (!bad) return effect[cont()](payload, frame)
    const converted = effect[primitive("contE")](exit.cause, frame)
    p.check(
      "result recovery",
      exit.cause.reasons[0]?._tag === "Fail"
        ? converted._tag === "Success" && converted.value._tag === "Failure" && converted.value.failure === payload
        : converted._tag === "Failure" && converted.cause === exit.cause
    )
    return converted
  }
  const settle = (exit: Value, child: Item) => {
    if (failed || cancelled) {
      if (exit._tag === "Failure" && exit.cause.reasons.some((r: Value) => r._tag !== "Interrupt")) {
        if (failed) late = exit.cause.reasons
        else failed = exit
      }
      return
    }
    if (exit._tag === "Failure") {
      const leaf = exit.cause.reasons[0]
      p.check(
        "failure payload",
        !leaf || leaf._tag === "Interrupt" ||
          (leaf._tag === "Die" ? leaf.defect === child.payload : !result && leaf.error === child.payload)
      )
      failed = exit
    } else {
      let value = exit.value
      if (result) {
        p.check("Result variant", value._tag === (child.outcome === "failure" ? "Failure" : "Success"))
        value = value._tag === "Failure" ? value.failure : value.success
      }
      p.check("success payload", value === child.payload)
      if (!discard) owed = child.payload
    }
  }
  const write = (target: Value, i: Integer, value: Value) => {
    if (result) {
      p.check("result variant", value._tag === (item!.outcome === "failure" ? "Failure" : "Success"))
      value = value._tag === "Failure" ? value.failure : value.success
    }
    p.check("single ordered write", !!owed && owed === value && target === output)
    p.equal("result index", i, item!.index)
    written = add(written, 1)
    owed = undefined
  }

  let live: Integer = 0
  let pumping: Env | undefined
  let head: Integer | undefined
  let registered = false
  let cancelled = false
  let resumed = false
  let closing = false
  let joining: Value
  let worker: Value
  let observer: Value
  let resumeExit: Value
  const checkTerminal = (env: Env) => {
    const terminal = env.read("terminal")
    p.check(
      "terminal exit",
      failed
        ? terminal?._tag === "Failure" && retained(terminal.cause.reasons, failed.cause.reasons, late)
        : cancelled
        ? terminal?._tag === "Success"
        : terminal === undefined
    )
    p.check("result delivered", !owed)
    env.expect("cleanup continuation", "resume", cancelled ? cleanup : resume)
    env.expect("interruption phase", "interrupting", closing)
  }
  const complete = (exit: Value, cleanupOnly: boolean) => {
    p.equal("join before publication", live, 0)
    p.check("single publication", !resumed && cleanupOnly === cancelled)
    p.check(
      "publish failure",
      failed
        ? exit._tag === "Failure" && retained(exit.cause.reasons, failed.cause.reasons, late)
        : exit._tag === "Success"
    )
    if (!failed && !cancelled) p.equal("all inputs admitted", admitted, n)
    p.step("publish", cleanupOnly, exit)
    resumed = true
    resumeExit = exit
  }
  const resume = (exit: Value) => complete(exit, false)
  const cleanup = (exit: Value) => complete(exit, true)
  const fibers = {
    get size() {
      return live
    },
    add(f: Value) {
      p.check("add fresh pending worker", f === worker && !f._exit && !registered)
      live = add(live, 1)
      p.step("store", this, "size", live)
      p.step("store", f, "registered", true)
      registered = true
      return this
    },
    delete(f: Value) {
      p.check("remove observed worker", f === worker && registered)
      p.expect("worker membership", f, "registered", true)
      p.step("store", f, "registered", false)
      registered = false
      live = add(live, -1)
      p.step("store", this, "size", live)
      return true
    },
    forEach(f: Value) {
      p.check(
        "interrupt only on termination",
        !!(failed || cancelled) && !closing && pumping!.read("interrupting") === true
      )
      closing = true
      let requests = 0
      // Universal instantiation of the Set callback on any remaining member.
      const interruptUnsafe = (id: Value) => {
        p.check("interrupt parent id", id === parent.id)
        p.step("interrupt", id)
        requests++
      }
      vm.pointwise(
        f,
        { interruptUnsafe },
        new Map<string, Value>([["parent", parent], ["annotations", undefined]]),
        interruptUnsafe
      )
      p.check("interrupt every sibling", requests === 1)
    }
  }
  const fork = (effect: Value) => {
    p.check("stop admission", !failed && !cancelled)
    if (!pumping) return p.fail("missing active pump")
    pumping.expect("fork inside guarded pump", "pumping", true)
    p.prove("concurrency limit", add(live, 1), bound)
    p.equal("admit once", item!.index, admitted)
    admitted = add(admitted, 1)
    const outcome = p.choose("fork", ["pending", "success", "failure"] as const)
    const payload = item!
    if (result) p.check("wrapped child", effect[args()] === payload)
    else p.check("child identity", effect === payload)
    // Arbitrarily many sibling callbacks may run before fork returns.
    // The active-callback induction below proves that only live, terminal,
    // continuation and the completed positions can change in this interval.
    if (p.le(1, live)) {
      const remaining = new Term("remaining")
      p.assume(0, remaining)
      p.assume(remaining, live)
      if (p.choose("reentrant failure", [false, true])) {
        p.assume(add(remaining, 1), live)
        failed = previous()
        pumping!.write("terminal", failed)
      }
      live = remaining
    }
    if (p.choose("refill cancellation", [false, true])) {
      cancelled = true
      pumping!.write("terminal", failed ?? success(undefined))
      pumping!.write("resume", cleanup)
    }
    const exit = outcome === "pending" ? undefined : mapped(effect, outcome === "failure")
    if (exit) {
      payload.outcome = outcome
      settle(exit, payload)
    }
    worker = {
      _exit: exit,
      addObserver(fn: Value) {
        p.check("observer registered once", registered && !observer && !exit)
        p.expect("register member", worker, "registered", true)
        p.step("store", worker, "observer", fn)
        observer = fn
      }
    }
    return worker
  }
  const checkBounds = (env: Env) => {
    p.equal("stable end", env.read("end"), n)
    p.equal("stable bound", env.read("concurrency"), bound)
    env.expect("preserve shared collection", "fibers", fibers)
    p.check("preserve output", env.read("state").out === output)
    p.check("no early completion", !resumed)
    p.equal("cursor", env.read("index"), admitted)
    p.prove("cursor upper bound", admitted, n)
    p.prove("live lower bound", 0, live)
    p.prove("live upper bound", live, admitted)
    p.prove("capacity", live, bound)
    env.expect("active pump", "pumping", true)
    checkTerminal(env)
  }
  const interrupt = (cancel: Value, active: boolean) => {
    p.check("cleanup registered", typeof cancel?.register === "function")
    p.step("cancel", cancel.register, active)
    const env = vm.captured.get(cancel.register)!
    env.write("pumping", active)
    if (active) {
      // A cancellation can arrive after the last *registered* worker
      // exited, while the worker in the current fork is still in flight.
      const waiting = new Term("waiting")
      p.assume(0, waiting)
      p.assume(waiting, live)
      live = waiting
    }
    cancelled = true
    joining = cancel.register
    cancel.register(cleanup)
    checkTerminal(env)
    p.check("defer cancellation while pumping", active && !resumed)
    checkBounds(env)
    p.cut()
  }
  const deliver = () => {
    const env = vm.captured.get(observer)!
    env.frame([])
    const payload = item!
    const q = new Term("later")
    const l = new Term("pending")
    p.assume(admitted, q)
    p.assume(q, n)
    p.assume(1, l)
    p.assume(l, q)
    p.assume(l, bound)
    env.write("index", admitted = q)
    live = l
    const active = p.choose("reentry", [true, false])
    env.write("pumping", active)
    late = undefined
    const phase = p.choose("phase", ["open", "failed", "cancelled", "both"] as const)
    failed = phase === "failed" || phase === "both" ? previous() : undefined
    cancelled = phase === "cancelled" || phase === "both"
    closing = !active && phase !== "open"
    env.write("interrupting", closing)
    env.write("terminal", failed ?? (cancelled ? success(undefined) : undefined))
    env.write("resume", cancelled ? cleanup : resume)
    const outcome = p.choose(
      "observer",
      phase === "open" ? ["success", "failure"] : ["success", "interrupt", "failure"]
    )
    payload.outcome = outcome === "failure" ? "failure" : "success"
    const exit = outcome === "interrupt" ?
      primitive("exitFailCause")({ reasons: [{ _tag: "Interrupt" }] }) :
      result ?
      mapped(env.read("eff"), outcome === "failure") :
      outcome === "failure"
      ? failure(payload.payload)
      : success(payload.payload)
    settle(exit, payload)
    joining = observer
    p.step("notify", worker, observer, exit)
    observer(exit)
    p.check("guarded recursive call", active && !resumed && !registered)
    p.equal("remove one sibling", live, add(l, -1))
    checkBounds(env)
    p.cut()
  }
  const pumpHead = (env: Env) => {
    p.step("invariant", env.read("index"), live, env.read("terminal"), env.read("pumping"), env.read("interrupting"))
    p.trace.push("pump(" + show(env.read("index")) + "," + show(live) + ")")
    checkBounds(env)
    if (joining) {
      vm.requireTailCall(joining)
      p.check("observer releases worker", !registered)
      env.expect("recursive pump has no cached effect", "effect", undefined)
      p.cut()
    }
    if (head !== undefined) {
      p.equal("loop decreases", admitted, add(head, 1))
      env.expect("effect consumed", "effect", undefined)
      p.check("worker owns observer", registered === !!observer && registered === !!(worker && !worker._exit))
      if (observer && p.choose("callback induction", [true, false])) deliver()
      p.cut()
    }
    env.frame(["index", "effect", "terminal", "resume", "pumping", "interrupting"])
    pumping = env
    p.equal("initial live", live, 0)
    env.expect("first deferred input", "effect", env.read("first"))
    if (p.choose("induction", [true, false])) {
      head = new Term("index")
      live = new Term("live")
      p.assume(add(admitted, 1), head)
      p.assume(head, n)
      p.assume(0, live)
      p.assume(live, head)
      p.assume(live, bound)
      env.write("index", admitted = head)
      env.write("effect", undefined)
      const phase = p.choose(
        "head",
        ["open", "failed", "cancelled", "closing", "both", "joining", "bothClosing"] as const
      )
      cancelled = phase === "cancelled" || phase === "both"
      cancelled ||= phase === "joining" || phase === "bothClosing"
      failed = phase === "failed" || phase === "closing" || phase === "both" || phase === "bothClosing"
        ? previous()
        : undefined
      closing = phase === "closing" || phase === "joining" || phase === "bothClosing"
      env.write("terminal", failed ?? (cancelled ? success(undefined) : undefined))
      env.write("interrupting", closing)
      env.write("resume", cancelled ? cleanup : resume)
      next = head
      item = undefined
    } else head = admitted
  }

  let prefix = false
  let rebuilding = false
  let descriptor = false
  let objectWrites = 0
  const resultAt = (index: Integer) => Object.assign(new Opaque("result value"), { index })
  const reconstruct = (target: Value, k: Value, d: PropertyDescriptor) => {
    p.check("ordinary result object", target === reconstructed && Object.getPrototypeOf(target) === Object.prototype)
    p.check(
      "own key and attributes",
      k === key && d.writable === true && d.configurable === true && d.enumerable === true
    )
    p.equal("same key", keyIndex!, position)
    p.check("result provenance", d.value instanceof Opaque && d.value.kind === "result value")
    p.equal("corresponding value", d.value.index, position)
    objectWrites++
    descriptor = true
  }
  const loop = (node: ts.IterationStatement, env: Env) => {
    if (
      node.getSourceFile().fileName === core || node.getSourceFile().fileName === root + "Hash.ts" ||
      node.getSourceFile().fileName === root + "Equal.ts"
    ) return
    if (node.getSourceFile().fileName === root + "internal/record.ts" && ts.isForOfStatement(node)) {
      if (enumerated) {
        p.prove("symbol loop decreases", add(symbolIndex, 1), symbols)
        p.check("enumerable symbol exactly once", pushed === Object.prototype.propertyIsEnumerable.call(record, sym))
        p.cut()
      }
      enumerated = true
      p.check("string key prefix", env.read("keys") === keyList)
      return
    }
    if (env.owner("self") && env.read("self")?.reasons) return
    if (node.getSourceFile().fileName !== implementation) throw new Error("Unexpected loop " + node.getText())
    if (ts.isWhileStatement(node)) return pumpHead(env)
    if (!ts.isForStatement(node)) throw new Error("Unexpected iteration")
    if (env.owner("keys")) {
      p.check("own key scan", enumerated && env.read("keys") === keyList)
      if (!rebuilding) {
        rebuilding = true
        reconstructed = env.read("out")
        p.check("empty record", Reflect.ownKeys(reconstructed).length === 0)
        p.equal("record base", env.read("i"), 0)
        position = new Term("position")
        p.assume(0, position)
        p.assume(position, n)
        env.write("i", position)
      } else {
        p.equal("record loop decreases", env.read("i"), add(position, 1))
        p.check("one data property", descriptor && objectWrites === 1)
        p.cut()
      }
      return
    }
    if (!prefix) {
      prefix = true
      p.check("concurrent dispatch", !sequential)
      p.equal("prefix base", env.read("index"), 0)
      p.equal("length", env.read("end"), n)
      p.equal("resolved concurrency", env.read("opts").concurrency, bound)
      output = env.read("state").out
      p.check("discard allocation", discard ? output === undefined : arrays.has(output))
      if (!discard) p.equal("result length", arrays.get(output)!.length, n)
      admitted = next = new Term("prefix")
      p.assume(0, next)
      p.assume(next, n)
      env.write("index", next)
    } else {
      p.equal("prefix decreases", env.read("index"), add(next, 1))
      p.equal("prefix settled", admitted, add(next, 1))
      p.check("synchronous success", !failed && !owed)
      p.cut()
    }
  }
  const modeled = new WeakSet<Function>()
  const operation = (fn: Function) => {
    modeled.add(fn)
    return fn
  }
  const push = (value: Value) => write(output, written, value)
  const runtime = fiberRuntime(implementation, p, parent, fork, (blocked) => blocked === fibers)
  function ArrayCtor(length: Integer) {
    return sequence(length, resultAt)
  }
  ArrayCtor.isArray = Array.isArray
  ArrayCtor.from = (value: Value) => {
    p.check("materialize iterator", value === iterable)
    return sequence(n, fields)
  }
  ArrayCtor.prototype = Array.prototype
  function SetCtor() {
    return fibers
  }
  const vm: Evaluator = new Evaluator(sources, {
    path: p,
    runtime,
    loop,
    globals: {
      undefined,
      ArrayBuffer,
      Date,
      RegExp,
      Map,
      WeakSet,
      WeakMap,
      globalThis: { Array: ArrayCtor },
      Symbol,
      Reflect,
      Array: ArrayCtor,
      Set: SetCtor,
      Number: { POSITIVE_INFINITY: add(n, 2) },
      Math: { trunc: (x: Integer) => x, max: (a: Integer, b: Integer) => p.le(a, b) ? b : a },
      Object: {
        getPrototypeOf: Object.getPrototypeOf,
        prototype: Object.prototype,
        assign: Object.assign,
        create: Object.create,
        keys: (obj: Value) => {
          p.check("own string keys", obj === record)
          keyList = sequence(strings, (i) => {
            keyIndex = i
            key = new Opaque("record key")
            if (rebuilding) inherited = p.choose("inherited property", [true, false])
            return key
          })
          return keyList
        },
        getOwnPropertySymbols: (obj: Value) => {
          p.check("own symbols", obj === record)
          p.assume(0, strings)
          p.assume(strings, n)
          p.assume(0, symbolIndex)
          p.assume(symbolIndex, symbols)
          return {
            [Symbol.iterator]() {
              return {
                next() {
                  if (pushed || Object.hasOwn(record, sym)) throw new Error("Missing symbol loop induction")
                  // An arbitrary symbol or the end of the scan. The length
                  // after appending the enumerable symbols is the input size.
                  if (!p.le(symbols, symbolIndex)) {
                    Object.defineProperty(record, sym, { enumerable: p.choose("enumerable", [true, false]) })
                    return { done: false, value: sym }
                  }
                  arrays.get(keyList)!.length = n
                  return { done: true }
                }
              }
            }
          }
        },
        defineProperty: reconstruct
      }
    },
    has(k, obj) {
      p.check("test current key", k === key && obj === reconstructed)
      return inherited
    },
    assign(env, target) {
      // A for-loop increment writes its fresh iteration cell, never a captured cell.
      const increment = target.parent
      if (
        ts.isPostfixUnaryExpression(increment) && ts.isForStatement(increment.parent) &&
        increment.parent.incrementor === increment && env.owner(target.text) === env
      ) return
      // A helper closure may retain a cell outside the pump's lexical
      // chain. The pump hypothesis has no summary for such a write.
      if (
        pumping && !rebuilding && target.getSourceFile().fileName === implementation &&
        env.owner(target.text) !== pumping.owner(target.text)
      ) {
        throw new Error("Unsupported untracked pump write to " + target.text)
      }
    },
    native(fn, receiver, args, node) {
      if (fn === Array.prototype.map && Array.isArray(receiver) && !arrays.has(receiver)) {
        vm.requireUnaryArrow(args[0])
        return false
      }
      if (fn === reconstruct || fn === frame.succeedWith || fn === push) return true
      // Once a pump frame is sealed, no native mutator may bypass its
      // write policy. Only the runtime, modeled collections and frame
      // operations can have effects on the coordinator.
      if (
        pumping && !modeled.has(fn) && node.getSourceFile().fileName === implementation &&
        receiver !== fibers && (!worker || receiver !== worker) && receiver !== frame._stack &&
        fn !== resume && fn !== cleanup && fn !== Array.prototype.filter && fn !== Array.prototype.some &&
        !Array.from(runtime.values()).includes(fn)
      ) throw new Error("Unsupported native operation in pump: " + node.getText())
      return false
    },
    read(obj, k) {
      if (obj === record) {
        p.check("read by own key", k === key && keyIndex !== undefined)
        return fields(keyIndex!)
      }
      const arr = arrays.get(obj)
      if (arr) {
        if (k === "map" && obj === keyList) p.check("complete key scan", enumerated)
        if (k === "length") return arr.length
        if (k === "push" && obj === keyList) {
          return (value: Value) => {
            p.check("append current symbol", value === sym && !pushed)
            pushed = true
          }
        }
        if (k === "map") return operation((f: Value) => sequence(arr.length, (i) => f(arr.at(i), i, obj)))
        if (typeof k === "number" || k instanceof Term) {
          p.prove("nonnegative array index", 0, k)
          p.prove("array access in bounds", add(k, 1), arr.length)
          return arr.at(k)
        }
        if (k === Symbol.iterator) return Array.prototype[Symbol.iterator]
        throw new Error("Unsupported symbolic array operation " + String(k))
      }
      if (obj === output && k === "push") return push
      if (obj === output && rebuilding && k instanceof Term) return resultAt(k)
      return obj[k]
    },
    write(obj, k, value) {
      if (obj === output) return write(obj, k, value)
      if (arrays.has(obj) || obj === record) throw new Error("Unsupported write to symbolic input")
      if (obj === reconstructed) {
        p.check("bypass inherited setter", !inherited)
        return reconstruct(obj, k, { value, writable: true, configurable: true, enumerable: true })
      }
      if (!vm.initializing(obj) && !(typeof obj === "function" && k === "prototype" && vm.captured.has(obj))) {
        throw new Error("Unsupported shared object write")
      }
      obj[k] = value
    }
  })
  const stack: Array<Value> = []
  let effect = vm.exported(root + "Effect.ts", "all")(input, {
    concurrency,
    discard,
    mode: result ? "result" : "default"
  })
  while (!effect._tag) {
    if (effect.register) {
      const cancel = effect.register(resume)
      if (!pumping) return p.fail("missing active pump")
      pumping.expect("pump released", "pumping", false)
      checkTerminal(pumping!)
      if (p.le(1, live)) {
        p.check("wait for joins", !resumed)
        if (failed || cancelled) p.check("all interrupted", closing)
        else if (p.le(add(admitted, 1), n)) p.equal("fill capacity", live, bound)
        if (!cancelled) interrupt(cancel, p.choose("active cancellation", [true, false]))
        p.cut()
      }
      p.check("completion at quiescence", resumed)
      if (cancelled) p.cut()
      effect = resumeExit
    } else if (effect[cont()] && effect[args()]?.while) {
      p.check("sequential dispatch", sequential)
      const env = vm.captured.get(effect[args()].body)!
      p.equal("sequential base", env.read("index"), 0)
      output = env.read("out")
      p.check("sequential discard", discard ? output === undefined : output.length === 0)
      cursor =
        written =
        admitted =
        next =
          new Term("sequential")
      p.assume(0, cursor)
      p.assume(cursor, n)
      const iterating = kind === "iterator"
      env.frame(["index", iterating ? "state" : "length"])
      env.write("index", cursor)
      const checkIterator = () => {
        if (!iterating) return
        p.equal("one iterator advance", advances, add(cursor, 1))
        p.expect("iterator cursor", iterator, "advances", advances)
        env.expect("iterator state", "state", iteratorState)
      }
      if (iterating) {
        p.equal("initial iterator advance", advances, 1)
        p.check("iterator initialized", iteratorState !== undefined && env.read("state") === iteratorState)
        advances = cursor
        env.write("state", iterator.next())
        checkIterator()
      }
      const body = effect[evaluate()](frame)
      if (frame._stack.length) {
        p.check("sequential frame", frame._stack.length === 1 && frame._stack.pop() === effect)
        const payload = item!
        let exit = body
        if (payload.outcome === "pending") {
          payload.outcome = p.choose("sequential outcome", ["success", "failure"])
          exit = mapped(body, payload.outcome === "failure")
          settle(exit, payload)
          admitted = add(admitted, 1)
        }
        checkIterator()
        if (exit._tag === "Failure") {
          p.check("sequential failure", exit.cause === failed?.cause)
          p.cut()
        }
        p.equal("sequential progress", env.read("index"), add(cursor, 1))
        cursor = next = admitted
        iteratorState = undefined
        // Execute the real continuation, including the guard and push.
        // Re-entry must return the next body directly to the interpreter.
        vm.entering.set(effect[args()].body, () => {
          vm.requireReturnedCall()
          p.check("sequential step", !owed && !failed)
          p.check("sequential continuation", frame._stack.length === 1 && frame._stack[0] === effect)
          p.equal("next sequential position", env.read("index"), cursor)
          checkIterator()
          p.prove("sequential guard", add(cursor, 1), n)
          return p.cut()
        })
        effect = effect[cont()](exit.value, frame)
        p.check("sequential exit", !frame._stack.length && !owed && !failed && effect._tag === "Success")
        checkIterator()
        p.equal("sequential exhausted", cursor, n)
      } else {
        checkIterator()
        effect = body
      }
    } else {
      effect = effect[evaluate()](frame)
      stack.push(...frame._stack.splice(0))
    }
  }
  if (failed) {
    p.check("failure propagated", effect.cause === failed.cause && !owed)
    return
  }
  p.equal("successful length", admitted, n)
  p.check("success", effect._tag === "Success" && !owed)
  if (!output && !discard) {
    p.equal("empty result", n, 0)
    p.check("empty array", Array.isArray(effect.value) && effect.value.length === 0)
    output = effect.value
  }
  while (stack.length) {
    const continuation = stack.pop()
    if (kind === "record" && !discard && !stack.length) p.check("reconstruct ordered output", effect.value === output)
    effect = continuation[cont()](effect.value, frame)
  }
  if (kind === "record" && !discard) {
    p.equal("all keys copied", position, n)
    p.check("return own record", rebuilding && reconstructed === effect.value)
  } else p.check("published output", effect.value === output)
}

export async function proveAll(input = files) {
  const sources = new Sources(input)
  const paths = [
    ...startup(sources, implementation),
    ...causeInduction(sources, implementation),
    ...induct((p) => obligation(sources, p))
  ]
  const revision = sources.revision()
  const coverage = new Set(paths.flatMap((p) => p.claims))
  for (
    const name of [
      "one iterator advance",
      "sequential progress",
      "prefix decreases",
      "loop decreases",
      "guarded recursive call",
      "concurrency limit",
      "fill capacity",
      "result index",
      "terminal exit",
      "interrupt every sibling",
      "join before publication",
      "defer cancellation while pumping",
      "discard allocation",
      "symbol loop decreases",
      "record loop decreases",
      "cause scan decreases",
      "update selected bucket",
      "preserve defect annotations",
      "reuse exactly identical members",
      "use deduplicated reasons",
      "aggregate filtered operands",
      "select first match",
      "retain ordered prefix",
      "error scan decreases",
      "first typed error",
      "recover first typed error",
      "propagate unrecoverable cause",
      "preserve first composite cause",
      "ignore late interruptions",
      "retain non-interrupt reasons after cancellation",
      "combine composite causes"
    ]
  ) {
    if (!coverage.has(name)) throw new Error("Untranslated obligation: " + name)
  }
  const { batches, models, readsChecked, assertions } = residual(paths, revision)
  let checked = 0
  let trivial = 0
  for (const source of batches) {
    const proof = await prove({ source, workers: 1 })
    if (proof.missingProofCount || proof.omittedProofCount || !proof.obligations.length) {
      throw new Error("Incomplete induction")
    }
    for (const o of proof.obligations) {
      if (o.status !== "proved" && o.status !== "trivial") throw new Error(o.status + " " + o.text)
      if (o.status === "trivial") trivial++
      else checked++
    }
  }
  return { revision, count: paths.length, models, checked, trivial, batches, readsChecked, assertions }
}

if (import.meta.main) {
  const { models, batches, ...report } = await proveAll()
  if (process.argv[2]) {
    mkdirSync(process.argv[2], { recursive: true })
    for (const { name, source } of models()) writeFileSync(process.argv[2] + "/" + name + ".tla", source)
    for (const batch of batches) {
      const name = /^---- MODULE (\w+) /.exec(batch)![1]
      writeFileSync(process.argv[2] + "/" + name + ".tla", batch)
    }
  }
  console.log(report)
}
