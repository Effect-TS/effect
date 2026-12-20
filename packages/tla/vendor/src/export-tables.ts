import type { Definition } from "./ast";
import type { Environment } from "./evaluate";
import { getRootKey } from "./root-key";
import {
  applyFunction,
  createRecord,
  createSortedFunction,
  markNormalized,
  normalizeDeeply,
} from "./values";

interface ExportInput {
  kind: "argument" | "call";
  readers: string[];
}

interface ExportReport {
  outcome: string;
  assumption: string;
}

const getRoot = (name: string, environment: Environment) =>
  environment.definitions.get(getRootKey(name, environment));

export class ExportTables extends Map<string, number> {
  readonly #inputs = new Map<string, ExportInput>();
  readonly reports: ExportReport[] = [];

  hasReportedThrow(environment: Environment) {
    const getStored = (name: string) => {
      const definition = getRoot(name, environment);
      const index = definition && environment.facts.ids.get(definition);
      return index === undefined ? undefined : environment.startupValues[index];
    };
    return this.reports.some((report) => {
      const outcome = getStored(report.outcome);
      return (
        typeof outcome === "object" &&
        outcome.kind === "Function" &&
        outcome.range[1] === true &&
        getStored(report.assumption) === true
      );
    });
  }

  addReader(name: string, kind: ExportInput["kind"], reader: string) {
    const input = this.#inputs.get(name);
    if (input === undefined) {
      this.#inputs.set(name, { kind, readers: [reader] });
      return;
    }
    input.readers.push(reader);
  }

  createRelease(environment: Environment) {
    const readers = new Map<Definition, () => void>();
    for (const [name, input] of this.#inputs) {
      const definition = getRoot(name, environment);
      if (definition?.kind !== "Operator") continue;
      const index = environment.facts.ids.get(definition);
      if (index === undefined) continue;
      let remaining = input.readers.length;
      const release = () => {
        if (--remaining !== 0) return;
        environment.tlcEvalValues.delete(definition.body);
        if (input.kind === "argument") {
          environment.startupValues[index] = undefined;
          environment.deferredStartup.set(definition, "deferred");
          return;
        }
        const table = environment.startupValues[index];
        if (typeof table !== "object" || table.kind !== "Function") return;
        const outcomes = createSortedFunction(
          table.domain,
          table.range.map((row) =>
            createRecord([
              ["thrown", applyFunction(row, "thrown")],
              ["changed", applyFunction(row, "changed")],
              ["returned", applyFunction(row, "returned")],
            ]),
          ),
        );
        normalizeDeeply(outcomes);
        markNormalized(outcomes);
        environment.startupValues[index] = outcomes;
      };
      for (const reader of input.readers) {
        const target = getRoot(reader, environment);
        if (target !== undefined) readers.set(target, release);
      }
    }
    return (definition: Definition) => {
      const release = readers.get(definition);
      if (release === undefined) return;
      readers.delete(definition);
      release();
    };
  }
}
