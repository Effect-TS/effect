import type { CheckResult } from "../../check";
import { TlaTypeScriptError } from "../../errors";
import type { GraphAction, GraphState, StateGraph } from "../../state-graph";
import { createField, getFieldOf, getList, getString } from "../../step-engine/heap";
import { getValueHash, isSameValue, type Value } from "../../values";

export interface ServiceVariables {
  heap: string;
  calls: string;
}

interface Returned {
  call: string;
  result: string;
}

interface CallNode {
  state: GraphState;
  heap: number;
  isIdle: boolean;
  running: string[];
  returned: Returned[];
  steps: CallStep[];
}

interface CallStep {
  node: CallNode;
  action: GraphAction | undefined;
}

interface Outcome {
  heap: number;
  result: string;
}

interface Shadow {
  heap: number;
  pending: string[];
  linearized: string[];
}

interface Linearization {
  node: CallNode;
  shadows: Shadow[] | undefined;
  previous: Linearization | undefined;
  action: GraphAction | undefined;
}

const FIELDS = {
  isIdle: createField("isIdle"),
  running: createField("running"),
  returned: createField("returned"),
  call: createField("call"),
  result: createField("result"),
};

const getShadowKey = (shadow: Shadow) =>
  JSON.stringify([shadow.heap, shadow.pending, shadow.linearized]);

const getLinearizationKey = (linearization: Linearization) =>
  `${linearization.node.state.fingerprint} ${linearization.shadows?.map(getShadowKey).sort().join("\n") ?? "idle"}`;

const getStarted = (node: CallNode, next: CallNode) => {
  const started = [...next.running, ...next.returned.map((returned) => returned.call)];
  for (const call of node.running) started.splice(started.indexOf(call), 1);
  return started;
};

const getHistoryLines = (path: Linearization[]) => {
  const last = path[path.length - 1];
  const start = path.findLastIndex(
    (linearization, index) => index < path.length - 1 && linearization.node.isIdle,
  );
  const results = path
    .slice(start + 1)
    .flatMap((linearization) =>
      linearization.node.returned.map((returned) => `${returned.call} ${returned.result}`),
    );
  return last.node.isIdle
    ? [
        `No order of the calls after state ${start + 1}, run one at a time, gives these results and ends in state ${path.length}:`,
        ...results,
      ]
    : [
        `No order of the calls after state ${start + 1}, run one at a time, gives these results:`,
        ...results,
        ...last.node.running.map((call) => `${call} is still running`),
      ];
};

