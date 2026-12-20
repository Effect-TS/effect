import ts from "@typescript/typescript6"
import { statements, unsupported } from "./interpreter.ts"
import { recordExit } from "./record.ts"
import { coordinatorSource } from "./sources.ts"

export const declaration = (scope: ts.Node, name: string) => {
  const found: Array<ts.Expression> = []
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.name.getText() === name && n.initializer) found.push(n.initializer)
    else ts.forEachChild(n, visit)
  }
  visit(scope)
  if (found.length !== 1) throw new Error("Expected one " + name + " in the coordinator.")
  return found[0]
}

const block = (expr: ts.Expression) => {
  if (!ts.isArrowFunction(expr) || expr.modifiers?.length || !ts.isBlock(expr.body)) return unsupported(expr)
  return expr.body
}

export const callback = (node: ts.Node, callee: string) => {
  const call = ts.isReturnStatement(node) || ts.isExpressionStatement(node) ? node.expression : undefined
  if (!call || !ts.isCallExpression(call) || call.expression.getText() !== callee) return unsupported(node)
  return block(call.arguments[0])
}

export const check = (node: ts.Node, text: string) => {
  if (node.getText().replace(/\s+/g, " ") !== text) return unsupported(node)
}

const stopCondition = (node: ts.Statement) => {
  if (
    !ts.isIfStatement(node) || node.elseStatement || !ts.isBreakStatement(node.thenStatement) ||
    node.thenStatement.label
  ) return unsupported(node)
  check(node.expression, "terminal")
  return node.expression.getText()
}

const immediateExit = (node: ts.Statement, condition: string, exit: string) => {
  if (!ts.isIfStatement(node) || node.elseStatement || !ts.isBlock(node.thenStatement)) return unsupported(node)
  check(node.expression, condition)
  const [call, next] = node.thenStatement.statements
  if (node.thenStatement.statements.length !== 2 || !ts.isContinueStatement(next) || next.label) {
    return unsupported(node)
  }
  check(call, "record(item, " + exit + ", i)")
  return (bad: boolean) => `record(${bad}, reserved === witness); location = 0;`
}

// Split the pump at calls that can run observers. A control location of
// 0 denotes the loop header, 1 the onItem call, and 2 an outstanding fork.
// Live-set cardinality suffices under fresh forks and one exit per child.
export const coordinatorSourceNodes = () => {
  const file = ts.createSourceFile("internal/effect.ts", coordinatorSource(), ts.ScriptTarget.Latest, true)
  const iterator = block(declaration(file, "iterateConcurrentImpl"))
  const binding = declaration(file, "forEachConcurrent")
  // `all` is a generic arrow declaration. Keep the whole source node here so
  // the validation remains stable across the TypeScript parser versions used
  // by the workspace.
  const all = file
  if (
    !iterator.statements.some((s) =>
      ts.isVariableStatement(s) &&
      s.declarationList.declarations.some((d) => d.name.getText() === "runConcurrent")
    )
  ) {
    return { kind: "recursive" as const, go: block(declaration(iterator, "go")), binding, all }
  }
  const run = block(declaration(iterator, "runConcurrent"))
  if (run.statements.length !== 2) return unsupported(run)
  check(run.statements[0], "const fibers = new Set<Fiber.Fiber<X, E>>()")
  const registration = callback(run.statements.at(-1)!, "callbackNoSignal")
  if (registration.statements.length !== 10) return unsupported(registration)
  check(registration.statements[2], "let terminal: Exit.Exit<void, E | E2> | undefined")
  const pump = block(declaration(registration, "pump"))
  const guarded = pump.statements.length === 5
  if (guarded) check(pump.statements[0], "if (pumping) return")
  const [enter, attempt, leave, drain] = pump.statements.slice(guarded ? 1 : 0)
  if (
    (!guarded && pump.statements.length !== 4) || !ts.isTryStatement(attempt) || attempt.finallyBlock ||
    attempt.tryBlock.statements.length !== 1
  ) return unsupported(pump)
  const loop = attempt.tryBlock.statements[0]
  if (!ts.isWhileStatement(loop) || !ts.isBlock(loop.statement)) return unsupported(loop)
  check(loop.expression, "index < end && fibers.size < concurrency")
  const parts = loop.statement.statements
  if (parts.length !== 11) return unsupported(loop)
  const [stop, reserve, item, prepare, clear, first, second, fork, synchronous, add] = parts
  const guard = loop.expression.getText().replace("fibers.size", "live")
  const stopped = stopCondition(stop)
  check(reserve, "const i = index++")
  check(item, "const item = items[i]")
  check(prepare, "const eff = effect ?? onItem(state, item, i)")
  check(clear, "effect = undefined")
  // A late inline exit after terminal only affects the cause. Project it
  // into the stop transition in the admission and collection abstraction.
  const [immediate, recheck] = ts.isIfStatement(first) && first.expression.getText() === "effectIsExit(eff)"
    ? [first, second] :
    [second, first]
  const abort = stopCondition(recheck)
  const cachedExit = immediateExit(immediate, "effectIsExit(eff)", "eff")
  check(fork, "const fiber = forkUnsafe(parent, eff, true, true, \"inherit\")")
  const forkExit = immediateExit(synchronous, "fiber._exit", "fiber._exit")
  check(add, "fibers.add(fiber)")
  const observer = callback(parts[10], "fiber.addObserver")
  const cancel = callback(registration.statements.at(-1)!, "callbackNoSignal")
  check(registration.statements.at(-2)!, "pump()")
  check(enter, "pumping = true")
  check(leave, "pumping = false")
  check(declaration(registration, "pumping"), "false")
  check(declaration(registration, "interrupting"), "false")

  const recordBlock = block(declaration(registration, "record"))
  const record = recordExit(recordBlock, binding)
  return {
    kind: "pump" as const,
    binding,
    all,
    guarded,
    observer,
    guard,
    stopped,
    abort,
    record,
    enter,
    leave,
    drain,
    cancel,
    cachedExit,
    forkExit,
    registration
  }
}

