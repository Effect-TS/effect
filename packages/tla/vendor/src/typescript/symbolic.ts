import ts from "@typescript/typescript6";
import { posix } from "node:path";
import { createHash } from "node:crypto";
import { add, Path, Term, type Integer } from "./induction";

// A partial evaluator for source proofs. Environments contain live cells.
// Native functions are only used for the selected runtime interface and
// ECMAScript operations on concrete data. A loop head can be an induction
// cut, including inside a closure called back by the runtime.
type Value = any;
// The host may pass tokens through source code, but only the host can
// interpret their contents. Native operations need explicit permission.
export class Opaque {
  constructor(readonly kind: string) {}
  [Symbol.toPrimitive](): never {
    throw new Error("Unsupported coercion of " + this.kind);
  }
}
function observable(value: Value) {
  if (value instanceof Opaque) throw new Error("Unsupported observation of " + value.kind);
  return value;
}

export class Env {
  private writable?: Set<string>;
  // Seal every ancestor, including cells that the harness never names.
  // Exceptions belong to a particular activation, not a spelling.
  frame(names: readonly string[]) {
    for (let e: Env | undefined = this; e; e = e.parent) e.writable ??= new Set();
    for (const name of names) {
      const owner = this.owner(name);
      if (!owner) throw new Error("Missing frame cell " + name);
      owner.writable!.add(name);
    }
  }
  private cells = new Map<string, Value>();
  constructor(
    readonly parent?: Env,
    readonly path: Path | undefined = parent?.path,
  ) {}
  bind(name: string, value: Value) {
    this.path?.step("bind", this, name, value);
    this.cells.set(name, value);
  }
  owner(name: string): Env | undefined {
    return this.cells.has(name) ? this : this.parent?.owner(name);
  }
  read(name: string): Value {
    const owner = this.owner(name);
    if (!owner) throw new Error("Unbound " + name);
    const value = owner.cells.get(name);
    this.path?.step("load", owner, name, value);
    return value;
  }
  expect(label: string, name: string, expected: Value) {
    const owner = this.owner(name);
    if (!owner || !this.path) throw new Error("Unbound expectation " + name);
    if (owner.cells.get(name) !== expected) this.path.fail(label);
    this.path.expect(label, owner, name, expected);
  }
  write(name: string, value: Value, kind = "induction") {
    const owner = this.owner(name);
    if (!owner) throw new Error("Unbound assignment " + name);
    if (kind === "store" && owner.writable && !owner.writable.has(name))
      throw new Error("Unsupported write to captured cell " + name);
    this.path?.step(kind, owner, name, value);
    owner.cells.set(name, value);
  }
}

export interface Semantics {
  path: Path;
  runtime: ReadonlyMap<string, Value>;
  globals: Record<string, Value>;
  loop(node: ts.IterationStatement, env: Env): void;
  has?(key: Opaque, object: Value): boolean;
  assign?(env: Env, target: ts.Identifier): void;
  native?(fn: Function, receiver: Value, args: Value[], node: ts.CallExpression): boolean;
  read(object: Value, key: Value): Value;
  write(object: Value, key: Value, value: Value): void;
}

