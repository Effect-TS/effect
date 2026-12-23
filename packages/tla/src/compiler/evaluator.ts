import ts from "@typescript/typescript6"
import { createRequire } from "node:module"
import { posix } from "node:path"
import { add, type Integer, type Path, Term } from "./paths.ts"

// A partial evaluator for source proofs. Environments contain live cells.
// Native functions are only used for the selected runtime interface and
// ECMAScript operations on concrete data.
type Value = any
// The host may pass tokens through source code, but only the host can
// interpret their contents. Native operations need explicit permission.
export class Opaque {
  readonly kind: string
  constructor(kind: string) {
    this.kind = kind
  }
  [Symbol.toPrimitive](): never {
    throw new Error("Unsupported coercion of " + this.kind)
  }
}
// A JavaScript exception raised by evaluated source or by a host function
// standing for user code. Only these reach a source catch clause. Failures
// of the evaluator itself, proof failures and induction cuts are never
// caught by source code.
export class SourceThrow {
  readonly value: unknown
  constructor(value: unknown) {
    this.value = value
  }
}

function observable(value: Value) {
  if (value instanceof Opaque) throw new Error("Unsupported observation of " + value.kind)
  return value
}

// A variable a closure captured and may change: it is kept by the host.
export class Shared {
  readonly get: () => Value
  readonly set: (value: Value) => void
  constructor(get: () => Value, set: (value: Value) => void) {
    this.get = get
    this.set = set
  }
}

class Env {
  private cells = new Map<string, Value>()
  readonly parent?: Env | undefined
  constructor(parent?: Env) {
    this.parent = parent
  }
  // The let bindings of a block.
  readonly mutable = new Set<string>()
  // The scope of a function activation, or of a module.
  boundary = false
  names(): Array<string> {
    return [...this.cells.keys()]
  }
  bind(name: string, value: Value) {
    this.cells.set(name, value)
  }
  owner(name: string): Env | undefined {
    return this.cells.has(name) ? this : this.parent?.owner(name)
  }
  read(name: string): Value {
    const owner = this.owner(name)
    if (!owner) throw new Error("Unbound " + name)
    const value = owner.cells.get(name)
    return value instanceof Shared ? value.get() : value
  }
  write(name: string, value: Value) {
    const owner = this.owner(name)
    if (!owner) throw new Error("Unbound assignment " + name)
    const old = owner.cells.get(name)
    if (old instanceof Shared) old.set(value)
    else owner.cells.set(name, value)
  }
}

export interface Semantics {
  path: Path
  globals: Record<string, Value>
  native?(fn: Function, receiver: Value, args: Array<Value>): { value: Value } | undefined
  read(object: Value, key: Value): Value
  write(object: Value, key: Value, value: Value): void
  // Every call and construction, source functions included, before the
  // evaluator runs it. `f.call(t, ...a)` and `f.apply(t, a)` arrive as calls
  // of f. A returned value replaces the call. The host may also throw a
  // SourceThrow, which the evaluated program can catch.
  call?(fn: Value, receiver: Value, args: Array<Value>, site: CallSite): { value: Value } | undefined
  // Each arrival at the head of a loop, before its condition is tested.
  head?(loop: LoopHead): void
  // Every object, array and closure the evaluated program creates.
  created?(value: object): void
  // The value of a TypeError the program raises, such as on "x in undefined".
  error?(message: string): Value
  // A string whose content is unknown, such as one built from an unknown value.
  unknownString?(): Value
}

export interface CallSite {
  readonly node: ts.Node
  readonly construct: boolean
}

export interface Binding {
  readonly name: string
  get(): Value
  set(value: Value): void
}

export interface LoopHead {
  readonly node: ts.IterationStatement
  // One object per execution of the loop statement, shared by its iterations.
  readonly activation: object
  // How many times the head was reached in this execution, from 0.
  readonly arrival: number
  // The bindings of the enclosing function that the loop may change: let
  // bindings and parameters, from the loop scope out to the function scope.
  bindings(): Array<Binding>
}