export const createCallGraph = (variables: ServiceVariables) => {
  const nodes = new Map<bigint, CallNode>();
  const initialNodes: CallNode[] = [];
  const heaps: Value[] = [];
  const heapIds = new Map<number, number[]>();
  const getHeapId = (heap: Value) => {
    const hash = getValueHash(heap);
    const ids = heapIds.get(hash) ?? [];
    const known = ids.find((id) => isSameValue(heaps[id], heap));
    if (known !== undefined) return known;
    ids.push(heaps.length);
    heapIds.set(hash, ids);
    heaps.push(heap);
    return heaps.length - 1;
  };
  const getNode = (state: GraphState) => {
    const known = nodes.get(state.fingerprint);
    if (known !== undefined) return known;
    const record = state.getRecord();
    const calls = record[variables.calls];
    const node: CallNode = {
      state,
      heap: getHeapId(record[variables.heap]),
      isIdle: getFieldOf(calls, FIELDS.isIdle) === true,
      running: getList(getFieldOf(calls, FIELDS.running)).map(getString),
      returned: getList(getFieldOf(calls, FIELDS.returned)).map((returned) => ({
        call: getString(getFieldOf(returned, FIELDS.call)),
        result: getString(getFieldOf(returned, FIELDS.result)),
      })),
      steps: [],
    };
    nodes.set(state.fingerprint, node);
    return node;
  };
  const stateGraph: StateGraph = {
    addInitialState: (state) => {
      initialNodes.push(getNode(state));
    },
    addStep: (state, successor, action) => {
      getNode(state).steps.push({ node: getNode(successor), action });
    },
  };
  const getAloneOutcomes = (start: CallNode) => {
    const heapsByResult = new Map<string, Set<number>>();
    const seen = new Map<CallNode, Set<string | undefined>>();
    let frontier = [{ node: start, result: start.returned[0]?.result }];
    while (frontier.length > 0) {
      const next: typeof frontier = [];
      for (const reached of frontier) {
        const results = seen.get(reached.node) ?? new Set();
        if (results.has(reached.result)) continue;
        seen.set(reached.node, results.add(reached.result));
        if (reached.node.isIdle) {
          if (reached.result !== undefined) {
            heapsByResult.set(
              reached.result,
              (heapsByResult.get(reached.result) ?? new Set()).add(reached.node.heap),
            );
          }
          continue;
        }
        for (const step of reached.node.steps) {
          if (getStarted(reached.node, step.node).length > 0) continue;
          next.push({ node: step.node, result: reached.result ?? step.node.returned[0]?.result });
        }
      }
      frontier = next;
    }
    const outcomes: Outcome[] = [];
    for (const [result, ends] of heapsByResult) {
      for (const heap of ends) outcomes.push({ heap, result });
    }
    return outcomes;
  };
  const getSequentialOutcomes = () => {
    const sequential = new Map<number, Map<string, Outcome[]>>();
    for (const node of nodes.values()) {
      if (!node.isIdle || sequential.has(node.heap)) continue;
      const calls = new Map<string, Outcome[]>();
      for (const step of node.steps) {
        for (const call of getStarted(node, step.node)) {
          calls.set(call, [...(calls.get(call) ?? []), ...getAloneOutcomes(step.node)]);
        }
      }
      sequential.set(node.heap, calls);
    }
    return sequential;
  };
  const findViolation = () => {
    const sequential = getSequentialOutcomes();
    const getLinearized = (shadows: Shadow[], returned: Returned) => {
      const entry = JSON.stringify([returned.call, returned.result]);
      const found = new Map<string, Shadow>();
      const seen = new Set(shadows.map(getShadowKey));
      let frontier = shadows;
      while (frontier.length > 0) {
        const next: Shadow[] = [];
        for (const shadow of frontier) {
          const position = shadow.linearized.indexOf(entry);
          if (position !== -1) {
            const kept = { ...shadow, linearized: shadow.linearized.toSpliced(position, 1) };
            found.set(getShadowKey(kept), kept);
            continue;
          }
          for (const call of new Set(shadow.pending)) {
            for (const outcome of sequential.get(shadow.heap)?.get(call) ?? []) {
              const moved = {
                heap: outcome.heap,
                pending: shadow.pending.toSpliced(shadow.pending.indexOf(call), 1),
                linearized: [...shadow.linearized, JSON.stringify([call, outcome.result])].sort(),
              };
              const key = getShadowKey(moved);
              if (seen.has(key)) continue;
              seen.add(key);
              next.push(moved);
            }
          }
        }
        frontier = next;
      }
      return [...found.values()];
    };
    const getShadows = (from: Linearization, step: CallStep) => {
      const started = getStarted(from.node, step.node);
      const shadows = step.node.returned.reduce(
        getLinearized,
        (from.shadows ?? [{ heap: from.node.heap, pending: [], linearized: [] }]).map((shadow) => ({
          ...shadow,
          pending: [...shadow.pending, ...started].sort(),
        })),
      );
      if (!step.node.isIdle) return shadows;
      return shadows.some((shadow) => shadow.heap === step.node.heap) ? undefined : [];
    };
    const seen = new Set<string>();
    let frontier = initialNodes.map((node): Linearization => {
      if (!node.isIdle) {
        throw new TlaTypeScriptError(
          "tla-ts can't check a service's calls while its modules wait on requests they make as they load",
        );
      }
      const linearization = { node, shadows: undefined, previous: undefined, action: undefined };
      seen.add(getLinearizationKey(linearization));
      return linearization;
    });
    while (frontier.length > 0) {
      const next: Linearization[] = [];
      for (const from of frontier) {
        for (const step of from.node.steps) {
          const reached = {
            node: step.node,
            shadows: getShadows(from, step),
            previous: from,
            action: step.action,
          };
          if (reached.shadows?.length === 0) return reached;
          const key = getLinearizationKey(reached);
          if (seen.has(key)) continue;
          seen.add(key);
          next.push(reached);
        }
      }
      frontier = next;
    }
    return undefined;
  };
  return {
    stateGraph,
    getResult: (result: CheckResult): CheckResult => {
      if (result.status !== "success") return result;
      const violation = findViolation();
      if (violation === undefined) return result;
      const path: Linearization[] = [];
      for (
        let linearization: Linearization | undefined = violation;
        linearization !== undefined;
        linearization = linearization.previous
      ) {
        path.unshift(linearization);
      }
      return {
        ...result,
        status: "invariant-violation",
        outDegrees: undefined,
        fingerprintDistance: undefined,
        violation: {
          name: "Linearizable",
          trace: path.map((linearization) => ({
            action: linearization.action?.name,
            label: linearization.action?.label,
            state: linearization.node.state.getAlias() ?? linearization.node.state.getRecord(),
          })),
          traceOutput: getHistoryLines(path),
          loopStart: undefined,
        },
      };
    },
  };
};
