import type { TlcVersion } from "../tlc/version";
import type { Module } from "../ast";
import { createBuiltins } from "./builtins";
import {
  addSanyMessage,
  addToContext,
  CONSTANT_DECL_KIND,
  type Context,
  createContext,
  formatSanyLocation,
  getContextModule,
  getContextSymbol,
  type ModuleNode,
  type SanyLocation,
  type SanyMessage,
  type SymbolNode,
  VARIABLE_DECL_KIND,
} from "./nodes";
import { createSelectorResolver } from "./selectors";
import { createSourceFile, getPreComments, getTokenIndex, type SourceFile } from "./source";
import {
  createFormalParam,
  createNullNode,
  createOpAppl,
  createOpArg,
  createOpDef,
  getBuiltin,
  getModule,
  getTopContext,
  getUnitLocation,
  isSameOrigin,
  matchArguments,
  type ModuleGeneration,
  resolveModule,
  resolveSymbol,
} from "./generation";
import { resolveSynonym } from "../tlc/jar-data";
import {
  checkForUndefinedRecursiveOps,
  checkRecursiveSection,
  createDeclaration,
  createSubstIn,
  generateInstance,
  processFunction,
  processModuleDefinition,
  processOperator,
  processRecursive,
} from "./generator-definitions";
import { generateArgument, generateExpression } from "./generator-expressions";
import { generateLet } from "./generator-let";
import { generateUseOrHide, processAssumption, processTheorem } from "./generator-proofs";
import type { ParsedSource } from "./parse";

export interface SanySpecification {
  root: ModuleNode;
  modules: ModuleNode[];
  messages: SanyMessage[];
}

interface SanyGenerationOptions {
  onAnalyze?: (name: string) => void;
  onModule?: (module: ModuleNode, messages: SanyMessage[]) => void;
  version?: TlcVersion;
}

const getKindName = (symbol: SymbolNode) =>
  symbol.kind === "OpDef" || symbol.kind === "FormalParam" ? "definition" : "declaration";

