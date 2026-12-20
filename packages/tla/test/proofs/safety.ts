import ts from "@typescript/typescript6"
import { callback, check, type Coordinator, declaration } from "./coordinator.ts"
import { methodBody, statements, unsupported } from "./interpreter.ts"

// Effect.all supplies an existing effect value for each item. The mapper is
// checked to be the identity path used by Effect.all. A step returns one failure
// or no terminal exit. Keep the number of distinct typed failures in a cause.
const verifyEffectAllPath = (binding: ts.Expression, all: ts.Node) => {
  if (!all.getText().includes("forEach") || !all.getText().includes("identity")) return unsupported(all)
  if (
    !ts.isCallExpression(binding) || binding.expression.getText() !== "iterateConcurrentImpl" ||
    binding.arguments.length !== 1 || !ts.isObjectLiteralExpression(binding.arguments[0])
  ) return unsupported(binding)
  const members = binding.arguments[0].properties
  check(methodBody(members, "onItem", "state,item,index"), "{ return state.f(item, index) }")
  check(
    methodBody(members, "step", "state,_,exit,index"),
    "{ if (exit._tag === \"Failure\") return exit else if (state.out) { state.out[index] = exit.value } }"
  )
}

// Every live worker belongs either to an activation which already paused,
// or to one that has not paused. Changing the captured cell on pause moves
// the entire second group. A callback during fork can call drive before
// the outstanding fork has returned.
const recursive = (go: ts.Block) => {
  const [paused, loop, done, drain] = go.statements
  if (
    go.statements.length !== 4 || !ts.isForStatement(loop) || loop.initializer || !loop.condition ||
    !loop.incrementor || !ts.isBlock(loop.statement)
  ) return unsupported(go)
  check(paused, "let paused = false")
  check(loop.condition, "!terminal && index < end")
  check(loop.incrementor, "index++")
  const [item, prepare, select] = loop.statement.statements
  check(item, "const item = items[index]")
  check(prepare, "const eff = effect ?? onItem(state, item, index)")
  if (
    loop.statement.statements.length !== 3 || !ts.isIfStatement(select) || !select.elseStatement ||
    !ts.isIfStatement(select.elseStatement) || !select.elseStatement.elseStatement ||
    !ts.isBlock(select.elseStatement.elseStatement)
  ) return unsupported(loop)
  check(select.expression, "effectIsExit(eff)")
  check(select.elseStatement.expression, "!parentFiber")
  const body = select.elseStatement.elseStatement.statements
  if (body.length !== 10) return unsupported(select)
  const [clear, fork, sync, add, capture, observe, capacity, pause, increment, stop] = body
  check(clear, "effect = undefined")
  check(fork, "const fiber = forkUnsafe(parentFiber, eff, true, true, \"inherit\")")
  check(sync, "if (fiber._exit) { terminal = step(state, item, fiber._exit, index) if (terminal) break continue }")
  check(add, "fibers!.add(fiber)")
  check(capture, "const currentIndex = index")
  if (
    !ts.isIfStatement(capacity) || capacity.elseStatement || !ts.isContinueStatement(capacity.thenStatement) ||
    capacity.thenStatement.label
  ) return unsupported(capacity)
  check(capacity.expression, "fibers!.size < concurrency")
  const room = capacity.expression.getText().replace("fibers!.size", "live")
  check(pause, "paused = true")
  check(increment, "index++")
  check(stop, "return")
  check(done, "done = true")
  const observer = callback(observe, "fiber.addObserver")
  const [remove, attempt] = observer.statements
  check(remove, "fibers!.delete(fiber)")
  if (
    observer.statements.length !== 2 || !ts.isTryStatement(attempt) || attempt.finallyBlock ||
    attempt.tryBlock.statements.length !== 2
  ) return unsupported(observer)
  const [record, refill] = attempt.tryBlock.statements
  if (!ts.isIfStatement(record) || !record.elseStatement) return unsupported(record)
  check(record.expression, "terminal")
  check(
    record.thenStatement,
    `{ if (exit._tag === "Failure") {
    const reasons = exit.cause.reasons.filter((reason) => reason._tag !== "Interrupt")
    if (reasons.length > 0) { const cause = causeFromReasons(reasons)
    terminal = exitFailCause( terminal._tag === "Failure" ? causeElectDefects(causeCombine(terminal.cause, cause)) : cause ) } } }`
      .replace(/\s+/g, " ")
  )
  // When step returns a failure the first recursive call drains and
  // discards its return. The call through a paused activation forwards it.
  const lower = statements({
    condition(n) {
      switch (n.getText()) {
        case "result":
          return "bad"
        case "done && fibers!.size === 0":
          return n.getText().replace("fibers!.size", "live")
        default:
          return unsupported(n)
      }
    },
    operation(n) {
      switch (n.getText()) {
        case "const result = step(state, item, exit, currentIndex)":
          return ";"
        case "terminal = result":
          return "terminal = 1;"
        case "go()":
          return done.getText() + ";"
        case "resume!(terminal ?? void_)":
          return "resume();"
        default:
          return unsupported(n)
      }
    }
  })
  if (!ts.isIfStatement(refill) || !ts.isBlock(refill.thenStatement)) return unsupported(refill)
  check(refill.expression, "paused")
  if (!refill.elseStatement) return unsupported(refill)
  check(refill.thenStatement, "{ const eff = go() if (eff) resume!(eff) }")
  check(
    record.elseStatement,
    "{ const result = step(state, item, exit, currentIndex) if (result) { terminal = result go() } }"
  )
  check(
    drain,
    `if (terminal) { if (fibers && fibers.size > 0) {
    const annotations = fiberStackAnnotations(parentFiber!)
    fibers.forEach((f) => f.interruptUnsafe(parentFiber!.id, annotations)) return }
    if (resume || terminal._tag === "Failure") { return terminal }
    } else if (resume) { if (!fibers) { return exitVoid } else if (fibers.size === 0) { resume(void_) } }`.replace(
      /\s+/g,
      " "
    )
  )

  // A terminal go() sets done and cannot enter the loop. The first call
  // in the failure branch discards the returned exit. The paused branch
  // forwards it. Interrupt acknowledgements are separate observer actions.
  const guard = loop.condition.getText().replace("!terminal", "terminal === 0")
  return {
    drive: `if (${guard}) { admit(index) } else { ${done.getText()}; if (live === 0) resume() }`,
    register: `if (${room}) { ${loop.incrementor.getText()}; drive() }
      else { pausedLive = live; ${increment.getText()}; }`,
    synchronous: `terminal = bad ? 1 : 0; if (terminal === 0) { ${loop.incrementor.getText()} } drive()`,
    observe: `
      if (terminal > 0) { if (bad) terminal++ }
      else ${lower(record.elseStatement)}
      if (${refill.expression.getText()}) drive(); else ${lower(refill.elseStatement)}
    `
  }
}

