import type { Declaration, Instance, Definition, Expression } from "../ast";
import { createLevelFields } from "./builtins";
import { type ModuleGeneration, withContext, getLocation } from "./generation";
import { getOperandSpan } from "./generator-def-entries";
import {
  getDefinitionSpan,
  processRecursive,
  processModuleDefinition,
  processFunction,
  processOperator,
  checkForUndefinedRecursiveOps,
} from "./generator-definitions";
import { generateExpression } from "./generator-expressions";
import {
  type LetInNode,
  createContext,
  type OpDefNode,
  type ThmOrAssumpDefNode,
  type InstanceNode,
} from "./nodes";
import { type SourceFile, getExpressionSpan, isToken, getTokenIndex } from "./source";

type LetUnit =
  | { kind: "Recursive"; declarations: Declaration[] }
  | { kind: "Instance"; instance: Instance }
  | { kind: "Definition"; definition: Definition };

const getLetUnits = (file: SourceFile, expression: Expression & { kind: "Let" }) => {
  const units = [
    ...expression.definitions.map((definition) => ({
      unit: { kind: "Definition", definition } satisfies LetUnit,
      span: getDefinitionSpan(file, definition),
    })),
    ...(expression.instances ?? []).map((instance) => ({
      unit: { kind: "Instance", instance } satisfies LetUnit,
      span: getDefinitionSpan(file, instance),
    })),
  ];
  const letStart = getExpressionSpan(file, expression).start;
  const bodyStart = getOperandSpan(file, expression.body).start;
  const recursiveIndexes: number[] = [];
  for (let index = letStart + 1; index < bodyStart; index++) {
    const isInUnit = units.some((entry) => entry.span.start <= index && index <= entry.span.end);
    if (isToken(file, index, "RECURSIVE") && !isInUnit) recursiveIndexes.push(index);
  }
  const recursives = recursiveIndexes.map((start, position) => {
    const end = recursiveIndexes[position + 1] ?? bodyStart;
    const declarations = (expression.recursive ?? []).filter((declaration) => {
      const index = getTokenIndex(file, declaration.location);
      return start < index && index < end;
    });
    return {
      unit: { kind: "Recursive", declarations } satisfies LetUnit,
      span: { start, end: start },
    };
  });
  return [...units, ...recursives]
    .toSorted((first, second) => first.span.start - second.span.start)
    .map((entry) => entry.unit);
};

export const generateLet = (
  generation: ModuleGeneration,
  expression: Expression & { kind: "Let" },
): LetInNode => {
  const context = createContext();
  return withContext(generation, context, () => {
    generation.curLevel++;
    generation.recursion.unresolvedCount[generation.curLevel] = 0;
    const opDefs: (OpDefNode | ThmOrAssumpDefNode)[] = [];
    const instances: InstanceNode[] = [];
    for (const unit of getLetUnits(generation.file, expression)) {
      if (unit.kind === "Recursive") processRecursive(generation, unit.declarations);
      else if (unit.kind === "Instance") {
        processModuleDefinition(generation, unit.instance, opDefs, instances);
      } else if (unit.definition.kind === "Function") {
        processFunction(generation, unit.definition, opDefs);
      } else processOperator(generation, unit.definition, opDefs);
    }
    checkForUndefinedRecursiveOps(generation);
    generation.curLevel = Math.max(generation.curLevel - 1, 0);
    const body = generateExpression(generation, expression.body);
    return {
      ...createLevelFields(generation.getId()),
      kind: "LetIn",
      opDefs,
      instances,
      body,
      context,
      location: getLocation(generation.file, expression),
    };
  });
};
