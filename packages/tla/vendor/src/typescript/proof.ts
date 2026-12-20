import ts from "@typescript/typescript6";
import { TlaTypeScriptError } from "../errors";
import { getPresent } from "../get-present";
import { hasModifier } from "./context";
import { createNames, getFreshName } from "./names";
import { isBooleanType, isNumberType } from "./proof-domains";
import {
  createTranslator,
  describe,
  MUTATORS,
  PROOF_NAMES,
  type Definition,
  type FunctionNode,
  type Operator,
  type ProofConstant,
  type ProofFunction,
  type ProofModule,
  type StateVariable,
} from "./proof-translate";
import { createLibrary, createProgram } from "./program";
import { createMemorySystem, getHostSystem } from "./system";

const Kind = ts.SyntaxKind;

interface CompileOptions {
  source: string;
  fileName?: string;
  libraries?: ReadonlyMap<string, string>;
  files?: ReadonlyMap<string, string>;
}

interface ProofContracts {
  /** Compose guarded actions through one invariant. Each action must
   * establish its postcondition and leave unlisted variables unchanged. */
  protocol?: {
    finished: string;
    ensures: string;
    decreases: string;
    actions: Readonly<Record<string, {
      requires: string;
      ensures: string;
      modifies: readonly string[];
      /** This input can occur but cannot be relied on to make progress. */
      optional?: boolean;
    }>>;
  };
  /** Name the pure ranking function and exit predicate for each single-loop action. */
  loops?: Readonly<Record<string, { decreases: string; ensures: string }>>;
}

interface ProofSpec {
  name: string;
  source: string;
}

const getWrittenRoot = (node: ts.Node): ts.Expression | undefined => {
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= Kind.FirstAssignment &&
    node.operatorToken.kind <= Kind.LastAssignment
  ) {
    return node.left;
  }
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === Kind.PlusPlusToken || node.operator === Kind.MinusMinusToken)
  ) {
    return node.operand;
  }
  return ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    MUTATORS.has(node.expression.name.text)
    ? node.expression.expression
    : undefined;
};

const getRootIdentifier = (node: ts.Expression): ts.Identifier | undefined =>
  ts.isIdentifier(node)
    ? node
    : ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isAsExpression(node)
      ? getRootIdentifier(node.expression)
      : undefined;

const isLiteralObject = (node: ts.Expression) =>
  ts.isArrayLiteralExpression(node) ||
  ts.isObjectLiteralExpression(node) ||
  ts.isNewExpression(node);

const getModuleName = (fileName: string) =>
  getFreshName(
    getPresent(fileName.split(/[\\/]/).at(-1)).replace(/\.(?:tla\.)?[cm]?[jt]sx?$/, ""),
    0,
  );

const formatList = (name: string, bullet: string, items: readonly string[]) =>
  items.length === 1
    ? `${name} == ${items[0]}`
    : `${name} == ${items.map((item) => `${bullet} ${item}`).join(`\n${" ".repeat(name.length + 4)}`)}`;

const formatBounds = (operator: Operator) =>
  operator.parameters.map((parameter) => `${parameter.name} \\in ${parameter.domain}`).join(", ");

const formatCall = (operator: Operator) =>
  operator.parameters.length === 0
    ? operator.name
    : `${operator.name}(${operator.parameters.map((parameter) => parameter.name).join(", ")})`;