const pump = (nodes: Extract<Coordinator, { kind: "pump" }>) => {
  const { registration, observer, drain, guard, stopped } = nodes
  check(
    declaration(registration, "failCause"),
    `(cause: Cause.Cause<E | E2>) => {
    terminal = exitFailCause( terminal?._tag === "Failure" ? causeElectDefects(causeCombine(terminal.cause, cause)) : cause )
    }`.replace(/\s+/g, " ")
  )
  const lower = statements({
    condition(n) {
      switch (n.getText()) {
        case "!pumping":
          return "!forking"
        case "fibers.size === 0":
          return "live === 0"
        case "terminal && !interrupting":
          return "terminal > 0"
        default:
          return unsupported(n)
      }
    },
    operation(n) {
      switch (n.getText()) {
        case "fibers.delete(fiber)":
          return ";" // Shared observer prelude
        case "record(item, exit, i)":
          return "if (bad) terminal++;"
        case "pump()":
          return nodes.guarded ? "if (!forking) drive();" : "drive();"
        case "interrupting = true":
        case "const annotations = fiberStackAnnotations(parent)":
        case "fibers.forEach((fiber) => fiber.interruptUnsafe(parent.id, annotations))":
          return ";"
        case "resume(terminal ?? exitVoid)":
        case "resume(terminal?._tag === \"Failure\" ? terminal : exitVoid)":
          return "resume();"
        default:
          return unsupported(n)
      }
    }
  })
  return {
    drive: `if ((${guard}) && ${stopped} === 0) { const i = index; index++; admit(i) } else ${lower(drain)}`,
    register: "drive()",
    synchronous: "if (bad) terminal++; drive()",
    observe: lower(observer)
  }
}