export const generateSanySpecification = (
  sources: readonly ParsedSource[],
  options: SanyGenerationOptions = {},
): SanySpecification => {
  const messages: SanyMessage[] = [];
  const addError = (location: SanyLocation | string | undefined, text: string) =>
    addSanyMessage(messages, { location, text, isWarning: false });
  const addWarning = (location: SanyLocation | undefined, text: string) =>
    addSanyMessage(messages, { location, text, isWarning: true });
  let lastId = options.version === "1.7.4" ? -1 : 0;
  const getId = () => ++lastId;
  let nullApplicationId = 0;

  // SANY creates the builtins twice, in Context's static initializer and in frontEndInitialize.
  if (options.version !== "1.7.4") createBuiltins(getId);
  const builtins = createBuiltins(getId);
  getId();
  const builtinsByName = new Map(builtins.map((builtin) => [builtin.name, builtin]));
  const externalModules = new Map<string, ModuleNode>();
  const assumeProveScopes: ModuleGeneration["assumeProveScopes"] = new WeakMap();
  const labelGoals: ModuleGeneration["labelGoals"] = new WeakMap();

  const generateModule = (
    ast: Module,
    file: SourceFile,
    parent: ModuleNode | undefined,
    contexts: Context[],
    recursion = { sectionCount: 0, unresolvedCount: [0], unresolvedSum: 0 },
  ): ModuleNode => {
    const currentModule: ModuleNode = {
      kind: "Module",
      id: getId(),
      name: ast.name,
      location: getUnitLocation(file, ast.location),
      extendees: [],
      context: getTopContext(contexts),
      constantDecls: undefined,
      variableDecls: undefined,
      opDefs: undefined,
      thmOrAssDefs: undefined,
      topLevel: [],
      definitions: [],
      opDefsInRecursiveSection: [],
      isLevelChecked: false,
      levelCorrect: true,
      argLevelParams: new Map(),
      levelConstraints: new Map(),
      argLevelConstraints: new Map(),
      records: [],
    };
    if (parent) parent.definitions.push(currentModule);
    const generation: ModuleGeneration = {
      version: options.version,
      addError,
      addWarning,
      getId,
      builtinsByName,
      externalModules,
      nullApplicationId,
      file,
      contexts,
      currentModule,
      curLevel: 0,
      recursion,
      functions: [],
      exceptStack: [],
      exceptSpecStack: [],
      labelScopes: [],
      assumeContexts: new WeakSet(),
      assumeProveState: {
        depth: 0,
        isDeclared: [],
        goal: undefined,
        goalClause: 0,
      },
      assumeProveScopes,
      labelGoals,
      recursiveDeclarations: [],
      generateLet: (expression) => generateLet(generation, expression),
      selectorToNode: createSelectorResolver({
        version: options.version,
        resolveSymbol: (name) => resolveSymbol(contexts, name),
        resolveSynonym,
        generateExpression: (expression) => generateExpression(generation, expression),
        generateArgument: (operator, index, argument, location) =>
          generateArgument(generation, operator, index, argument, location),
        createOpAppl: (operator, operands, location) => {
          const node = createOpAppl(generation, operator, operands, location);
          matchArguments(generation, operator, operands, location);
          return node;
        },
        createOpArg: (operator, location) => createOpArg(generation, operator, location),
        createFormalParam: (name, arity, location) =>
          createFormalParam(generation, name, arity, location, false),
        createLambda: (params, body, location) =>
          createOpDef(generation, {
            name: "LAMBDA",
            params,
            body,
            location,
            preComments: getPreComments(
              file,
              getTokenIndex(file, { line: location.beginLine, column: location.beginColumn }),
            ),
          }),
        copySubstIn: (prefix, body) =>
          createSubstIn(
            generation,
            "SubstIn",
            prefix.substs,
            body,
            prefix.instantiatedModule,
            prefix.location,
            prefix.instantiatingModule,
          ),
        getBuiltin: (name) => getBuiltin(generation, name),
        addError: (location, text) => {
          addError(location, text);
          return createNullNode(generation);
        },
        isOutOfLabelScope: (label) => {
          const goal = generation.labelGoals.get(label);
          return (
            goal !== undefined &&
            goal.scope.isDeclaredBefore[goal.clause] &&
            goal.scope.isSuffices === goal.scope.isInProof
          );
        },
        isOutOfClauseScope: (assumeProve, position) => {
          const scope = generation.assumeProveScopes.get(assumeProve);
          return (
            scope !== undefined &&
            scope.isDeclaredBefore[position - 1] &&
            (!scope.hasGoal || scope.isSuffices === scope.isInProof)
          );
        },
      }),
    };

    for (const name of ast.extends) {
      const extendee = getModule(generation, name);
      currentModule.extendees.push(extendee);
      const context = getTopContext(contexts);
      for (const symbol of extendee.context.symbols) {
        if (
          symbol.kind !== "Module" &&
          symbol.kind !== "FormalParam" &&
          symbol.kind !== "OpDecl" &&
          symbol.isLocal
        ) {
          continue;
        }
        const existing =
          symbol.kind === "Module"
            ? getContextModule(context, symbol.name)
            : getContextSymbol(context, symbol.name);
        if (existing === undefined) addToContext(context, symbol);
        else if (existing !== symbol && existing.kind !== symbol.kind) {
          addError(
            symbol.location,
            `The ${getKindName(symbol)} of '${symbol.name}' conflicts with \nits ${getKindName(existing)} at ${formatSanyLocation(existing.location)}.`,
          );
        } else if (existing !== symbol && !isSameOrigin(existing, symbol)) {
          // SANY's Context.mergeExtendContext names the kind of the existing symbol twice.
          addWarning(
            symbol.location,
            `Warning: the ${getKindName(existing)} of '${symbol.name}' conflicts with \nits ${getKindName(existing)} at ${formatSanyLocation(existing.location)}.`,
          );
        }
      }
      for (const definition of extendee.topLevel) currentModule.topLevel.push(definition);
    }

    for (const unit of ast.units) {
      switch (unit.kind) {
        case "Variables":
          checkRecursiveSection(generation, unit.location, "A VARIABLE declaration");
          for (const declaration of unit.declarations)
            createDeclaration(generation, declaration, VARIABLE_DECL_KIND);
          break;
        case "Constants":
          checkRecursiveSection(generation, unit.location, "A declaration");
          for (const declaration of unit.declarations)
            createDeclaration(generation, declaration, CONSTANT_DECL_KIND);
          break;
        case "Recursive":
          processRecursive(generation, unit.declarations);
          break;
        case "Definition":
          if (unit.definition.kind === "Function")
            processFunction(generation, unit.definition, undefined);
          else processOperator(generation, unit.definition, undefined);
          break;
        case "Instance":
          if (unit.instance.name === undefined) generateInstance(generation, unit.instance);
          else processModuleDefinition(generation, unit.instance, undefined, undefined);
          break;
        case "Assumption":
          checkRecursiveSection(generation, unit.assumption.location, "An ASSUME");
          processAssumption(generation, unit.assumption);
          break;
        case "Theorem":
          checkRecursiveSection(generation, unit.theorem.location, "A THEOREM");
          processTheorem(generation, unit.theorem);
          break;
        case "Use":
          checkRecursiveSection(generation, unit.use.location, "A USE or HIDE");
          currentModule.topLevel.push(generateUseOrHide(generation, unit.use));
          break;
        case "Module": {
          checkRecursiveSection(generation, unit.module.location, "A MODULE ");
          const inner = generateModule(
            unit.module,
            file,
            currentModule,
            [...contexts, createContext()],
            generation.recursion,
          );
          for (const definition of inner.opDefsInRecursiveSection)
            currentModule.opDefsInRecursiveSection.push(definition);
          const binding = resolveModule(generation, inner.name);
          if (binding === undefined) addToContext(getTopContext(contexts), inner);
          else if (binding !== inner) {
            addError(
              inner.location,
              `Multiply-defined module '${inner.name}': this definition or declaration conflicts \nwith the one at ${formatSanyLocation(binding.location)}.`,
            );
          }
          break;
        }
      }
    }

    checkForUndefinedRecursiveOps(generation);

    return currentModule;
  };
  const modules = sources.map((source) => {
    const name = source.module.name;
    options.onAnalyze?.(name);
    // SANY's Generator creates nullODN, nullOAN, nullOpArg and nullLabelNode for each module.
    nullApplicationId = Array.from({ length: 4 }, getId)[1];
    const context = createContext();
    for (const builtin of builtins.toReversed()) addToContext(context, builtin);
    const module = generateModule(
      source.module,
      createSourceFile(name, source.text, source.tokens),
      undefined,
      [context],
    );
    externalModules.set(name, module);
    options.onModule?.(module, messages);
    return module;
  });
  return { root: modules[modules.length - 1], modules, messages };
};
