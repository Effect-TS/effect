import { OP_DIV0, OP_IDIV0, OP_MOD0, OP_POWER0 } from "./ast";
import { FuncInterp } from "./func-interp";
import type { Definition, Goal } from "./goal";
import { ObjMap } from "./hashtable";
import { ModelEvaluator } from "./model-evaluator";
import type { ProtoModel } from "./proto-model";

// The port's declarations of division by zero leave out their domain; Z3's have two arguments.
const DIVISION_BY_ZERO_DECLS = new Set([OP_DIV0, OP_IDIV0, OP_MOD0, OP_POWER0]);

export const applyDefinitions = (definitions: readonly Definition[], model: ProtoModel) => {
  const manager = model.manager;
  const universes = new ObjMap<number[]>((sort) => manager.getSortHash(sort));
  let evaluator = new ModelEvaluator(manager, model);
  evaluator.setModelCompletion(true);
  evaluator.setExpandArrayEqualities(false);
  for (let index = definitions.length - 1; index >= 0; index--) {
    const definition = definitions[index];
    if (definition.def === -1) {
      model.unregisterDecl(definition.decl);
      continue;
    }
    const value = evaluator.rewrite(definition.def);
    const arity = DIVISION_BY_ZERO_DECLS.has(definition.decl)
      ? 2
      : manager.funcDecls[definition.decl].domain.length;
    if (arity > 0) {
      const oldInterp = model.funcInterps.get(definition.decl);
      const isChanged = oldInterp?.elseExpr !== value;
      if (isChanged) {
        const interp = new FuncInterp(manager, arity);
        interp.setElse(value);
        model.registerFunc(definition.decl, interp);
      }
      manager.decRef(value);
      if (oldInterp !== undefined && isChanged) {
        evaluator.release();
        evaluator = new ModelEvaluator(manager, model);
        evaluator.setModelCompletion(true);
        evaluator.setExpandArrayEqualities(false);
      }
      continue;
    }
    const old = model.constInterps.get(definition.decl);
    if (old !== value) model.registerConst(definition.decl, value);
    const sort = manager.sorts[value];
    if (manager.isUninterpretedSort(sort) && !model.getUninterpretedSorts().includes(sort)) {
      const values = universes.get(sort) ?? [];
      if (!values.includes(value)) values.push(value);
      universes.set(sort, values);
    }
    manager.decRef(value);
    if (old !== undefined && old !== value) {
      evaluator.release();
      evaluator = new ModelEvaluator(manager, model);
      evaluator.setModelCompletion(true);
      evaluator.setExpandArrayEqualities(false);
    }
  }
  evaluator.release();
  for (const entry of universes) {
    for (const value of entry[1]) model.registerValue(value);
    model.registerUsort(entry[0], entry[1]);
  }
  return model;
};

export const applyConverter = (entry: Goal["converters"][number], model: ProtoModel) => {
  if ("convert" in entry) {
    const converted = entry.convert(model);
    if (converted !== model) {
      model.incRef();
      model.decRef();
    }
    return converted;
  }
  if ("definitions" in entry) return applyDefinitions(entry.definitions, model);
  model.unregisterDecl(entry.decl);
  return model;
};

export const convertModel = (goal: Goal, model: ProtoModel) =>
  goal.converters.reduceRight((converted, entry) => applyConverter(entry, converted), model);