// Induction boundaries are entry, a fork in progress and quiescence.
// At a nested fork the same admission checks apply before the next
// suspension. A second outstanding call would need another frame, so
// prove explicitly that the single-frame representation is sufficient.
export const safety = (nodes: Coordinator) => {
  verifyEffectAllPath(nodes.binding, nodes.all)
  const code = nodes.kind === "pump" ? pump(nodes) : recursive(nodes.go)
  return `
    let size: number
    let limit: number
    let end = size > 0 ? size : 0
    let concurrency = limit > 0 ? limit : 1
    let scanning = true
    let index = 0
    let started = 0
    let live = 0
    let pausedLive = 0
    let forking = false
    let done = false
    let terminal = 0
    let failures = 0
    let returned = false
    let reported = 0
    let duplicate = false
    let late = false
    let overflow = false
    let nested = false

    function admit(i: number) {
      duplicate = duplicate || i !== started
      late = late || failures > 0
      overflow = overflow || live + (forking ? 1 : 0) >= concurrency
      nested = nested || forking
      started++
      forking = true
    }
    function resume() {
      reported = returned ? reported : terminal
      returned = true
    }
    function drive() { scanning = true }
    export function advance() {
      if (!nested && scanning) {
        scanning = false
        ${code.drive}
      }
    }
    export function register() {
      if (!nested && !scanning && forking) {
        forking = false
        live++
        ${code.register}
      }
    }
    function synchronous(bad: boolean) {
      if (!nested && !scanning && forking) {
        forking = false
        failures = failures + (bad ? 1 : 0)
        ${code.synchronous}
      }
    }
    export function forkSuccess() { synchronous(false) }
    export function forkFailure() { synchronous(true) }
    function observe(bad: boolean, paused: boolean) {
      if (!nested && !scanning && (paused ? pausedLive > 0 : live > pausedLive)) {
        live--
        pausedLive = pausedLive - (paused ? 1 : 0)
        failures = failures + (bad ? 1 : 0)
        ${code.observe}
      }
    }
    export function childSuccess() { observe(false, false) }
    export function childFailure() { observe(true, false) }
    export function pausedSuccess() { observe(false, true) }
    export function pausedFailure() { observe(true, true) }

    export function startsOnce(): boolean { return !duplicate }
    export function stopsStarting(): boolean { return !late }
    export function capacity(): boolean { return !overflow }
    export function joins(): boolean { return !returned || (!forking && live === 0) }
    export function result(): boolean { return !returned || reported === failures }
    export function singleFork(): boolean { return !nested }
    export function accounting(): boolean {
      return failures === terminal && end >= 0 && concurrency > 0 &&
        index >= 0 && index <= end && started >= 0 && started <= end &&
        failures >= 0 && live >= 0 && pausedLive >= 0 && pausedLive <= live &&
        live + (forking ? 1 : 0) <= concurrency &&
        live + failures + (forking ? 1 : 0) <= started &&
        (!scanning || !returned) &&
        (returned || scanning || forking || live > 0) &&
        (!returned || terminal > 0 || index === end) &&
        (!done || terminal > 0 || index === end) &&
        ${
    nodes.kind === "pump"
      ? "index === started && pausedLive === 0 && !done && (!scanning || !forking)"
      : "(forking ? index + 1 === started : (terminal > 0 || index === started)) && (scanning || forking || done || (live === concurrency && live === pausedLive))"
  }
    }
  `
}
