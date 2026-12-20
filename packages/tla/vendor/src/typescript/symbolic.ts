import ts from "@typescript/typescript6";
import { posix } from "node:path";
import { createRequire } from "node:module";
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

// SSA loop parameters are separate from the concrete prefix. Every
// pre-existing mutable binding participates in the frame check.
class Slot {
  constructor(readonly initial: Value) {}
}
class Frame {
  readonly locals = new Map<Slot, Value>();
  constructor(readonly index: Term, readonly path: Path, roots: Map<Slot, Value>) {
    for (const [slot, entry] of roots) {
      const value = slot.initial === 0 && entry === 1 ? add(index, 1) : entry;
      this.locals.set(slot, value);
      path.step("bind", slot, "phi", value);
    }
  }
}

class Env {
  private cells = new Map<string, Value>();
  constructor(
    readonly parent?: Env,
    readonly path: Path | undefined = parent?.path,
  ) {
    this.state = parent?.state ?? { slots: new Map() };
  }
  readonly mutable = new Map<string, Slot>();
  readonly state: { slots: Map<Slot, Value>; frame?: Frame };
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
    const slot = owner.mutable.get(name);
    const frame = owner.state.frame;
    if (slot && frame?.locals.has(slot)) {
      const value = frame.locals.get(slot);
      this.path!.step("load", slot, "phi", value);
      return value;
    }
    const value = owner.cells.get(name);
    this.path?.step("load", owner, name, value);
    return value;
  }
  write(name: string, value: Value) {
    const owner = this.owner(name);
    if (!owner) throw new Error("Unbound assignment " + name);
    const slot = owner.mutable.get(name);
    const frame = owner.state.frame;
    if (slot && frame?.locals.has(slot)) {
      this.path!.step("store", slot, "phi", value);
      frame.locals.set(slot, value);
      return;
    }
    if (!slot && frame) throw new Error("Unsupported non-local assignment in inductive step");
    if (slot) owner.state.slots.set(slot, value);
    this.path?.step("store", owner, name, value);
    owner.cells.set(name, value);
  }
}