export class Sources {
  private checked = new WeakSet<ts.Node>();
  validate(body: ts.Node) {
    if (this.checked.has(body)) return;
    this.checked.add(body);
    const visit = (n: ts.Node) => {
      if (ts.isTypeNode(n)) return;
      if (
        ts.isStatement(n) &&
        !(
          ts.isBlock(n) ||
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
      )
        unsupported(n);
      if (
        ts.isAwaitExpression(n) ||
        ts.isYieldExpression(n) ||
        ts.isDeleteExpression(n) ||
        ts.isTaggedTemplateExpression(n) ||
        ts.isCommaListExpression(n) ||
        ts.isJsxElement(n) ||
        ts.isJsxSelfClosingElement(n) ||
        ts.isRegularExpressionLiteral(n)
      )
        unsupported(n);
      ts.forEachChild(n, visit);
    };
    visit(body);
  }
  private modules = new Map<string, Map<string, ts.Node>>();
  constructor(readonly files: ReadonlyMap<string, string>) {}
  revision() {
    const hash = createHash("sha256");
    for (const file of [...this.modules.keys()].sort())
      hash.update(JSON.stringify([file, this.files.get(file)]));
    return hash.digest("hex");
  }
  get(file: string, name: string) {
    let entries = this.modules.get(file);
    if (!entries) {
      const source = this.files.get(file);
      if (!source) throw new Error("Missing module " + file);
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      if ((tree as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length)
        throw new Error("Syntax error in " + file);
      this.modules.set(file, (entries = new Map()));
      for (const stmt of tree.statements) {
        if (ts.isVariableStatement(stmt)) {
          for (const d of stmt.declarationList.declarations) entries.set(d.name.getText(), d);
        } else if (ts.isImportDeclaration(stmt)) {
          const names = stmt.importClause?.namedBindings;
          if (names && ts.isNamedImports(names))
            for (const spec of names.elements) entries.set(spec.name.text, spec);
          if (names && ts.isNamespaceImport(names)) entries.set(names.name.text, names);
        } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
          entries.set(stmt.name.text, stmt);
        } else if (
          ts.isExpressionStatement(stmt) &&
          ts.isBinaryExpression(stmt.expression) &&
          stmt.expression.operatorToken.kind === K.EqualsToken
        ) {
          entries.set(stmt.expression.left.getText(), stmt.expression);
        }
      }
    }
    return entries.get(name);
  }
}

const K = ts.SyntaxKind;
const unsupported = (node: ts.Node): never => {
  throw new Error(
    "Unsupported " +
      ts.SyntaxKind[node.kind] +
      " in " +
      node.getSourceFile().fileName +
      ": " +
      node.getText().slice(0, 180),
  );
};
type Flow = { kind: "return" | "break" | "continue"; value?: Value };
const truth = (value: Value): boolean => {
  if (value instanceof Term) throw new Error("Implicit symbolic truth test");
  return !!observable(value);
};

export class Evaluator {
  readonly captured = new WeakMap<Function, Env>();
  readonly entering = new WeakMap<Function, () => void>();
  private constructing = new WeakSet<object>();
  initializing(obj: object) {
    return this.constructing.has(obj);
  }
  private isolated?: {
    env: Env;
    stable: ReadonlyMap<string, Value>;
    member: Value;
    operation: Function;
  };
  // Check an arbitrary invocation pointwise. Only the member operation
  // and reads of invariant captures are permitted in the callback.
  pointwise(fn: Function, member: Value, stable: ReadonlyMap<string, Value>, operation: Function) {
    const env = this.captured.get(fn);
    if (!env || this.isolated || fn === operation) throw new Error("Unsupported pointwise callback");
    const body = this.bodies.get(fn);
    if (!body || !ts.isArrowFunction(body.parent) || body.parent.parameters.length !== 1)
      throw new Error("Unsupported pointwise callback signature");
    this.isolated = { env, stable, operation, member };
    try {
      fn(member);
    } finally {
      this.isolated = undefined;
    }
  }

  private equal(a: Value, b: Value) {
    observable(a);
    observable(b);
    if (!(a instanceof Term || b instanceof Term)) return a === b;
    return (typeof a === "number" || a instanceof Term) &&
      (typeof b === "number" || b instanceof Term) &&
      this.host.path.le(a, b) && this.host.path.le(b, a);
  }

  private callSite?: ts.CallExpression;
  private bodies = new WeakMap<Function, ts.ConciseBody>();

  // Pointwise collection reductions cannot supply an index or array.
  requireUnaryArrow(fn: Function) {
    const arrow = this.bodies.get(fn)?.parent;
    if (!arrow || !ts.isArrowFunction(arrow) || arrow.parameters.length !== 1 ||
        !ts.isIdentifier(arrow.parameters[0]!.name) || arrow.parameters[0]!.dotDotDotToken)
      throw new Error("Unsupported indexed collection callback");
  }