export class Sources {
  private checked = new WeakSet<ts.Node>()
  validate(body: ts.Node) {
    if (this.checked.has(body)) return
    this.checked.add(body)
    const visit = (n: ts.Node) => {
      if (ts.isTypeNode(n)) return
      if (
        ts.isStatement(n) &&
        !(
          ts.isBlock(n) ||
          ts.isEmptyStatement(n) ||
          ts.isFunctionDeclaration(n) ||
          ts.isVariableStatement(n) ||
          ts.isExpressionStatement(n) ||
          ts.isIfStatement(n) ||
          ts.isReturnStatement(n) ||
          ts.isTryStatement(n) ||
          ts.isSwitchStatement(n) ||
          ts.isWhileStatement(n) ||
          ts.isForStatement(n) ||
          ts.isForOfStatement(n) ||
          ts.isContinueStatement(n) ||
          ts.isBreakStatement(n) ||
          ts.isThrowStatement(n)
        )
      ) {
        unsupported(n)
      }
      if (
        ts.isAwaitExpression(n) ||
        ts.isYieldExpression(n) ||
        ts.isDeleteExpression(n) ||
        ts.isTaggedTemplateExpression(n) ||
        ts.isCommaListExpression(n) ||
        ts.isJsxElement(n) ||
        ts.isJsxSelfClosingElement(n) ||
        ts.isRegularExpressionLiteral(n)
      ) {
        unsupported(n)
      }
      ts.forEachChild(n, visit)
    }
    visit(body)
  }
  private modules = new Map<string, Map<string, ts.Node>>()
  readonly files: Pick<ReadonlyMap<string, string>, "get">
  constructor(files: Pick<ReadonlyMap<string, string>, "get">) {
    this.files = files
  }
  private trees = new Map<string, ts.SourceFile>()
  tree(file: string): ts.SourceFile {
    const known = this.trees.get(file)
    if (known) return known
    const source = this.files.get(file)
    if (!source) throw new Error("Missing module " + file)
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    if ((tree as unknown as { parseDiagnostics: Array<unknown> }).parseDiagnostics.length) {
      throw new Error("Syntax error in " + file)
    }
    this.trees.set(file, tree)
    return tree
  }
  get(file: string, name: string) {
    let entries = this.modules.get(file)
    if (!entries) {
      const tree = this.tree(file)
      this.modules.set(file, entries = new Map())
      for (const stmt of tree.statements) {
        if (ts.isVariableStatement(stmt)) {
          for (const d of stmt.declarationList.declarations) entries.set(d.name.getText(), d)
        } else if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const spec of stmt.exportClause.elements) entries.set("export:" + spec.name.text, spec)
        } else if (ts.isImportDeclaration(stmt)) {
          const names = stmt.importClause?.namedBindings
          if (names && ts.isNamedImports(names)) {
            for (const spec of names.elements) entries.set(spec.name.text, spec)
          }
          if (names && ts.isNamespaceImport(names)) entries.set(names.name.text, names)
        } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
          entries.set(stmt.name.text, stmt)
        } else if (
          ts.isExpressionStatement(stmt) &&
          ts.isBinaryExpression(stmt.expression) &&
          stmt.expression.operatorToken.kind === K.EqualsToken
        ) {
          entries.set(stmt.expression.left.getText(), stmt.expression)
        }
      }
    }
    return entries.get(name)
  }
}

const K = ts.SyntaxKind
const shortCircuit = Symbol("optional chain")
const optionalResult = (node: ts.Expression) =>
  ts.isOptionalChain(node.parent) && node.parent.expression === node ? shortCircuit : undefined
const unsupported = (node: ts.Node): never => {
  throw new Error(
    "Unsupported " +
      ts.SyntaxKind[node.kind] +
      " in " +
      node.getSourceFile().fileName +
      ": " +
      node.getText().slice(0, 180)
  )
}
type Flow = { kind: "return" | "break" | "continue"; value?: Value | undefined }
// Let bindings and parameters visible from a scope, out to its function.
const changeable = (scope: Env): Array<Binding> => {
  const result: Array<Binding> = []
  const seen = new Set<string>()
  for (let env: Env | undefined = scope; env; env = env.parent) {
    for (const name of env.names()) {
      if (seen.has(name)) continue
      seen.add(name)
      if (!env.boundary && !env.mutable.has(name)) continue
      if (name === "this" || name === "arguments") continue
      const owner = env
      result.push({ name, get: () => owner.read(name), set: (value) => owner.write(name, value) })
    }
    if (env.boundary) break
  }
  return result
}
const truth = (value: Value): boolean => {
  if (value instanceof Term) throw new Error("Implicit symbolic truth test")
  return !!observable(value)
}