export type Coordinator = ReturnType<typeof coordinatorSourceNodes>

export const hasMapperTerminalGuard = (nodes: Coordinator) => {
  const text = nodes.binding.getSourceFile().getText()
  const effect = text.indexOf("if (effectIsExit(eff))")
  const guard = text.indexOf("if (terminal) break", effect)
  return effect >= 0 && guard >= effect && guard - effect < 400
}
export const coordinator = (nodes: Extract<Coordinator, { kind: "pump" }>) => {
  const { observer, guard, stopped, abort, record, enter, leave, drain, cancel, cachedExit, forkExit } = nodes
  const lower = statements({
    condition(n) {
      switch (n.getText()) {
        case "!pumping":
          return "!pumping"
        case "fibers.size === 0":
          return "live === 0"
        case "terminal && !interrupting":
          return "terminal && !interrupting"
        default:
          return unsupported(n)
      }
    },
    operation(n) {
      switch (n.getText()) {
        case "pump()":
          if (nodes.guarded) return `if (!pumping) { ${enter.getText()} }`
          return `{ if (pumping) fault = true; ${enter.getText()} }`
        case "fibers.delete(fiber)":
          return "live--; if (watched) pending = false;"
        case "record(item, exit, i)":
          return "record(bad, watched);"
        case "terminal ??= exitVoid":
          return "terminal = true;"
        case "resume = onInterrupted":
          return "cancelled = true;"
        case "interrupting = true":
          return "interrupting = true;"
        case "const annotations = fiberStackAnnotations(parent)":
          return ";"
        case "fibers.forEach((fiber) => fiber.interruptUnsafe(parent.id, annotations))":
          return "if (sent) fault = true; sent = true;"
        case "resume(terminal ?? exitVoid)":
        case "resume(terminal?._tag === \"Failure\" ? terminal : exitVoid)":
          return "if (finished) fault = true; finished = true;"
        default:
          return unsupported(n)
      }
    }
  })
  const finish = `${leave.getText()}; ${lower(drain)}`
  const choose = "if (started !== reserved || terminal) fault = true; started++;"
  const contract = (requires: string, ensures: string, ...modifies: Array<string>) => ({ requires, ensures, modifies })
  const protocol = {
    finished: "complete",
    ensures: "joined",
    decreases: "remaining",
    actions: {
      pick: contract("ready", "selected", "index", "reserved", "location"),
      stopPump: contract("blocked", "waiting", "pumping", "location", "interrupting", "sent", "finished", "fault"),
      startFork: contract("selected", "forking", "started", "location", "fault"),
      inlineSuccess: contract(
        "selected",
        "scanning",
        "started",
        "location",
        "fault",
        "settled",
        "writes",
        "written",
        "result"
      ),
      inlineFailure: contract("selected", "failed", "started", "location", "fault", "settled", "terminal"),
      register: contract("forking", "scanning", "location", "live", "pending"),
      syncSuccess: contract("forking", "scanning", "location", "settled", "writes", "written", "result"),
      syncFailure: contract("forking", "failed", "location", "settled", "terminal"),
      childSuccess: contract("observing", "active", "live", "settled", "writes", "pumping", "fault"),
      childFailure: contract("observing", "stopping", "live", "settled", "pumping", "fault", "terminal"),
      watchedSuccess: contract(
        "watching",
        "active",
        "live",
        "settled",
        "writes",
        "pumping",
        "fault",
        "pending",
        "written",
        "result"
      ),
      watchedFailure: contract("watching", "stopping", "live", "settled", "pumping", "fault", "terminal", "pending"),
      cancel: { ...contract("cancellable", "stopping", "cancelled", "terminal", "pumping", "fault"), optional: true }
    }
  }
  const source = `
    let input: number[]
    let limit: number
    let end = input.length
    let concurrency = limit > 0 ? limit : 1
    let index = 0
    let reserved = -1
    let discard: boolean
    let writes = 0
    let witness: number
    let payload: number
    let pending = false
    let written = false
    let result = 0
    let started = 0
    let settled = 0
    let live = 0
    let location = 0
    let pumping = true
    let terminal = false
    let interrupting = false
    let cancelled = false
    let sent = false
    let finished = false
    let fault = false

    ${record}
    function complete() { return finished }
    function joined() {
      return !pumping && location === 0 && live === 0 && started === settled &&
        (discard ? writes === 0 : terminal || writes === end) &&
        (terminal || (started === end && (discard || witness < 0 || witness >= end ||
          (written && result === payload))))
    }
    // A reservation consumes eight units. The onItem and fork phases
    // retain five and four so registration can add two for a live child.
    // A callback can restart the pump at cost one. Cancellation is optional.
    function remaining() {
      return 8 * (end - index) + 2 * live + (cancelled ? 0 : 2) +
        (location === 1 ? 5 : location === 2 ? 4 : 0) + (pumping ? 1 : 0)
    }
    function active() { return pumping }
    function stopping() { return terminal && pumping }
    function scanning() { return pumping && location === 0 }
    function failed() { return pumping && location === 0 && terminal }
    function ready() { return pumping && location === 0 && (${guard}) && !${stopped} }
    function selected() { return location === 1 && !${abort} }
    function forking() { return location === 2 }
    function blocked() {
      return pumping && ((location === 0 && (!(${guard}) || ${stopped})) ||
        (location === 1 && ${abort}))
    }
    function waiting() { return !pumping && (live === 0 ? finished : !terminal || sent) }
    function observing() { return live > (pending ? 1 : 0) }
    function watching() { return pending }
    function cancellable() { return !finished && !cancelled }

    export function pick() { reserved = index; index++; location = 1 }
    export function stopPump() { location = 0; ${finish} }
    export function startFork() { ${choose} location = 2 }
    export function inlineSuccess() { ${choose} ${cachedExit(false)} }
    export function inlineFailure() { ${choose} ${cachedExit(true)} }
    export function register() { live++; if (witness === reserved) pending = true; location = 0 }
    export function syncSuccess() { ${forkExit(false)} }
    export function syncFailure() { ${forkExit(true)} }
    export function childSuccess() { const bad = false; const watched = false; ${lower(observer)} }
    export function childFailure() { const bad = true; const watched = false; ${lower(observer)} }
    export function watchedSuccess() { const bad = false; const watched = true; ${lower(observer)} }
    export function watchedFailure() { const bad = true; const watched = true; ${lower(observer)} }
    export function cancel() ${lower(cancel)}

    export function valid(): boolean {
      return !fault && end >= 0 && concurrency >= 1 && index >= 0 && index <= end &&
        reserved === index - 1 && writes >= 0 && writes <= settled &&
        (discard ? writes === 0 : terminal || writes === settled) &&
        (!pending || live > 0) && (!written || (!discard && result === payload && !pending)) &&
        (witness >= 0 && witness < started && !(location === 2 && reserved === witness)
          ? terminal || discard || pending || written
          : !pending && !written) &&
        started >= 0 && started <= index && ((terminal && location === 0) || started === (location === 1 ? index - 1 : index)) &&
        settled >= 0 && live >= 0 && live <= concurrency &&
        started === settled + live + (location === 2 ? 1 : 0) &&
        location >= 0 && location <= 2 && (location === 0 || (pumping && live < concurrency)) &&
        (!cancelled || terminal) && sent === interrupting && (!sent || (terminal && location === 0)) &&
        (!finished || (!pumping && live === 0 && (terminal || settled === end))) &&
        (pumping || finished || (live > 0 && (terminal ? sent : index === end || live === concurrency)))
    }
  `
  return { source, protocol }
}
