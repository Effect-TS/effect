import type { Definition, Expression } from "../../ast";
import {
  createDefinitionReferenceScanner,
  getReferencedDefinitions,
  shareNumbers,
} from "../../dependencies";
import { getStartupValue, type Environment, type StartupDeferral } from "../../evaluate";
import { ENGINE_VALUE_NAMES } from "../../step-engine/engine";
import type { PreparedModule } from "../../tlc/order";
import {
  createStateDecoder,
  createStateEncoder,
  type EncodedStates,
  type Seeds,
} from "../../transfer";
import type { Value } from "../../values";

export interface WorkerValues {
  valued: [module: number, definition: number][];
  values: EncodedStates;
  deferred: [module: number, definition: number, deferral: StartupDeferral][];
}

export const getWorkerReach = (environment: Environment, next: Expression) => {
  const reached = new Set<Definition>();
  const pending: Definition[] = [];
  const add = (definition: Definition | undefined) => {
    if (definition === undefined || reached.has(definition)) return;
    reached.add(definition);
    pending.push(definition);
  };
  const reach = (definitions: Iterable<Definition | undefined>) => {
    for (const definition of definitions) add(definition);
  };
  const defs = environment.definitions as Map<string, Definition> & {
    forEachValue?: (visit: (definition: Definition) => void) => void;
  };
  if (defs.forEachValue !== undefined) {
    defs.forEachValue((definition) => {
      if (definition.kind === "Operator" && definition.params.length > 0) add(definition);
    });
  } else {
    for (const definition of defs.values()) {
      if (definition.kind === "Operator" && definition.params.length > 0) add(definition);
    }
  }
  reach(environment.replacedDefinitions.values());
  for (let i = 0; i < ENGINE_VALUE_NAMES.length; i++) add(defs.get(ENGINE_VALUE_NAMES[i]));
  reach(getReferencedDefinitions([next], environment));
  const scan = createDefinitionReferenceScanner(environment);
  for (let definition = pending.pop(); definition !== undefined; definition = pending.pop()) {
    scan(definition, add);
  }
  for (const definition of environment.facts.getReplayedDefinitions()) reached.add(definition);
  return reached;
};

export const encodeWorkerValues = (
  preparedModules: readonly PreparedModule[],
  environment: Environment,
  reached: ReadonlySet<Definition>,
) => {
  const keys: WorkerValues["valued"] = [];
  const startup: Value[] = [];
  for (let moduleIndex = 0; moduleIndex < preparedModules.length; moduleIndex++) {
    const definitions = preparedModules[moduleIndex].module.definitions;
    for (let index = 0; index < definitions.length; index++) {
      const definition = definitions[index];
      if (!reached.has(definition)) continue;
      const value = getStartupValue(definition, environment);
      if (value === undefined) continue;
      keys.push([moduleIndex, index]);
      startup.push(value);
    }
  }
  const encoder = createStateEncoder();
  const kept = encoder.encodeEach(startup);
  const encoded = encoder.finish();
  const words = shareNumbers(Int32Array, encoded.words);
  const values: WorkerValues = {
    valued: kept.map((index) => keys[index]),
    values: { words, strings: encoded.strings, count: encoded.count },
    deferred: [],
  };
  for (let moduleIndex = 0; moduleIndex < preparedModules.length; moduleIndex++) {
    const definitions = preparedModules[moduleIndex].module.definitions;
    for (let index = 0; index < definitions.length; index++) {
      const definition = definitions[index];
      const id = environment.facts.ids.get(definition);
      const deferral =
        environment.deferredStartup.get(definition) ??
        (id !== undefined &&
        !reached.has(definition) &&
        getStartupValue(definition, environment) !== undefined
          ? "withheld"
          : undefined);
      if (deferral !== undefined) values.deferred.push([moduleIndex, index, deferral]);
    }
  }
  return { values, seeds: encoder.getSeeds() };
};

export const installWorkerValues = (
  values: WorkerValues,
  preparedModules: readonly PreparedModule[],
  environment: Environment,
) => {
  const objectLists: object[][] = [];
  const decoded =
    createStateDecoder(values.valued.length)(values.values, undefined, objectLists)[0] ?? [];
  for (const [index, key] of values.valued.entries()) {
    const definition = preparedModules[key[0]].module.definitions[key[1]];
    const id = environment.facts.ids.get(definition);
    if (id !== undefined) {
      environment.startupValues[id] = decoded[index];
      environment.preparedStartup[id] = undefined;
    }
  }
  for (const key of values.deferred) {
    environment.deferredStartup.set(preparedModules[key[0]].module.definitions[key[1]], key[2]);
  }
  const objects = objectLists[0] ?? [];
  const numbers = new Map<object, number>();
  for (let index = 0; index < objects.length; index++) numbers.set(objects[index], index);
  return { objects, numbers } satisfies Seeds;
};