export class Evaluator {
  private readonly captured = new WeakSet<Function>()
  private readonly sourceOf = new WeakMap<Function, ts.FunctionLikeDeclaration>()
  // The declaration a closure of the evaluated program was created from.
  declaration(fn: Value): ts.FunctionLikeDeclaration | undefined {
    return typeof fn === "function" ? this.sourceOf.get(fn) : undefined
  }
  private readonly environments = new WeakMap<Function, Env>()
  // The value a closure of the program sees for a name of an enclosing
  // function.
  capturedValue(fn: Value, name: string): Value {
    const env = typeof fn === "function" ? this.environments.get(fn) : undefined
    if (!env) throw new Error("Not a closure of the program")
    if (!env.owner(name)) throw new Error("The closure does not capture " + name)
    return env.read(name)
  }
  // A closure of a declaration whose enclosing names have the given values.
  // Module bindings resolve as usual.
  closure(node: ts.FunctionLikeDeclaration, bindings: Record<string, Value>): Value {
    const env = new Env()
    env.boundary = true
    for (const [name, value] of Object.entries(bindings)) env.bind(name, value)
    return this.fn(node, env)
  }
  // JavaScript raises a TypeError here, which the program may catch.
  private typeError(message: string): never {
    throw new SourceThrow(this.host.error ? this.host.error(message) : new Opaque("TypeError: " + message))
  }
  // Every module binding initialized so far, by "file#name".
  bindings(): ReadonlyMap<string, Value> {
    return this.cache
  }
  private equal(a: Value, b: Value) {
    observable(a)
    observable(b)
    if (!(a instanceof Term || b instanceof Term)) return a === b
    return (typeof a === "number" || a instanceof Term) &&
      (typeof b === "number" || b instanceof Term) &&
      this.host.path.le(a, b) && this.host.path.le(b, a)
  }

  private cache = new Map<string, Value>()
  private resolving = new Set<string>()
  // Whether a module is being initialized: its code is not part of the program's
  // steps, however late a binding is first used.
  get initializing(): boolean {
    return this.resolving.size > 0
  }
  private fresh = 0
  readonly sources: Sources
  readonly host: Semantics
  constructor(
    sources: Sources,
    host: Semantics
  ) {
    this.sources = sources
    this.host = host
  }

  exported(file: string, name: string): Value {
    const node = this.sources.get(file, name)
    const alias = this.sources.get(file, "export:" + name)
    if (alias && ts.isExportSpecifier(alias)) {
      if (alias.parent.parent.moduleSpecifier) return unsupported(alias)
      return this.load(file, (alias.propertyName ?? alias.name).text)
    }
    if (!node) throw new Error("Missing export " + file + "#" + name)
    const decl = ts.isVariableDeclaration(node) ? node.parent.parent : node
    if (
      !ts.canHaveModifiers(decl) ||
      !ts.getModifiers(decl)?.some((m) => m.kind === K.ExportKeyword)
    ) {
      return unsupported(decl)
    }
    return this.load(file, name)
  }