export interface Semantics {
  path: Path;
  globals: Record<string, Value>;
  loop(activation: object): void;
  allocate?(values: Value[]): void;
  vector?(length: Term): Value[];
  native?(fn: Function, receiver: Value, args: Value[]): { value: Value } | undefined;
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
  constructor(readonly files: Pick<ReadonlyMap<string, string>, "get">) {}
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
        } else if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const spec of stmt.exportClause.elements) entries.set("export:" + spec.name.text, spec);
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
const shortCircuit = Symbol("optional chain");
const optionalResult = (node: ts.Expression) =>
  ts.isOptionalChain(node.parent) && node.parent.expression === node ? shortCircuit : undefined;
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
  private readonly captured = new WeakSet<Function>();
  private equal(a: Value, b: Value) {
    observable(a);
    observable(b);
    if (!(a instanceof Term || b instanceof Term)) return a === b;
    return (typeof a === "number" || a instanceof Term) &&
      (typeof b === "number" || b instanceof Term) &&
      this.host.path.le(a, b) && this.host.path.le(b, a);
  }

  private readonly roots = new Set<Env>();
  private fresh = 0;
  private induction = false;
  private iteration?: Env;
  // Derive affine candidates from scalar initialization. A candidate is
  // admitted only if every continuing path establishes its next instance.
  inductionHead(index: Term) {
    if (this.induction) throw new Error("Nested recurrence needs an additional invariant");
    this.induction = true;
    const scope = this.iteration;
    const path = this.host.path;
    const frames = Array.from(this.roots, ({ state }) => {
      const entries = new Map(state.slots);
      const frame = state.frame = new Frame(index, path, entries);
      return { entries, frame };
    });
    return (same: (a: Value, b: Value) => boolean) => {
      for (const { entries, frame } of frames) {
        for (const [slot, entry] of entries) {
          let next = frame.locals.get(slot);
          path.step("load", slot, "phi", next);
          if (scope && this.iteration && scope !== this.iteration) {
            for (const [key, binding] of scope.mutable)
              if (slot === binding) next = this.iteration.read(key);
          }
          if (slot.initial === 0 && entry === 1) path.equal("preserve affine parameter", next, add(index, 2));
          else if (!same(entry, next)) throw new Error("Unproved lexical frame condition: " + typeof entry + " to " + typeof next);
        }
      }
    };
  }

  private cache = new Map<string, Value>();
  private resolving = new Set<string>();
  constructor(
    readonly sources: Sources,
    readonly host: Semantics,
  ) {}

  exported(file: string, name: string): Value {
    const node = this.sources.get(file, name);
    const alias = this.sources.get(file, "export:" + name);
    if (alias && ts.isExportSpecifier(alias)) {
      if (alias.parent.parent.moduleSpecifier) return unsupported(alias);
      return this.load(file, (alias.propertyName ?? alias.name).text);
    }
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
      const specifier = imp.moduleSpecifier.text;
      const target = specifier.startsWith(".")
        ? posix.join(posix.dirname(file), specifier)
        : createRequire(file).resolve(specifier);
      value = ts.isImportSpecifier(node)
        ? this.exported(target, (node.propertyName ?? node.name).text)
        : new Proxy(Object.create(null), { get: (_, key) => this.exported(target, String(key)) });
    } else {
      const env = new Env(undefined, this.host.path);
      this.roots.add(env);
      if (ts.isVariableDeclaration(node))
        value = node.initializer ? this.expr(node.initializer, env) : undefined;
      else if (ts.isFunctionDeclaration(node)) value = this.fn(node, env);
      else if (ts.isClassDeclaration(node)) {
        const ctor = node.members.find(ts.isConstructorDeclaration);
        const fields = node.members.filter(ts.isPropertyDeclaration).filter(m =>
          !ts.getModifiers(m)?.some(t => t.kind === K.DeclareKeyword));
        if (fields.some(m => !ts.isIdentifier(m.name) || ts.getModifiers(m)?.some(t => t.kind === K.StaticKeyword)))
          return unsupported(node);
        const base = node.heritageClauses?.find((c) => c.token === K.ExtendsKeyword);
        if (base) {
          if (!ctor || fields.some(m => m.initializer)) return unsupported(node);
          // Only constructors that initialize the receiver with a leading
          // super call. Reject replacement receivers and field initializers.
          const first = ctor.body?.statements[0];
          if (!first || !ts.isExpressionStatement(first) || !ts.isCallExpression(first.expression) ||
              first.expression.expression.kind !== K.SuperKeyword) return unsupported(ctor);
          const parent = this.expr(base.types[0]!.expression, env);
          if (!this.captured.has(parent)) return unsupported(base);
          env.bind("super", parent);
        }
        const construct = ctor && this.fn(ctor, env);
        if (fields.some(f => f.initializer) || !construct) {
          const vm = this;
          value = function(this: Value, ...args: Value[]) {
            const local = new Env(env);
            local.bind("this", this);
            for (const f of fields) Object.defineProperty(this, f.name.getText(), {
              value: f.initializer ? vm.expr(f.initializer, local) : undefined,
              writable: true, enumerable: true, configurable: true,
            });
            if (construct) return Reflect.apply(construct, this, args);
          };
          this.captured.add(value);
        } else value = construct;
        if (base) Object.setPrototypeOf(value.prototype, env.read("super").prototype);
        for (const member of node.members) {
          if (ts.isClassStaticBlockDeclaration(member)) return unsupported(member);
          if (!(ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) ||
                ts.isSetAccessorDeclaration(member)) || !member.body) continue;
          const key = ts.isComputedPropertyName(member.name)
            ? this.expr(member.name.expression, env)
            : member.name.getText();
          const target = ts.getModifiers(member)?.some((m) => m.kind === K.StaticKeyword)
            ? value : value.prototype;
          const fn = this.fn(member, env);
          const descriptor = ts.isGetAccessorDeclaration(member) ? { get: fn }
            : ts.isSetAccessorDeclaration(member) ? { set: fn }
            : { value: fn, writable: true };
          Object.defineProperty(target, key, { ...descriptor, configurable: true });
        }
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

      return value;
    };
    this.captured.add(invoke);
    this.host.path.step("closure", invoke, location, env);
    return invoke;
  }

  private declarations(list: ts.VariableDeclarationList, env: Env) {
    if (!(list.flags & ts.NodeFlags.BlockScoped)) return unsupported(list);
    for (const d of list.declarations) {
      if (!ts.isIdentifier(d.name)) return unsupported(d);
      const value = d.initializer ? this.expr(d.initializer, env) : undefined;
      env.bind(d.name.text, value);
      if (list.flags & ts.NodeFlags.Let) {
        const slot = new Slot(value);
        env.mutable.set(d.name.text, slot);
        env.state.slots.set(slot, value);
      }
    }
  }

  private statements(nodes: readonly ts.Statement[], env: Env): Flow | undefined {
    for (const node of nodes) if (ts.isFunctionDeclaration(node) && node.name) env.bind(node.name.text, this.fn(node,env));
    for (const node of nodes) {
      const flow = this.statement(node, env);
      if (flow) return flow;
    }
  }

  private statement(node: ts.Statement, env: Env): Flow | undefined {
    if (ts.isEmptyStatement(node) || ts.isFunctionDeclaration(node)) return;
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
      const activation = {};
      for (;;) {
        this.host.path.step("head", node.getStart(), scope);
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
          for (const d of list.declarations) {
            const name = d.name.getText();
            const value = scope.read(name);
            next.bind(name, value);
            if (list.flags & ts.NodeFlags.Let) {
              const slot = new Slot(value);
              next.mutable.set(name,slot);
              next.state.slots.set(slot,value);
            }
          }
          scope = next;
        }
        if (ts.isForStatement(node) && node.incrementor) this.expr(node.incrementor, scope);
        this.iteration = scope;
        this.host.loop(activation);
      }
    } else return unsupported(node);
  }

  private ref(node: ts.Expression, env: Env) {
    if (ts.isIdentifier(node))
      return {
        receiver: undefined,
        get: () => this.expr(node, env),
        put: (x: Value) => {
          if (env.owner(node.text)) return env.write(node.text, x);
          const file = node.getSourceFile().fileName;
          const decl = this.sources.get(file, node.text);
          if (!decl || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Let))
            return unsupported(node);
          if (this.induction) return unsupported(node);
          this.load(file, node.text);
          this.cache.set(file + "#" + node.text, x);
          this.host.path.step("store", this.cache, file + "#" + node.text, x);
        },
      };
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const receiver = observable(this.expr(node.expression, env));
      if (receiver === shortCircuit || (node.questionDotToken && receiver == null)) {
        return { receiver: shortCircuit, get: () => optionalResult(node), put: () => unsupported(node) };
      }
      const key = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : this.expr(node.argumentExpression, env);
      return {
        receiver,
        get: () => this.host.read(receiver, key),
        put: (x: Value) => {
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
        return value;
      }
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
      this.host.allocate?.(values);
      return values;
    }
    if (ts.isNewExpression(node)) {
      const ctor = ev(node.expression);
      const args = node.arguments?.map(ev) ?? [];
      if (ctor === Array && args.length === 1 && args[0] instanceof Term) {
        if (!this.host.vector) return unsupported(node);
        return this.host.vector(args[0]);
      }
      if (!this.captured.has(ctor)) args.forEach(observable);
      return Reflect.construct(ctor, args);
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === K.SuperKeyword) {
        const result = Reflect.apply(env.read("super"), env.read("this"), node.arguments.map(ev));
        if (result !== undefined) return unsupported(node);
        return env.read("this");
      }
      const ref = this.ref(node.expression, env);
      if (ref.receiver === shortCircuit) return optionalResult(node);
      const fn = ref.get();
      if (fn === shortCircuit || (node.questionDotToken && fn == null)) return optionalResult(node);
      if (typeof fn !== "function") return unsupported(node);
      const args = node.arguments.map(ev);
      if (fn === Math.trunc && args[0] instanceof Term) return args[0];
      if ((fn === Math.min || fn === Math.max) && args.some((a) => a instanceof Term)) {
        if (!args.every((a) => a instanceof Term || Number.isSafeInteger(a))) return unsupported(node);
        return args.reduce((a, b) => path.le(a, b) === (fn === Math.min) ? a : b);
      }
      if (!this.captured.has(fn)) {
        const result = this.host.native?.(fn, ref.receiver, args);
        if (result) return result.value;
        args.forEach(observable);
      }
      return Reflect.apply(fn, ref.receiver, args);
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
      observable(a);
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
      if (a instanceof Term || b instanceof Term) {
        const le = (x: Integer, y: Integer) => path.le(x, y);
        if (op === K.AmpersandToken && Number.isInteger(b) && b >= 0 && b <= 0x7fffffff) {
          const bits = new Term("bits" + this.fresh++);
          path.assume(0, bits);
          path.assume(bits, b);
          return bits;
        }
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