  // A recursive cut is sound only when the caller has no work left.
  requireTailCall(caller: Function) {
    const call = this.callSite;
    const body = this.bodies.get(caller);
    if (
      !call ||
      !body ||
      !ts.isBlock(body) ||
      !ts.isExpressionStatement(call.parent) ||
      body.statements.at(-1) !== call.parent
    )
      throw new Error("Unsupported non-tail recursive cut");
  }
  requireReturnedCall() {
    if (!this.callSite || !ts.isReturnStatement(this.callSite.parent))
      throw new Error("Unsupported continuation after cut");
  }
  private cache = new Map<string, Value>();
  private resolving = new Set<string>();
  constructor(
    readonly sources: Sources,
    readonly host: Semantics,
  ) {}

  exported(file: string, name: string): Value {
    const node = this.sources.get(file, name);
    if (!node) throw new Error("Missing export " + file + "#" + name);
    const decl = ts.isVariableDeclaration(node) ? node.parent.parent : node;
    if (
      !ts.canHaveModifiers(decl) ||
      !ts.getModifiers(decl)?.some((m) => m.kind === K.ExportKeyword)
    )
      return unsupported(decl);
    return this.load(file, name);
  }

  load(file: string, name: string): Value {
    const id = file + "#" + name;
    if (this.cache.has(id)) return this.cache.get(id);
    if (this.resolving.has(id)) throw new Error("Cyclic initializer " + id);
    this.resolving.add(id);
    const node = this.sources.get(file, name);
    if (!node) throw new Error("Unresolved " + id);
    let value: Value;
    if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) {
      const imp = ts.findAncestor(node, ts.isImportDeclaration);
      if (!imp || !ts.isStringLiteral(imp.moduleSpecifier)) return unsupported(node);
      const target = posix.join(posix.dirname(file), imp.moduleSpecifier.text);
      value = ts.isImportSpecifier(node)
        ? this.exported(target, (node.propertyName ?? node.name).text)
        : new Proxy(Object.create(null), { get: (_, key) => this.exported(target, String(key)) });
    } else if (this.host.runtime.has(id)) {
      value = this.host.runtime.get(id);
    } else {
      const env = new Env(undefined, this.host.path);
      if (ts.isVariableDeclaration(node) && node.initializer)
        value = this.expr(node.initializer, env);
      else if (ts.isFunctionDeclaration(node)) value = this.fn(node, env);
      else if (ts.isClassDeclaration(node)) {
        const ctor = node.members.find(ts.isConstructorDeclaration);
        if (!ctor || node.members.some((m) => ts.isPropertyDeclaration(m) && m.initializer))
          return unsupported(node);
        const base = node.heritageClauses?.find((c) => c.token === K.ExtendsKeyword);
        if (base) {
          // Only constructors that initialize the receiver with a leading
          // super call. Reject replacement receivers and field initializers.
          const first = ctor.body?.statements[0];
          if (!first || !ts.isExpressionStatement(first) || !ts.isCallExpression(first.expression) ||
              first.expression.expression.kind !== K.SuperKeyword) return unsupported(ctor);
          const parent = this.expr(base.types[0]!.expression, env);
          if (!this.captured.has(parent)) return unsupported(base);
          env.bind("super", parent);
        }
        value = this.fn(ctor, env);
        if (base) Object.setPrototypeOf(value.prototype, env.read("super").prototype);
      } else return unsupported(node);
      const proto = this.sources.get(file, name + ".prototype");
      if (proto && ts.isBinaryExpression(proto) && proto.operatorToken.kind === K.EqualsToken)
        value.prototype = this.expr(proto.right, env);
    }
    this.cache.set(id, value);
    this.resolving.delete(id);
    return value;
  }

  private fn(node: ts.FunctionLikeDeclaration, env: Env) {
    const vm = this;
    if (
      !node.body ||
      node.asteriskToken ||
      ts.getModifiers(node)?.some((m) => m.kind === K.AsyncKeyword)
    )
      return unsupported(node);
    const body = node.body;
    this.sources.validate(body);
    const location = node.getSourceFile().fileName + ":" + node.getStart();
    const invoke = function (this: Value, ...args: Value[]) {
      if (new.target) vm.constructing.add(this);
      vm.entering.get(invoke)?.();
      const scope = new Env(env);
      vm.host.path.step("call", invoke, scope, env, ...args);
      if (!ts.isArrowFunction(node)) {
        scope.bind("this", this);
        scope.bind("arguments", args);
      }
      let i = 0;
      for (const p of node.parameters) {
        if (!ts.isIdentifier(p.name) || p.dotDotDotToken) return unsupported(p);
        if (p.name.text !== "this") {
          const arg = args[i++];
          const bound = arg === undefined && p.initializer ? vm.expr(p.initializer, scope) : arg;
          scope.bind(p.name.text, bound);
        }
      }
      const value = ts.isBlock(body)
        ? vm.statements(body.statements, scope)?.value
        : vm.expr(body, scope);
      vm.host.path.step("return", invoke, value);
      if (new.target) vm.constructing.delete(this);

      return value;
    };
    this.captured.set(invoke, env);
    this.bodies.set(invoke, body);
    this.host.path.step("closure", invoke, location, env);
    return invoke;
  }