const readProofModule = (sourceFile: ts.SourceFile, checker: ts.TypeChecker, program: ts.Program): ProofModule => {
  const getSymbol = (node: ts.Node) => getPresent(checker.getSymbolAtLocation(node));
  const written = new Set<ts.Symbol>();
  const findWritten = (node: ts.Node) => {
    const root = getWrittenRoot(node);
    const identifier = root === undefined ? undefined : getRootIdentifier(root);
    const symbol = identifier === undefined ? undefined : checker.getSymbolAtLocation(identifier);
    if (symbol !== undefined) written.add(symbol);
    ts.forEachChild(node, findWritten);
  };
  findWritten(sourceFile);
  const names = createNames(PROOF_NAMES);
  const variables: StateVariable[] = [];
  const constants = new Map<ts.Symbol, ProofConstant>();
  const declared: { symbol: ts.Symbol; name: string; node: FunctionNode; isExported: boolean; isRoot: boolean }[] =
    [];
  const addFunction = (name: ts.Identifier, node: FunctionNode, isExported: boolean, isRoot = true) => {
    if (node.asteriskToken !== undefined || hasModifier(node, Kind.AsyncKeyword)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${name.text}: it proves functions that are neither async nor generators`,
        node,
      );
    }
    declared.push({ symbol: getSymbol(name), name: names.getFresh(name.text), node, isExported, isRoot });
  };
  for (const statement of sourceFile.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) continue;
    if (ts.isFunctionDeclaration(statement)) {
      if (statement.name === undefined || statement.body === undefined) {
        throw new TlaTypeScriptError(
          "tla-ts can't prove a function without a name and a body",
          statement,
        );
      }
      addFunction(statement.name, statement, hasModifier(statement, Kind.ExportKeyword));
      continue;
    }
    if (ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)) continue;
    if (!ts.isVariableStatement(statement) || hasModifier(statement, Kind.DeclareKeyword)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove the top-level statement ${describe(statement)}: it proves let, const, function, interface and type declarations`,
        statement,
      );
    }
    const isExported = hasModifier(statement, Kind.ExportKeyword);
    const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
    for (const declaration of statement.declarationList.declarations) {
      const name = declaration.name;
      if (!ts.isIdentifier(name)) {
        throw new TlaTypeScriptError(
          "tla-ts can't prove a destructuring declaration: name each value",
          declaration,
        );
      }
      const initializer = declaration.initializer;
      if (
        initializer !== undefined &&
        (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
      ) {
        addFunction(name, initializer, isExported);
        continue;
      }
      if (isExported) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove the exported value ${name.text}: export functions, and keep the state in a let`,
          declaration,
        );
      }
      const symbol = getSymbol(name);
      const isState =
        !isConst ||
        (initializer !== undefined && isLiteralObject(initializer) && written.has(symbol));
      if (isState) {
        variables.push({
          symbol,
          name: names.getFresh(name.text),
          node: declaration,
          type: checker.getTypeAtLocation(name),
        });
      } else {
        constants.set(symbol, { symbol, name: names.getFresh(name.text), node: declaration });
      }
    }
  }
  // Index real function declarations from every implementation source in the
  // TypeScript program. Imported functions are dependencies, not proof entry
  // points, so they are never emitted as independent actions or invariants.
  for (const dependency of program.getSourceFiles()) {
    if (dependency === sourceFile || dependency.isDeclarationFile) continue;
    for (const statement of dependency.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
        addFunction(statement.name, statement, hasModifier(statement, Kind.ExportKeyword), false);
      }
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (
            ts.isIdentifier(declaration.name) &&
            declaration.initializer !== undefined &&
            (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))
          ) {
            addFunction(
              declaration.name,
              declaration.initializer,
              hasModifier(statement, Kind.ExportKeyword),
              false,
            );
          } else if (
            (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
            ts.isIdentifier(declaration.name) &&
            declaration.initializer !== undefined
          ) {
            const symbol = getSymbol(declaration.name);
            if (!constants.has(symbol)) {
              constants.set(symbol, {
                symbol,
                name: names.getFresh(declaration.name.text),
                node: declaration,
              });
            }
          }
        }
      }
    }
  }
  if (variables.length === 0) {
    throw new TlaTypeScriptError(
      "tla-ts finds no state to prove: declare the state with a top-level let",
      sourceFile,
    );
  }
  const stateSymbols = new Set(variables.map((variable) => variable.symbol));
  const declaredSymbols = new Set(declared.map((entry) => entry.symbol));
  const writes = new Map<ts.Symbol, boolean>();
  const callees = new Map<ts.Symbol, Set<ts.Symbol>>();
  for (const entry of declared) {
    const called = new Set<ts.Symbol>();
    let isWriting = false;
    const visit = (node: ts.Node) => {
      const root = getWrittenRoot(node);
      const identifier = root === undefined ? undefined : getRootIdentifier(root);
      if (identifier !== undefined && stateSymbols.has(getSymbol(identifier))) isWriting = true;
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const symbol = checker.getSymbolAtLocation(node.expression);
        if (symbol !== undefined && declaredSymbols.has(symbol)) called.add(symbol);
      }
      ts.forEachChild(node, visit);
    };
    visit(entry.node);
    writes.set(entry.symbol, isWriting);
    callees.set(entry.symbol, called);
  }
  let isChanged = true;
  while (isChanged) {
    isChanged = false;
    for (const [symbol, called] of callees) {
      if (writes.get(symbol) === true) continue;
      if ([...called].some((callee) => writes.get(callee) === true)) {
        writes.set(symbol, true);
        isChanged = true;
      }
    }
  }
  return {
    checker,
    variables,
    constants,
    functions: new Map(
      declared.map((entry) => [
        entry.symbol,
        { ...entry, isWriting: writes.get(entry.symbol) === true },
      ]),
    ),
    takenNames: new Set([
      ...variables.map((variable) => variable.name),
      ...[...constants.values()].map((constant) => constant.name),
      ...declared.map((entry) => entry.name),
    ]),
  };
};

const getReturnType = (checker: ts.TypeChecker, proofFunction: ProofFunction) =>
  checker.getSignatureFromDeclaration(proofFunction.node)?.getReturnType();

const printProofModule = (name: string, module: ProofModule, loops: NonNullable<ProofContracts["loops"]>, protocol: ProofContracts["protocol"]) => {
  const checker = module.checker;
  const translator = createTranslator(module);
  const functions = [...module.functions.values()].filter((functionNode) => functionNode.isRoot);
  const isInvariant = (proofFunction: ProofFunction) => {
    const returnType = getReturnType(checker, proofFunction);
    const returnsBoolean = returnType !== undefined && isBooleanType(returnType);
    if (returnsBoolean && proofFunction.isWriting && proofFunction.isExported) {
      throw new TlaTypeScriptError(
        `tla-ts can't tell whether ${proofFunction.name} is an action or an invariant: it returns a boolean, as an invariant does, and writes the state, as an action does. Return nothing from an action, and write no state in an invariant`,
        proofFunction.node,
      );
    }
    return proofFunction.isExported && !proofFunction.isWriting && returnsBoolean;
  };
  for (const constant of module.constants.values()) translator.defineConstant(constant);
  for (const proofFunction of functions) {
    if (!proofFunction.isWriting && !isInvariant(proofFunction))
      translator.defineOperator(proofFunction);
  }
  const contracts = new Map<string, { rank: string; post: string }>();
  for (const [key, contract] of Object.entries(loops)) {
    const action = functions.find((f) => f.symbol.name === key);
    const rank = functions.find((f) => f.symbol.name === contract.decreases);
    const post = functions.find((f) => f.symbol.name === contract.ensures);
    const rankType = rank && getReturnType(checker, rank);
    const postType = post && getReturnType(checker, post);
    if (
      !action?.isExported || !action.isWriting || action.node.parameters.length !== 0 ||
      !rank || rank.isWriting || rank.node.parameters.length !== 0 || !rankType || !isNumberType(rankType) ||
      !post || post.isWriting || post.node.parameters.length !== 0 || !postType || !isBooleanType(postType)
    ) {
      throw new TlaTypeScriptError(
        "Expected a parameterless exported action, pure numeric measure and pure boolean postcondition for " + key,
        action?.node ?? module.variables[0].node,
      );
    }
    contracts.set(action.name, { rank: rank.name, post: post.name });
  }
  const entries = functions.filter((f) => f.isExported && f.isWriting);
  const guards = new Map<string, string>();
  const progress = new Set<string>();
  const summaries: Array<{ action: string; post: string; frame: string[] }> = [];
  const predicate = (key: string, numeric = false) => {
    const f = functions.find((f) => f.symbol.name === key);
    const type = f && getReturnType(checker, f);
    if (!f || f.isExported || f.isWriting || f.node.parameters.length || !type ||
        !(numeric ? isNumberType(type) : isBooleanType(type))) {
      throw new TlaTypeScriptError("Expected a private, pure zero-argument contract function: " + key,
        f?.node ?? module.variables[0].node);
    }
    return f.name;
  };
  if (protocol) {
    if (contracts.size || !entries.length || entries.length !== Object.keys(protocol.actions).length) {
      throw new TlaTypeScriptError("Give every protocol action a contract and use no loop contracts", module.variables[0].node);
    }
    for (const f of entries) {
      const key = f.symbol.name;
      const spec = protocol.actions[key];
      if (!Object.hasOwn(protocol.actions, key) || f.node.parameters.length) {
        throw new TlaTypeScriptError("Expected a contract for a parameterless action: " + key, f.node);
      }
      const fields = new Map(module.variables.map((v) => [v.symbol.name, v.name]));
      for (const field of spec.modifies) {
        if (!fields.delete(field)) throw new TlaTypeScriptError("Unknown or duplicate state variable: " + field, f.node);
      }
      const guard = predicate(spec.requires);
      guards.set(f.name, guard);
      if (!spec.optional) progress.add(guard);
      summaries.push({ action: f.name, post: predicate(spec.ensures), frame: [...fields.values()] });
    }
  }
  const actions = entries.map((f) => translator.getAction(f, contracts.has(f.name), guards.get(f.name)));
  const invariantDefinitions: Definition[] = [];
  const invariants = functions
    .filter(isInvariant)
    .map((proofFunction) => translator.defineOperator(proofFunction, invariantDefinitions));
  const helpers = translator.getHelperDefinitions();
  const definitionNames = [...helpers, ...translator.definitions, ...invariantDefinitions].map(
    (definition) => definition.name,
  );
  const variableNames = module.variables.map((variable) => variable.name);
  const formatDefs = (...names: string[]) => `DEF ${[...names, ...definitionNames].join(", ")}`;
  const invariantTexts = invariants.map((invariant) =>
    invariant.parameters.length === 0
      ? invariant.name
      : `\\A ${formatBounds(invariant)} : ${formatCall(invariant)}`,
  );
  const steps = [
    ...actions.map((action, index) => {
      const assumed =
        action.parameters.length === 0
          ? action.name
          : `NEW ${action.parameters.map((parameter) => `${parameter.name} \\in ${parameter.domain}`).join(", NEW ")}, ${formatCall(action)}`;
      return `  <2>${index + 1}. ASSUME ${assumed} PROVE Inv'\n    BY <2>${index + 1} ${formatDefs("Inv", "TypeOK", action.name, "vars")}`;
    }),
    `  <2>${actions.length + 1}. CASE UNCHANGED vars\n    BY <2>${actions.length + 1} ${formatDefs("Inv", "TypeOK", "vars")}`,
  ];
  const obligations: string[] = [];
  if (protocol) {
    const rank = predicate(protocol.decreases, true);
    const finished = predicate(protocol.finished);
    const postcondition = predicate(protocol.ensures);
    const enabled = [...new Set(guards.values())].join(" \\/ ");
    // The invariant holds after each transition, so natural-valuedness
    // follows in both states from a single state predicate theorem.
    obligations.push(
      "THEOREM Inv => (" + rank + " \\in Nat)\n  BY " + formatDefs("Inv", "TypeOK"),
      "THEOREM (Inv /\\ " + finished + ") => " + postcondition + "\n  BY " + formatDefs("Inv", "TypeOK"),
      "THEOREM Inv => (" + finished + " <=> ~(" + enabled + "))\n  BY " + formatDefs("Inv", "TypeOK"),
    );
    const available = [...progress].join(" \\/ ") || "FALSE";
    if (available !== enabled) {
      obligations.push(
        "THEOREM (Inv /\\ ~" + finished + ") => (" + available + ")\n  BY " + formatDefs("Inv", "TypeOK"),
      );
    }
    for (const { action, post, frame } of summaries) {
      const unchanged = frame.length ? " /\\ UNCHANGED <<" + frame.join(", ") + ">>" : "";
      const defs = formatDefs("Inv", "TypeOK", action, "vars");
      obligations.push(
        "THEOREM (Inv /\\ " + action + ") => (" + post + "'" + unchanged + ")\n  BY " + defs,
        "THEOREM (Inv /\\ " + action + ") => (" + rank + "' < " + rank + ")\n  BY " + defs,
      );
    }
  }
  const sections = [
    `---- MODULE ${name} ----\nEXTENDS Integers, Sequences, FiniteSets, TLAPS`,
    `VARIABLE${variableNames.length === 1 ? "" : "S"} ${variableNames.join(", ")}`,
    `vars == <<${variableNames.join(", ")}>>`,
    ...helpers.map((helper) => helper.text),
    ...translator.definitions.map((definition) => definition.text),
    formatList(
      "TypeOK",
      "/\\",
      module.variables.map(
        (variable) => `${variable.name} \\in ${translator.getVariableDomain(variable)}`,
      ),
    ),
    formatList(
      "Init",
      "/\\",
      module.variables.map((variable) => translator.getInit(variable)),
    ),
    ...actions.map((action) => action.text),
    formatList(
      "Next",
      "\\/",
      actions.length === 0
        ? ["UNCHANGED vars"]
        : actions.map((action) =>
            action.parameters.length === 0
              ? action.name
              : `\\E ${formatBounds(action)} : ${formatCall(action)}`,
          ),
    ),
    "Spec == Init /\\ [][Next]_vars",
    ...invariantDefinitions.map((definition) => definition.text),
    formatList("Inv", "/\\", ["TypeOK", ...invariantTexts]),
    [
      "THEOREM Invariance == Spec => []Inv",
      `<1>1. Init => Inv\n  BY ${formatDefs("Init", "Inv", "TypeOK")}`,
      "<1>2. Inv /\\ [Next]_vars => Inv'",
      "  <2> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' OBVIOUS",
      ...steps,
      `  <2>. QED BY ${steps.map((_step, index) => `<2>${index + 1}`).join(", ")} DEF Next`,
      "<1>. QED BY <1>1, <1>2, PTL DEF Spec",
    ].join("\n"),
    ...obligations,
    ...actions.flatMap((action) => {
      const contract = contracts.get(action.name);
      if (!contract) return [];
      const { rank, post } = contract;
      const defs = formatDefs("Inv", "TypeOK", action.name, "vars");
      return [
        "THEOREM (Inv /\\ " + action.name + ") => (" + rank + " \\in Nat /\\ " +
          rank + "' \\in Nat /\\ " + rank + "' < " + rank + ")\n  BY " + defs,
        "THEOREM (Inv /\\ ~(" + getPresent(action.guard) + ")) => " + post + "\n  BY " + defs,
        ...(action.breakStep === undefined ? [] : [
          "THEOREM (Inv /\\ (" + action.breakStep + ")) => (Inv' /\\ " + post + "')\n  BY " + defs,
        ]),
      ];
    }),
    ...invariantTexts.map(
      (invariant) =>
        `THEOREM Spec => []${invariant.startsWith("\\A") ? `(${invariant})` : invariant} BY Invariance, PTL DEF Inv`,
    ),
    "====",
  ];
  return `${sections.join("\n\n")}\n`;
};

export const compileProofSpec = (options: CompileOptions, loops: NonNullable<ProofContracts["loops"]> = {}, protocol?: ProofContracts["protocol"]): ProofSpec => {
  const fileName = (options.fileName ?? "spec.ts").replaceAll("\\", "/");
  const library = options.libraries === undefined ? undefined : createLibrary(options.libraries);
  const system =
    options.files === undefined && ts.sys !== undefined
      ? getHostSystem()
      : createMemorySystem(options.files ?? new Map(), { fileName, source: options.source });
  const program = createProgram(options.source, fileName, library, system);
  const name = getModuleName(fileName);
  return {
    name,
    source: printProofModule(name, readProofModule(program.sourceFile, program.checker, program.program), loops, protocol),
  };
};