  load(file: string, name: string): Value {
    const id = file + "#" + name
    if (this.cache.has(id)) return this.cache.get(id)
    if (this.resolving.has(id)) throw new Error("Cyclic initializer " + id)
    this.resolving.add(id)
    const node = this.sources.get(file, name)
    if (!node) throw new Error("Unresolved " + id)
    let value: Value
    if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) {
      const imp = ts.findAncestor(node, ts.isImportDeclaration)
      if (!imp || !ts.isStringLiteral(imp.moduleSpecifier)) return unsupported(node)
      const specifier = imp.moduleSpecifier.text
      const target = specifier.startsWith(".")
        ? posix.join(posix.dirname(file), specifier)
        : createRequire(file).resolve(specifier)
      value = ts.isImportSpecifier(node)
        ? this.exported(target, (node.propertyName ?? node.name).text)
        : new Proxy(Object.create(null), { get: (_, key) => this.exported(target, String(key)) })
    } else {
      const env = new Env()
      env.boundary = true
      if (ts.isVariableDeclaration(node)) {
        value = node.initializer ? this.expr(node.initializer, env) : undefined
      } else if (ts.isFunctionDeclaration(node)) value = this.fn(node, env)
      else if (ts.isClassDeclaration(node)) {
        const ctor = node.members.find(ts.isConstructorDeclaration)
        const fields = node.members.filter(ts.isPropertyDeclaration).filter((m) =>
          !ts.getModifiers(m)?.some((t) => t.kind === K.DeclareKeyword)
        )
        if (
          fields.some((m) => !ts.isIdentifier(m.name) || ts.getModifiers(m)?.some((t) => t.kind === K.StaticKeyword))
        ) {
          return unsupported(node)
        }
        const base = node.heritageClauses?.find((c) => c.token === K.ExtendsKeyword)
        if (base) {
          if (!ctor || fields.some((m) => m.initializer)) return unsupported(node)
          // Only constructors that initialize the receiver with a leading
          // super call. Reject replacement receivers and field initializers.
          const first = ctor.body?.statements[0]
          if (
            !first || !ts.isExpressionStatement(first) || !ts.isCallExpression(first.expression) ||
            first.expression.expression.kind !== K.SuperKeyword
          ) return unsupported(ctor)
          const parent = this.expr(base.types[0]!.expression, env)
          if (!this.captured.has(parent)) return unsupported(base)
          env.bind("super", parent)
        }
        const construct = ctor && this.fn(ctor, env)
        if (fields.some((f) => f.initializer) || !construct) {
          // oxlint-disable-next-line typescript/no-this-alias
          const vm = this
          value = function(this: Value, ...args: Array<Value>) {
            const local = new Env(env)
            local.bind("this", this)
            for (const f of fields) {
              Object.defineProperty(this, f.name.getText(), {
                value: f.initializer ? vm.expr(f.initializer, local) : undefined,
                writable: true,
                enumerable: true,
                configurable: true
              })
            }
            if (construct) return Reflect.apply(construct, this, args)
          }
          this.captured.add(value)
        } else value = construct
        if (base) Object.setPrototypeOf(value.prototype, env.read("super").prototype)
        for (const member of node.members) {
          if (ts.isClassStaticBlockDeclaration(member)) return unsupported(member)
          if (
            !(ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) ||
              ts.isSetAccessorDeclaration(member)) || !member.body
          ) continue
          const key = ts.isComputedPropertyName(member.name)
            ? this.expr(member.name.expression, env)
            : member.name.getText()
          const target = ts.getModifiers(member)?.some((m) => m.kind === K.StaticKeyword)
            ? value :
            value.prototype
          const fn = this.fn(member, env)
          const descriptor = ts.isGetAccessorDeclaration(member) ?
            { get: fn }
            : ts.isSetAccessorDeclaration(member) ?
            { set: fn }
            : { value: fn, writable: true }
          Object.defineProperty(target, key, { ...descriptor, configurable: true })
        }
      } else return unsupported(node)
      const proto = this.sources.get(file, name + ".prototype")
      if (proto && ts.isBinaryExpression(proto) && proto.operatorToken.kind === K.EqualsToken) {
        value.prototype = this.expr(proto.right, env)
      }
    }
    this.cache.set(id, value)
    this.resolving.delete(id)
    return value
  }

  private fn(node: ts.FunctionLikeDeclaration, env: Env) {
    // oxlint-disable-next-line typescript/no-this-alias
    const vm = this
    if (
      !node.body ||
      node.asteriskToken ||
      ts.getModifiers(node)?.some((m) => m.kind === K.AsyncKeyword)
    ) {
      return unsupported(node)
    }
    const body = node.body
    this.sources.validate(body)
    const invoke = function(this: Value, ...args: Array<Value>) {
      const scope = new Env(env)
      scope.boundary = true
      if (!ts.isArrowFunction(node)) {
        scope.bind("this", this)
        scope.bind("arguments", args)
      }
      let i = 0
      for (const p of node.parameters) {
        if (!ts.isIdentifier(p.name) || p.dotDotDotToken) return unsupported(p)
        if (p.name.text !== "this") {
          const arg = args[i++]
          const bound = arg === undefined && p.initializer ? vm.expr(p.initializer, scope) : arg
          scope.bind(p.name.text, bound)
        }
      }
      const value = ts.isBlock(body)
        ? vm.statements(body.statements, scope)?.value
        : vm.expr(body, scope)

      return value
    }
    this.captured.add(invoke)
    this.sourceOf.set(invoke, node)
    this.environments.set(invoke, env)
    this.host.created?.(invoke)
    return invoke
  }

  // Binds an identifier, or the elements of an array pattern such as
  // [key, value], without defaults or rest elements.
  private bindName(name: ts.BindingName, value: Value, env: Env, mutable: boolean) {
    if (ts.isIdentifier(name)) {
      env.bind(name.text, value)
      if (mutable) {
        env.mutable.add(name.text)
      }
      return
    }
    if (!ts.isArrayBindingPattern(name) || !Array.isArray(value)) return unsupported(name)
    name.elements.forEach((element, i) => {
      if (ts.isOmittedExpression(element)) return
      if (element.dotDotDotToken || element.initializer || element.propertyName) return unsupported(element)
      this.bindName(element.name, this.host.read(value, i), env, mutable)
    })
  }

  private declarations(list: ts.VariableDeclarationList, env: Env) {
    if (!(list.flags & ts.NodeFlags.BlockScoped)) return unsupported(list)
    for (const d of list.declarations) {
      // A pattern without an initializer heads a for-of loop, which binds it
      // on every iteration.
      if (!ts.isIdentifier(d.name) && !d.initializer) {
        if (!ts.isForOfStatement(list.parent)) return unsupported(d)
        continue
      }
      const value = d.initializer ? this.expr(d.initializer, env) : undefined
      this.bindName(d.name, value, env, (list.flags & ts.NodeFlags.Let) !== 0)
    }
  }

  private statements(nodes: ReadonlyArray<ts.Statement>, env: Env): Flow | undefined {
    for (const node of nodes) {
      if (ts.isFunctionDeclaration(node) && node.name) env.bind(node.name.text, this.fn(node, env))
    }
    for (const node of nodes) {
      const flow = this.statement(node, env)
      if (flow) return flow
    }
  }

  private statement(node: ts.Statement, env: Env): Flow | undefined {
    if (ts.isEmptyStatement(node) || ts.isFunctionDeclaration(node)) return
    if (ts.isBlock(node)) return this.statements(node.statements, new Env(env))
    if (ts.isVariableStatement(node)) this.declarations(node.declarationList, env)
    else if (ts.isExpressionStatement(node)) this.expr(node.expression, env)
    else if (ts.isReturnStatement(node)) {
      return { kind: "return", value: node.expression && this.expr(node.expression, env) }
    } else if (ts.isIfStatement(node)) {
      if (truth(this.expr(node.expression, env))) return this.statement(node.thenStatement, env)
      if (node.elseStatement) return this.statement(node.elseStatement, env)
    } else if (ts.isSwitchStatement(node)) {
      const target = this.expr(node.expression, env)
      let active = false
      for (const c of node.caseBlock.clauses) {
        if (!ts.isCaseClause(c)) return unsupported(c)
        active ||= this.equal(target, this.expr(c.expression, env))
        if (active) {
          const flow = this.statements(c.statements, env)
          if (flow) return flow.kind === "break" ? undefined : flow
        }
      }
    } else if (ts.isBreakStatement(node) && !node.label) {
      return { kind: "break" }
    } else if (ts.isContinueStatement(node) && !node.label) {
      return { kind: "continue" }
    } else if (ts.isThrowStatement(node)) {
      throw new SourceThrow(this.expr(node.expression, env))
    } else if (ts.isTryStatement(node)) {
      // Only a SourceThrow is an exception of the evaluated program. Never
      // let a source catch swallow a translation failure, proof failure or
      // induction cut. Those abort the path, so no finally block runs.
      let completion: Flow | undefined
      let pending: SourceThrow | undefined
      try {
        completion = this.statement(node.tryBlock, env)
      } catch (error) {
        if (!(error instanceof SourceThrow)) throw error
        pending = error
      }
      const handler = node.catchClause
      if (pending && handler) {
        const scope = new Env(env)
        const binding = handler.variableDeclaration
        if (binding) {
          if (!ts.isIdentifier(binding.name)) return unsupported(binding)
          scope.bind(binding.name.text, pending.value)
        }
        pending = undefined
        try {
          completion = this.statement(handler.block, scope)
        } catch (error) {
          if (!(error instanceof SourceThrow)) throw error
          pending = error
        }
      }
      if (node.finallyBlock) {
        const override = this.statement(node.finallyBlock, env)
        if (override) return override
      }
      if (pending) throw pending
      return completion
    } else if (ts.isForOfStatement(node) || ts.isForStatement(node) || ts.isWhileStatement(node)) {
      let scope = new Env(env)
      const init = ts.isWhileStatement(node) ? undefined : node.initializer
      if (init && !ts.isVariableDeclarationList(init)) return unsupported(init)
      const list = init && ts.isVariableDeclarationList(init) ? init : undefined
      if (list) this.declarations(list, scope)
      const iterator = ts.isForOfStatement(node)
        ? this.expr(node.expression, env)[Symbol.iterator]()
        : undefined
      const activation = {}
      let arrival = 0
      for (;;) {
        if (this.host.head) {
          const at = scope
          this.host.head({ node, activation, arrival: arrival++, bindings: () => changeable(at) })
        }
        if (ts.isForOfStatement(node)) {
          if (node.awaitModifier || !list || list.declarations.length !== 1) {
            return unsupported(node)
          }
          const next = iterator.next()
          if (next.done) break
          this.bindName(list.declarations[0]!.name, next.value, scope, false)
        } else {
          const condition = ts.isWhileStatement(node) ? node.expression : node.condition
          if (condition && !truth(this.expr(condition, scope))) break
        }
        const flow = this.statement(node.statement, scope)
        if (flow?.kind === "return") return flow
        if (flow?.kind === "break") break
        // A for-of loop binds its names afresh on every iteration.
        if (list && ts.isForOfStatement(node)) scope = new Env(env)
        else if (list) {
          const next = new Env(env)
          for (const d of list.declarations) {
            if (!ts.isIdentifier(d.name)) return unsupported(d)
            const name = d.name.text
            const value = scope.read(name)
            next.bind(name, value)
            if (list.flags & ts.NodeFlags.Let) {
              next.mutable.add(name)
            }
          }
          scope = next
        }
        if (ts.isForStatement(node) && node.incrementor) this.expr(node.incrementor, scope)
      }
    } else return unsupported(node)
  }

  private ref(node: ts.Expression, env: Env) {
    if (ts.isIdentifier(node)) {
      return {
        receiver: undefined,
        get: () => this.expr(node, env),
        put: (x: Value) => {
          if (env.owner(node.text)) return env.write(node.text, x)
          const file = node.getSourceFile().fileName
          const decl = this.sources.get(file, node.text)
          if (!decl || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Let)) {
            return unsupported(node)
          }
          this.load(file, node.text)
          this.cache.set(file + "#" + node.text, x)
        }
      }
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const receiver = observable(this.expr(node.expression, env))
      if (receiver === shortCircuit || (node.questionDotToken && receiver == null)) {
        return { receiver: shortCircuit, get: () => optionalResult(node), put: () => unsupported(node) }
      }
      const key = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : this.expr(node.argumentExpression, env)
      if (receiver === undefined || receiver === null) this.typeError("property access on " + receiver)
      return {
        receiver,
        get: () => this.host.read(receiver, key),
        put: (x: Value) => {
          this.host.write(receiver, key, x)
        }
      }
    }
    return { receiver: undefined, get: () => this.expr(node, env), put: () => unsupported(node) }
  }

  private expr(node: ts.Expression, env: Env): Value {
    const ev = (e: ts.Expression) => this.expr(e, env)
    const path = this.host.path
    if (
      ts.isAsExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      return ev(node.expression)
    }
    if (ts.isIdentifier(node)) {
      if (env.owner(node.text)) {
        const value = env.read(node.text)
        return value
      }
      const file = node.getSourceFile().fileName
      if (this.sources.get(file, node.text)) return this.load(file, node.text)
      if (Object.hasOwn(this.host.globals, node.text)) return this.host.globals[node.text]
      return unsupported(node)
    }
    if (ts.isStringLiteralLike(node)) return node.text
    if (ts.isNumericLiteral(node)) return Number(node.text)
    if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) {
      return node.kind === K.TrueKeyword
    }
    if (node.kind === K.NullKeyword) return null
    if (node.kind === K.ThisKeyword) return env.read("this")
    if (ts.isVoidExpression(node)) return void ev(node.expression)
    if (ts.isTypeOfExpression(node)) return typeof observable(ev(node.expression))
    if (ts.isTemplateExpression(node)) {
      const parts = node.templateSpans.map((s) => ev(s.expression))
      // A string built from an unknown value is an unknown string.
      if (parts.some((p) => p instanceof Opaque) && this.host.unknownString) return this.host.unknownString()
      return node.head.text + parts.map((p, i) => p + node.templateSpans[i]!.literal.text).join("")
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return this.fn(node, env)
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      return this.ref(node, env).get()
    }
    if (ts.isObjectLiteralExpression(node)) {
      const result: Value = {}
      for (const p of node.properties) {
        if (ts.isSpreadAssignment(p)) {
          Object.assign(result, observable(ev(p.expression)))
          continue
        }
        const key = ts.isComputedPropertyName(p.name) ? ev(p.name.expression) : p.name.getText()
        if (ts.isPropertyAssignment(p)) result[key] = ev(p.initializer)
        else if (ts.isShorthandPropertyAssignment(p)) result[key] = ev(p.name)
        else if (ts.isMethodDeclaration(p)) result[key] = this.fn(p, env)
        else if (ts.isGetAccessorDeclaration(p)) {
          Object.defineProperty(result, key, {
            get: this.fn(p, env),
            enumerable: true,
            configurable: true
          })
        } else return unsupported(p)
      }
      this.host.created?.(result)
      return result
    }
    if (ts.isArrayLiteralExpression(node)) {
      const values: Array<Value> = []
      for (const element of node.elements) {
        if (ts.isSpreadElement(element)) {
          for (const item of ev(element.expression)) values.push(item)
        } else values.push(ev(element))
      }
      this.host.created?.(values)
      return values
    }
    if (ts.isNewExpression(node)) {
      const ctor = ev(node.expression)
      const args = node.arguments?.map(ev) ?? []
      if (ctor === Array && args.length === 1 && args[0] instanceof Term) {
        return unsupported(node)
      }
      const hooked = this.host.call?.(ctor, undefined, args, { node, construct: true })
      if (hooked) return hooked.value
      if (!this.captured.has(ctor)) args.forEach(observable)
      const constructed = Reflect.construct(ctor, args)
      this.host.created?.(constructed as object)
      return constructed
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === K.SuperKeyword) {
        const result = Reflect.apply(env.read("super"), env.read("this"), node.arguments.map(ev))
        if (result !== undefined) return unsupported(node)
        return env.read("this")
      }
      const ref = this.ref(node.expression, env)
      if (ref.receiver === shortCircuit) return optionalResult(node)
      const fn = ref.get()
      if (fn === shortCircuit || (node.questionDotToken && fn == null)) return optionalResult(node)
      if (typeof fn !== "function") this.typeError("a call of a value that is not a function")
      let args = node.arguments.map(ev)
      if (fn === Math.trunc && args[0] instanceof Term) return args[0]
      if ((fn === Math.min || fn === Math.max) && args.some((a) => a instanceof Term)) {
        if (!args.every((a) => a instanceof Term || Number.isSafeInteger(a))) return unsupported(node)
        return args.reduce((a, b) => path.le(a, b) === (fn === Math.min) ? a : b)
      }
      let callee: Value = fn
      let receiver: Value = ref.receiver
      if (this.host.call) {
        // f.call(t, ...a) and f.apply(t, a) are calls of f.
        if (fn === Function.prototype.call && typeof receiver === "function") {
          callee = receiver
          receiver = args[0]
          args = args.slice(1)
        } else if (fn === Function.prototype.apply && typeof receiver === "function") {
          callee = receiver
          receiver = args[0]
          if (args[1] !== undefined && !Array.isArray(args[1])) return unsupported(node)
          args = args[1] === undefined ? [] : [...args[1]]
        }
        const hooked = this.host.call(callee, receiver, args, { node, construct: false })
        if (hooked) return hooked.value
      }
      if (!this.captured.has(callee)) {
        const result = this.host.native?.(callee, receiver, args)
        if (result) return result.value
        args.forEach(observable)
      }
      return Reflect.apply(callee, receiver, args)
    }
    if (ts.isConditionalExpression(node)) {
      return truth(ev(node.condition)) ? ev(node.whenTrue) : ev(node.whenFalse)
    }
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      const ref = this.ref(node.operand, env)
      const a = ref.get()
      observable(a)
      if (node.operator === K.ExclamationToken) return !truth(a)
      if (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) {
        const b = add(a, node.operator === K.PlusPlusToken ? 1 : -1)
        ref.put(b)
        return ts.isPrefixUnaryExpression(node) ? b : a
      }
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind
      const ref = this.ref(node.left, env)
      if (op === K.EqualsToken) {
        const b = ev(node.right)
        ref.put(b)
        return b
      }
      const a = ref.get()
      observable(a)
      if (op === K.AmpersandAmpersandToken) return truth(a) ? ev(node.right) : a
      if (op === K.BarBarToken) {
        return a instanceof Term
          ? path.le(1, a) || path.le(a, -1)
            ? a
            : ev(node.right)
          : a || ev(node.right)
      }
      if (op === K.QuestionQuestionToken) return a ?? ev(node.right)
      if (
        op === K.QuestionQuestionEqualsToken || op === K.BarBarEqualsToken || op === K.AmpersandAmpersandEqualsToken
      ) {
        const keeps = op === K.QuestionQuestionEqualsToken ? a != null : truth(a) === (op === K.BarBarEqualsToken)
        if (keeps) return a
        const b = ev(node.right)
        ref.put(b)
        return b
      }
      const b = observable(ev(node.right))
      if (a instanceof Term || b instanceof Term) {
        const le = (x: Integer, y: Integer) => path.le(x, y)
        if (op === K.AmpersandToken && Number.isInteger(b) && b >= 0 && b <= 0x7fffffff) {
          const bits = new Term("bits" + this.fresh++)
          path.assume(0, bits)
          path.assume(bits, b)
          return bits
        }
        switch (op) {
          case K.LessThanToken:
            return !le(b, a)
          case K.LessThanEqualsToken:
            return le(a, b)
          case K.GreaterThanToken:
            return !le(a, b)
          case K.GreaterThanEqualsToken:
            return le(b, a)
          case K.ExclamationEqualsEqualsToken:
          case K.EqualsEqualsEqualsToken: {
            const equal = this.equal(a, b)
            return op === K.EqualsEqualsEqualsToken ? equal : !equal
          }
          case K.PlusToken:
            return add(a, b)
          case K.MinusToken:
            return add(a, -b)
        }
        return unsupported(node)
      }
      switch (op) {
        case K.EqualsEqualsToken:
          if (b === null) return a == null
          return unsupported(node)
        case K.EqualsEqualsEqualsToken:
          return a === b
        case K.ExclamationEqualsEqualsToken:
          return a !== b
        case K.LessThanToken:
          return a < b
        case K.GreaterThanToken:
          return a > b
        case K.GreaterThanEqualsToken:
          return a >= b
        case K.LessThanEqualsToken:
          return a <= b
        case K.PlusToken:
          return a + b
        case K.MinusToken:
          return a - b
        case K.AsteriskToken:
          return a * b
        case K.CaretToken:
          return a ^ b
        case K.BarToken:
          return a | b
        case K.AmpersandToken:
          return a & b
        case K.GreaterThanGreaterThanToken:
          return a >> b
        case K.GreaterThanGreaterThanGreaterThanToken:
          return a >>> b
        case K.InKeyword:
          if (b === null || (typeof b !== "object" && typeof b !== "function")) this.typeError("in on a primitive")
          return a in b
      }
    }
    return unsupported(node)
  }
}