  private declarations(list: ts.VariableDeclarationList, env: Env) {
    if (!(list.flags & ts.NodeFlags.BlockScoped)) return unsupported(list);
    for (const d of list.declarations) {
      if (!ts.isIdentifier(d.name)) return unsupported(d);
      env.bind(d.name.text, d.initializer ? this.expr(d.initializer, env) : undefined);
    }
  }

  private statements(nodes: readonly ts.Statement[], env: Env): Flow | undefined {
    for (const node of nodes) {
      const flow = this.statement(node, env);
      if (flow) return flow;
    }
  }

  private statement(node: ts.Statement, env: Env): Flow | undefined {
    if (ts.isBlock(node)) return this.statements(node.statements, new Env(env));
    if (ts.isVariableStatement(node)) this.declarations(node.declarationList, env);
    else if (ts.isExpressionStatement(node)) this.expr(node.expression, env);
    else if (ts.isReturnStatement(node))
      return { kind: "return", value: node.expression && this.expr(node.expression, env) };
    else if (ts.isIfStatement(node)) {
      if (truth(this.expr(node.expression, env))) return this.statement(node.thenStatement, env);
      if (node.elseStatement) return this.statement(node.elseStatement, env);
    } else if (ts.isSwitchStatement(node)) {
      const target = this.expr(node.expression, env);
      let active = false;
      for (const c of node.caseBlock.clauses) {
        if (!ts.isCaseClause(c)) return unsupported(c);
        active ||= this.equal(target, this.expr(c.expression, env));
        if (active) {
          const flow = this.statements(c.statements, env);
          if (flow) return flow.kind === "break" ? undefined : flow;
        }
      }
    } else if (ts.isBreakStatement(node) && !node.label) {
      this.host.path.step("break", node.getStart());
      return { kind: "break" };
    } else if (ts.isContinueStatement(node) && !node.label) {
      this.host.path.step("continue", node.getStart());
      return { kind: "continue" };
    } else if (ts.isTryStatement(node)) {
      // The admitted data and host operations are total. Never let a source
      // catch swallow a translation failure, proof failure or induction cut.
      const completion = this.statement(node.tryBlock, env);
      return (node.finallyBlock && this.statement(node.finallyBlock, env)) ?? completion;
    } else if (ts.isForOfStatement(node) || ts.isForStatement(node) || ts.isWhileStatement(node)) {
      let scope = new Env(env);
      const init = ts.isWhileStatement(node) ? undefined : node.initializer;
      if (init && !ts.isVariableDeclarationList(init)) return unsupported(init);
      const list = init && ts.isVariableDeclarationList(init) ? init : undefined;
      if (list) this.declarations(list, scope);
      const iterator = ts.isForOfStatement(node)
        ? this.expr(node.expression, env)[Symbol.iterator]()
        : undefined;
      for (;;) {
        this.host.path.step("head", node.getStart(), scope);
        this.host.loop(node, scope);
        if (ts.isForOfStatement(node)) {
          if (node.awaitModifier || !list || list.declarations.length !== 1)
            return unsupported(node);
          const next = iterator.next();
          if (next.done) break;
          scope.bind(list.declarations[0]!.name.getText(), next.value);
        } else {
          const condition = ts.isWhileStatement(node) ? node.expression : node.condition;
          if (condition && !truth(this.expr(condition, scope))) break;
        }
        const flow = this.statement(node.statement, scope);
        if (flow?.kind === "return") return flow;
        if (flow?.kind === "break") break;
        if (list) {
          const next = new Env(env);
          for (const d of list.declarations)
            next.bind(d.name.getText(), scope.read(d.name.getText()));
          scope = next;
        }
        if (ts.isForStatement(node) && node.incrementor) this.expr(node.incrementor, scope);
      }
    } else return unsupported(node);
  }

  private ref(node: ts.Expression, env: Env) {
    if (ts.isIdentifier(node))
      return {
        receiver: undefined,
        get: () => this.expr(node, env),
        put: (x: Value) => {
          if (this.isolated) return unsupported(node);
          this.host.assign?.(env, node);
          env.write(node.text, x, "store");
        },
      };
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const receiver = observable(this.expr(node.expression, env));
      const key = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : this.expr(node.argumentExpression, env);
      if (this.isolated && receiver === this.isolated.member && key !== "interruptUnsafe")
        return unsupported(node);
      return {
        receiver,
        get: () =>
          node.questionDotToken && receiver == null ? undefined : this.host.read(receiver, key),
        put: (x: Value) => {
          if (this.isolated) return unsupported(node);
          this.host.path.step("store", receiver, key, x);
          this.host.write(receiver, key, x);
        },
      };
    }
    return { receiver: undefined, get: () => this.expr(node, env), put: () => unsupported(node) };
  }

  private expr(node: ts.Expression, env: Env): Value {
    const ev = (e: ts.Expression) => this.expr(e, env);
    const path = this.host.path;
    if (
      ts.isAsExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node)
    )
      return ev(node.expression);
    if (ts.isIdentifier(node)) {
      if (env.owner(node.text)) {
        const value = env.read(node.text);
        if (this.isolated && this.isolated.env.owner(node.text) === env.owner(node.text) &&
            (!this.isolated.stable.has(node.text) || this.isolated.stable.get(node.text) !== value))
          return unsupported(node);
        return value;
      }
      if (this.isolated) return unsupported(node);
      const file = node.getSourceFile().fileName;
      if (this.sources.get(file, node.text)) return this.load(file, node.text);
      if (Object.hasOwn(this.host.globals, node.text)) return this.host.globals[node.text];
      return unsupported(node);
    }
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword)
      return node.kind === K.TrueKeyword;
    if (node.kind === K.NullKeyword) return null;
    if (node.kind === K.ThisKeyword) return env.read("this");
    if (ts.isVoidExpression(node)) return void ev(node.expression);
    if (ts.isTypeOfExpression(node)) return typeof observable(ev(node.expression));
    if (ts.isTemplateExpression(node))
      return (
        node.head.text + node.templateSpans.map((s) => ev(s.expression) + s.literal.text).join("")
      );
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return this.fn(node, env);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      return this.ref(node, env).get();
    if (ts.isObjectLiteralExpression(node)) {
      const result: Value = {};
      for (const p of node.properties) {
        if (ts.isSpreadAssignment(p)) {
          Object.assign(result, observable(ev(p.expression)));
          continue;
        }
        const key = ts.isComputedPropertyName(p.name) ? ev(p.name.expression) : p.name.getText();
        if (ts.isPropertyAssignment(p)) result[key] = ev(p.initializer);
        else if (ts.isShorthandPropertyAssignment(p)) result[key] = ev(p.name);
        else if (ts.isMethodDeclaration(p)) result[key] = this.fn(p, env);
        else if (ts.isGetAccessorDeclaration(p))
          Object.defineProperty(result, key, {
            get: this.fn(p, env),
            enumerable: true,
            configurable: true,
          });
        else return unsupported(p);
      }
      return result;
    }
    if (ts.isArrayLiteralExpression(node)) {
      const values: Value[] = [];
      for (const element of node.elements) {
        if (ts.isSpreadElement(element)) {
          for (const item of ev(element.expression)) values.push(item);
        } else values.push(ev(element));
      }
      return values;
    }
    if (ts.isNewExpression(node)) {
      if (this.isolated) return unsupported(node);
      const ctor = ev(node.expression);
      const args = node.arguments?.map(ev) ?? [];
      if (!this.captured.has(ctor)) args.forEach(observable);
      return Reflect.construct(ctor, args);
    }
    if (ts.isCallExpression(node) && !node.questionDotToken) {
      if (node.expression.kind === K.SuperKeyword) {
        const result = Reflect.apply(env.read("super"), env.read("this"), node.arguments.map(ev));
        if (result !== undefined) return unsupported(node);
        return env.read("this");
      }
      const ref = this.ref(node.expression, env);
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.questionDotToken &&
        ref.receiver == null
      )
        return undefined;
      const fn = ref.get();
      if (typeof fn !== "function") return unsupported(node);
      const args = node.arguments.map(ev);
      if (this.isolated && fn !== this.isolated.operation) return unsupported(node);
      if (!this.isolated && !this.captured.has(fn) && !this.host.native?.(fn, ref.receiver, args, node))
        args.forEach(observable);
      const previous = this.callSite;
      this.callSite = node;
      try {
        return Reflect.apply(fn, ref.receiver, args);
      } finally {
        this.callSite = previous;
      }
    }
    if (ts.isConditionalExpression(node))
      return truth(ev(node.condition)) ? ev(node.whenTrue) : ev(node.whenFalse);
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      const ref = this.ref(node.operand, env);
      const a = ref.get();
      observable(a);
      if (node.operator === K.ExclamationToken) return !truth(a);
      if (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) {
        const b = add(a, node.operator === K.PlusPlusToken ? 1 : -1);
        ref.put(b);
        return ts.isPrefixUnaryExpression(node) ? b : a;
      }
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      const ref = this.ref(node.left, env);
      if (op === K.EqualsToken) {
        const b = ev(node.right);
        ref.put(b);
        return b;
      }
      const a = ref.get();
      if (op !== K.InKeyword) observable(a);
      if (op === K.AmpersandAmpersandToken) return truth(a) ? ev(node.right) : a;
      if (op === K.BarBarToken)
        return a instanceof Term
          ? path.le(1, a) || path.le(a, -1)
            ? a
            : ev(node.right)
          : a || ev(node.right);
      if (op === K.QuestionQuestionToken) return a ?? ev(node.right);
      if (op === K.QuestionQuestionEqualsToken) {
        if (a != null) return a;
        const b = ev(node.right);
        ref.put(b);
        return b;
      }
      const b = observable(ev(node.right));
      if (op === K.InKeyword && a instanceof Opaque) {
        if (!this.host.has) return unsupported(node);
        return this.host.has(a, b);
      }
      if (a instanceof Term || b instanceof Term) {
        const le = (x: Integer, y: Integer) => path.le(x, y);
        switch (op) {
          case K.LessThanToken:
            return !le(b, a);
          case K.LessThanEqualsToken:
            return le(a, b);
          case K.GreaterThanToken:
            return !le(a, b);
          case K.GreaterThanEqualsToken:
            return le(b, a);
          case K.ExclamationEqualsEqualsToken:
          case K.EqualsEqualsEqualsToken: {
            const equal = this.equal(a, b);
            return op === K.EqualsEqualsEqualsToken ? equal : !equal;
          }
          case K.PlusToken:
            return add(a, b);
          case K.MinusToken:
            return add(a, -b);
        }
        return unsupported(node);
      }
      switch (op) {
        case K.EqualsEqualsToken:
          if (b === null) return a == null;
          return unsupported(node);
        case K.EqualsEqualsEqualsToken:
          return a === b;
        case K.ExclamationEqualsEqualsToken:
          return a !== b;
        case K.LessThanToken:
          return a < b;
        case K.GreaterThanToken:
          return a > b;
        case K.GreaterThanEqualsToken:
          return a >= b;
        case K.LessThanEqualsToken:
          return a <= b;
        case K.PlusToken:
          return a + b;
        case K.MinusToken:
          return a - b;
        case K.AsteriskToken:
          return a * b;
        case K.CaretToken:
          return a ^ b;
        case K.BarToken:
          return a | b;
        case K.AmpersandToken:
          return a & b;
        case K.GreaterThanGreaterThanToken:
          return a >> b;
        case K.GreaterThanGreaterThanGreaterThanToken:
          return a >>> b;
        case K.InKeyword:
          return a in b;
      }
    }
    return unsupported(node);
  }
}
