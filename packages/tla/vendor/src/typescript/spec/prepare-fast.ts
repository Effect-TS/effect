import type { Definition } from "../../ast";
import { TlaError, TlaGraphError } from "../../errors";
import type { OperatorLevels } from "../../levels";
import type { PreparedModule } from "../../tlc/order";
import { parsePrintedUnits, PLAIN_VALUE_REVIVER, type Value } from "../../values";
import { createPackedFactsMap, LazyLetOwners, type PackedPreparedFacts } from "../../dependencies";
import {
  convertBinaryToAsciiStream,
  decodeGraph,
  type EncodedGraph,
  type LazyCell,
} from "../../graph-codec";
import {
  DeferredOperatorDefinition,
  type DeferredBodyGroup,
  markDeferredBodyBuilt,
  registerDeferredBody,
} from "../../lazy-body";
import { createModuleView, LAZY_LEVELS } from "../../module-view";
import { foldNames, type Family, getJsTlaDirectoryHash, HOOKS } from "./library";
import { CLOCK_STOP, getClockRuns } from "./clock";
import { getRuntimeRealmKey, type HostRealm, type RealmQuery, recordHostRealm } from "./realm";

interface Stub {
  name: string;
  arity: number;
}

export interface Gate {
  group: string;
  triggers: readonly string[];
  stubs: Stub[];
  reached: string[];
}

export interface JsTlaRuntime {
  modules: PreparedModule[];
  getView: (names: readonly string[], leaves: readonly string[]) => PreparedModule;
  names: ReadonlySet<string>;
  families: Family[];
  gates: Gate[];
  internalKeys: ReadonlySet<string>;
  resumableSteps: ReadonlySet<string>;
  globals: ReadonlySet<string>;
  realm: HostRealm;
  getExtension: (name: string) => PreparedModule | undefined;
  note?: string;
}

export interface PreparedHost {
  textsHash: string;
  realmKey: string;
  nodeVersion?: string;
  moduleGlobalRecords?: Record<string, string | null>;
  realmQuery: RealmQuery;
  families: Family[];
  gates: Gate[];
  internalKeys: string[];
  resumableSteps: string[];
  graph: EncodedGraph;
  extensions: EncodedGraph;
}

type ByteRange = [offset: number, length: number];

export interface WrittenPreparedHost extends Omit<PreparedHost, "graph" | "extensions"> {
  graph: Pick<EncodedGraph, "tables">;
  extensions: Pick<EncodedGraph, "tables">;
  binaryLayout: [
    graph: ByteRange,
    graphBytes: ByteRange,
    extensions: ByteRange,
    extensionBytes: ByteRange,
    ...ByteRange[],
  ];
  binaryStream?: boolean;
  textSlices: [stringIndex: number, offset: number, length: number][];
}

interface PreparedGraph {
  modules: (Omit<PreparedModule, "tokens" | "levels" | "values" | "facts" | "letOwners"> & {
    levels: LazyCell<OperatorLevels | undefined>[] | undefined;
    values: ReadonlyMap<Definition, LazyCell<Value>>;
    facts: PackedPreparedFacts | undefined;
  })[];
}

export interface LibraryParts {
  families: Family[];
  gates: Gate[];
  internalKeys: string[];
  resumableSteps: string[];
  globals: string[];
}

export interface RuntimeParts extends LibraryParts {
  modules: PreparedModule[];
  getExtensions: () => PreparedModule[];
}

// TLC compares a record's fields in the rank of their names, so RootOrder ranks type first.
export const ROOT = `---- MODULE Program ----
EXTENDS Naturals, Integers, Sequences, FiniteSets, TLC, ESBigNat, ESNumber, ESRuntime, ProgramCode
RootOrder(r) == r.c.type = "throw"
====
`;

export const getScriptSteps = (ended: string) => `VARIABLE programDone
${getClockRuns("ApplyTo(RunProgram, t)")}
Init ==
  /\\ \\A r \\in ClockRuns(<<>>, InitialState) :
       IF r.c.type = "throw" THEN ClockTrace(r.s) /\\ PrintT(ApplyTo(DescribeResult, r)) /\\ Assert(FALSE, "the script threw an exception") ELSE ${ended}
  /\\ programDone = TRUE
Next == UNCHANGED programDone`;

export const SCRIPT_STEPS = getScriptSteps("TRUE");

interface AgentCheck {
  kind: "check";
  ended: string;
}

interface AgentSearch {
  kind: "search";
  sought: string;
}

type AgentStepsOptions = AgentCheck | AgentSearch;

const AGENT_STOPS = {
  thrown: String.raw`Assert(FALSE, "tla-ts can't tell what the host does with an exception that one of test262's agents throws")`,
  queued: String.raw`Assert(FALSE, "tla-ts can't run the jobs, tasks and asynchronous waits of test262's agents")`,
  hosted: String.raw`Assert(FALSE, "tla-ts can't suspend test262's agent in a call that the host makes")`,
  shared: String.raw`Assert(FALSE, "tla-ts can't run asynchronous waits on memory that test262's agents share")`,
};

export const getAgentSteps = (options: AgentStepsOptions) =>
  foldNames(String.raw`VARIABLES agents, memory
AgentVars == <<agents, memory>>
${getClockRuns("ApplyTo(RunProgram, t)")}
AgentLimit == 2
AgentFrames(frames) ==
  LET kept == SelectSeq(frames, LAMBDA frame : frame.step # "LoopRunThen")
  IN [i \in DOMAIN kept |-> IF kept[i].step = "LoopFromThen" THEN [kept[i] EXCEPT !.args[2] = 0] ELSE kept[i]]
AgentIsShared(w) == "agent" \in DOMAIN w \/ "block" \in DOMAIN w.buffer
AgentWith(s) == [s EXCEPT !.blocks = memory.blocks, !.waiters = @ \o memory.waiters]
AgentEnter(i, c) == AgentWith([EnterRealm(agents[i].heap, c.value.realmId) EXCEPT !.callers = c.value.callers])
AgentStart(i) == AgentWith([EnterRealm(agents[i].heap, agents[i].realm) EXCEPT !.callers = Null])
AgentHeap(s) == [EnterRealm(s, 1) EXCEPT !.callers = Null, !.blocks = <<>>, !.waiters = SelectSeq(@, LAMBDA w : ~AgentIsShared(w))]
AgentSave(i, s, ags) ==
  [agents |-> [ags EXCEPT ![i].heap = AgentHeap(s)],
   memory |-> [blocks |-> s.blocks, waiters |-> SelectSeq(s.waiters, AgentIsShared)]]
AgentMainEnd(r) ==
  ${
    options.kind === "search"
      ? String.raw`IF r.c.type \notin {"normal", "throw"} THEN Assert(FALSE, "the script ended in an abrupt completion that isn't a throw")
  ELSE [kind |-> IF ${options.sought} THEN "sought" ELSE "ended"]`
      : String.raw`IF r.c.type = "throw" THEN ClockTrace(r.s) /\ PrintT(ApplyTo(DescribeResult, r)) /\ Assert(FALSE, "the script threw an exception")
  ELSE IF r.c.type # "normal" THEN Assert(FALSE, "the script ended in an abrupt completion that isn't a throw")
  ELSE IF ${options.ended} THEN [kind |-> "ended"] ELSE Assert(FALSE, "the script didn't end")`
  }
AgentSettle(i, r, ags) ==
  LET state == IF IsSuspended(r) THEN [kind |-> "suspended", c |-> [r.c EXCEPT !.frames = AgentFrames(@)]]
               ELSE IF i = 1 THEN AgentMainEnd(r)
               ELSE IF r.c.type # "normal" THEN ${AGENT_STOPS.thrown}
               ELSE [kind |-> "idle"]
  IN IF \E w \in Range(r.s.waiters) : "agent" \notin DOMAIN w /\ "block" \in DOMAIN w.buffer THEN ${AGENT_STOPS.shared}
     ELSE IF i > 1 /\ (r.s.jobs # <<>> \/ r.s.tasks # <<>> \/ \E w \in Range(r.s.waiters) : ~AgentIsShared(w))
     THEN ${AGENT_STOPS.queued}
     ELSE AgentSave(i, r.s, [ags EXCEPT ![i].state = state])
AgentContinue(i, ags, c, r) ==
  IF IsSuspended(r) THEN ${AGENT_STOPS.hosted} ELSE AgentSettle(i, AgentResumeFrames(c.frames, r), ags)
AgentWoken(s) ==
  LET lists == {s.tasks[k].waiters : k \in {j \in DOMAIN s.tasks : s.tasks[j].kind = "waiters"}}
  IN {w.agent : w \in {x \in UNION {Range(list) : list \in lists} : "agent" \in DOMAIN x}}
AgentUnwoken(s) ==
  LET kept == [k \in DOMAIN s.tasks |-> IF s.tasks[k].kind = "waiters"
                                         THEN [s.tasks[k] EXCEPT !.waiters = SelectSeq(@, LAMBDA w : "agent" \notin DOMAIN w)]
                                         ELSE s.tasks[k]]
  IN [s EXCEPT !.tasks = SelectSeq(kept, LAMBDA task : task.kind # "waiters" \/ task.waiters # <<>>)]
AgentAtomics(i, c, r) ==
  IF ~IsAbrupt(r) /\ Val(r).type = "agentBlocked"
  THEN AgentSave(i, [r.s EXCEPT !.waiters = Append(@, [buffer |-> IF "block" \in DOMAIN Val(r).buffer THEN Val(r).buffer
                                                                ELSE [agent |-> i, local |-> Val(r).buffer],
                                                       byteIndex |-> Val(r).byteIndex, capability |-> Empty,
                                                       deadline |-> Empty, agent |-> i])],
                 [agents EXCEPT ![i].state = [kind |-> "blocked", c |-> c, canTimeOut |-> Val(r).canTimeOut]])
  ELSE LET woken == AgentWoken(r.s)
       IN AgentContinue(i, [j \in DOMAIN agents |-> IF j \in woken THEN [agents[j] EXCEPT !.state = [kind |-> "ready", c |-> @.c, value |-> SV("ok")]]
                                                    ELSE agents[j]],
                        c, [r EXCEPT !.s = AgentUnwoken(@)])
AgentShare(s, b) ==
  IF "owner" \in DOMAIN O(s, b).slots THEN s
  ELSE [SetO(s, b, [O(s, b) EXCEPT !.slots = [@ EXCEPT !.data = ZeroBlock(0)] @@ [owner |-> Len(s.blocks) + 1]])
        EXCEPT !.blocks = Append(@, O(s, b).slots.data)]
RECURSIVE AgentDeliver(_, _, _, _)
AgentDeliver(ags, j, slots, id) ==
  IF j > Len(ags) THEN ags
  ELSE LET t == EnterRealm(ags[j].heap, ags[j].realm)
           copy == Alloc(t, MakeObject(Intrinsic(t, "SharedArrayBufferPrototype"), "arrayBuffer", slots))
       IN AgentDeliver([ags EXCEPT ![j].heap = AgentHeap(copy.s), ![j].inbox = Append(@, [buffer |-> copy.v, id |-> id])], j + 1, slots, id)
AgentPerform(i, c) ==
  LET s == AgentEnter(i, c)
      m == c.value.method
      a1 == Arg(c.value.args, 1)
      a2 == Arg(c.value.args, 2)
      reporters == {j \in DOMAIN agents : agents[j].reports # <<>>}
  IN CASE m = "atomics" -> AgentAtomics(i, c, AtomicsOperation(s, a1, a2))
       [] m = "agentGetReport" /\ reporters = {} -> AgentContinue(i, agents, c, Ok(s, Null))
       [] m = "agentGetReport" /\ reporters # {} ->
            LET j == CHOOSE j \in reporters : \A k \in reporters : j <= k
            IN AgentContinue(i, [agents EXCEPT ![j].reports = Tail(@)], c, Ok(s, Head(agents[j].reports)))
       [] m \in {"agentSleep", "agentLeaving"} -> AgentContinue(i, agents, c, Ok(s, Undefined))
       [] m = "agentReceiveBroadcast" -> AgentContinue(i, [agents EXCEPT ![i].callback = a1], c, Ok(s, Undefined))
       [] m = "agentReport" ->
            LET r == Call(s, Intrinsic(s, "String"), Undefined, <<a1>>)
            IN IF IsAbrupt(r) THEN AgentContinue(i, agents, c, r)
               ELSE AgentContinue(i, [agents EXCEPT ![i].reports = Append(@, Val(r))], c, Ok(r.s, Undefined))
       [] m = "agentStart" ->
            IF ~IsString(a1) THEN Assert(FALSE, "tla-ts can't start one of test262's agents from a value that isn't a string")
            ELSE IF Len(agents) = AgentLimit THEN Assert(FALSE, "tla-ts can't yet explore the orders of more than one of test262's agents")
            ELSE LET r == CreateAgentRealm(InitialState @@ [agentsStarted |-> TRUE, blocks |-> <<>>])
                 IN AgentContinue(i, Append(agents, [state |-> [kind |-> "script", source |-> a1.value], heap |-> AgentHeap(r.s),
                                                     realm |-> Val(r), callback |-> Undefined, inbox |-> <<>>, reports |-> <<>>]),
                                  c, Ok([s EXCEPT !.agentsStarted = TRUE], Undefined))
       [] m = "agentBroadcast" ->
            IF ~IsObject(a1) \/ O(s, a1).class # "arrayBuffer" \/ ~O(s, a1).slots.shared \/ IsObject(a2)
            THEN Assert(FALSE, "tla-ts can't broadcast to test262's agents other than a SharedArrayBuffer and a primitive")
            ELSE IF \E w \in Range(s.waiters) : w.buffer = a1 THEN ${AGENT_STOPS.shared}
            ELSE LET t == AgentShare(s, a1)
                 IN AgentSave(i, t, [AgentDeliver(agents, 2, O(t, a1).slots, a2)
                                     EXCEPT ![i].state = [kind |-> "broadcast", c |-> c]])
       [] m = "agentMonotonicNow" -> ${CLOCK_STOP}
AgentGo(next) == agents' = next.agents /\ memory' = next.memory
AgentStep(i) ==
  /\ i \in DOMAIN agents
  /\ LET a == agents[i]
         state == a.state
     IN CASE state.kind = "suspended" -> AgentGo(AgentPerform(i, state.c))
          [] state.kind = "ready" -> AgentGo(AgentContinue(i, agents, state.c, Ok(AgentEnter(i, state.c), state.value)))
          [] state.kind = "broadcast" ->
               /\ \A j \in DOMAIN agents : agents[j].inbox = <<>>
               /\ AgentGo(AgentContinue(i, agents, state.c, Ok(AgentEnter(i, state.c), Undefined)))
          [] state.kind = "blocked" ->
               LET s == [AgentEnter(i, state.c) EXCEPT !.waiters = SelectSeq(@, LAMBDA w : "agent" \notin DOMAIN w \/ w.agent # i)]
               IN state.canTimeOut /\ AgentGo(AgentContinue(i, agents, state.c, Ok(s, SV("timed-out"))))
          [] state.kind = "script" -> AgentGo(AgentSettle(i, AgentScript(AgentStart(i), state.source), agents))
          [] state.kind = "idle" ->
               /\ a.inbox # <<>>
               /\ AgentGo(AgentSettle(i, AgentCallArgumentsAt(<<0, 0>>, a.callback, Undefined,
                                                              Ok(AgentStart(i), <<Head(a.inbox).buffer, Head(a.inbox).id>>)),
                                      [agents EXCEPT ![i].inbox = Tail(@)]))
          [] OTHER -> FALSE
AgentLive == agents[1].state.kind \in {"suspended", "ready", "broadcast", "blocked"}
Init ==
  \E r \in ClockRuns(<<>>, InitialState @@ [agentsStarted |-> FALSE, blocks |-> <<>>]) :
    LET next == AgentSettle(1, r, <<[state |-> Empty, heap |-> Empty, realm |-> 1, callback |-> Undefined, inbox |-> <<>>, reports |-> <<>>]>>)
    IN agents = next.agents /\ memory = next.memory
AgentCanStep(a) ==
  \/ a.state.kind \in {"suspended", "ready", "script"}
  \/ a.state.kind = "broadcast" /\ \A j \in DOMAIN agents : agents[j].inbox = <<>>
  \/ a.state.kind = "blocked" /\ a.state.canTimeOut
  \/ a.state.kind = "idle" /\ a.inbox # <<>>
Next ==
  \/ AgentLive /\ \E i \in DOMAIN agents : AgentStep(i)
  \/ (~AgentLive \/ \A i \in DOMAIN agents : ~AgentCanStep(agents[i])) /\ UNCHANGED AgentVars
AgentSpec == Init /\ [][Next]_AgentVars /\ \A i \in 1..AgentLimit : WF_AgentVars(AgentLive /\ AgentStep(i))
AgentEnds == ${options.kind === "search" ? `[](agents[1].state.kind # "sought")` : `<>(agents[1].state.kind = "ended")`}`);

export const getSchedulingReason = (
  status: string,
  message: string | undefined,
  prints: readonly string[],
) => {
  const fields = /^\[\s*name \|->\s*<<([^>]*)>>,\s*message \|->\s*<<([^>]*)>>/.exec(
    prints.at(-1) ?? "",
  );
  const outcome =
    status === "liveness-violation"
      ? "the main agent ends"
      : message?.includes("the script threw an exception") === true
        ? `the test throws ${parsePrintedUnits(fields?.[2]) || parsePrintedUnits(fields?.[1])}`
        : `the test fails with "${message ?? status}"`;
  return `tla-ts can't tell whether ${outcome}, which the host's scheduling decides`;
};

export const CONFIG = `INIT Init
NEXT Next
CONSTANTS None = None Empty = Empty Absent = Absent
${[...HOOKS.keys()].map((hook) => `CONSTANT ${hook} <- Program${hook}`).join("\n")}
`;

export const AGENT_CONFIG = CONFIG.replace(
  "INIT Init\nNEXT Next",
  [
    "SPECIFICATION AgentSpec",
    "PROPERTY AgentEnds",
    "CONSTANT HostAgentSuspend <- AgentSuspend",
    "CONSTANT AtomicsBuiltin <- AgentAtomicsBuiltin",
    "CONSTANT BlockWaiter <- AgentBlockWaiter",
    "CONSTANT WaiterBuffer <- AgentWaiterBuffer",
    "CONSTANT BufferBlock <- AgentBlock",
    "CONSTANT SetBufferBlock <- AgentSetBlock",
  ].join("\n"),
);

export const OOB_TEXT_PREFIX = "\u0000OOB:";
export const PREPARED_FILE = "js-tla-runtime.json";
export const REALM_FILE = "js-tla-realm.json";
export const STREAMS_FILE = "js-tla-runtime.streams";

class DecodedMap<Key, Entry> extends Map<Key, Entry> {
  readonly #holders: ReadonlyMap<Key, LazyCell<Entry>>;

  constructor(holders: ReadonlyMap<Key, LazyCell<Entry>>) {
    super();
    this.#holders = holders;
  }

  override get size() {
    return this.#holders.size;
  }

  override has(key: Key) {
    return this.#holders.has(key);
  }

  override get(key: Key) {
    return this.#holders.get(key)?.get();
  }

  #getAll() {
    const all = new Map<Key, Entry>();
    for (const [key, holder] of this.#holders) all.set(key, holder.get());
    return all;
  }

  override forEach(callback: (value: Entry, key: Key, map: Map<Key, Entry>) => void) {
    for (const [key, value] of this.#getAll()) callback(value, key, this);
  }

  override entries() {
    return this.#getAll().entries();
  }

  override keys() {
    return this.#holders.keys();
  }

  override values() {
    return this.#getAll().values();
  }

  override [Symbol.iterator]() {
    return this.entries();
  }
}

const isPreparedGraph = (graph: unknown): graph is PreparedGraph =>
  typeof graph === "object" && graph !== null && "modules" in graph && Array.isArray(graph.modules);

const createLazyLevels = (
  cells: readonly LazyCell<OperatorLevels | undefined>[],
): (OperatorLevels | undefined)[] =>
  new Proxy(cells as unknown as (OperatorLevels | undefined)[], {
    get(target, property, receiver) {
      if (property === LAZY_LEVELS) return true;
      if (typeof property === "string") {
        const index = Number(property);
        if (Number.isInteger(index) && index >= 0 && index < target.length) {
          return cells[index].get();
        }
      }
      return Reflect.get(target, property, receiver);
    },
  });

const isDecodedDefinition = (value: object): value is Definition =>
  "kind" in value && "name" in value && "body" in value;

export const readPreparedModules = (
  encoded: EncodedGraph,
  oobTexts?: readonly (() => string)[],
): PreparedModule[] => {
  const letOwners = new LazyLetOwners();
  const letFree = new WeakSet<object>();
  const deferredBodyGroup: DeferredBodyGroup = {};
  const graph = decodeGraph(encoded, PLAIN_VALUE_REVIVER, {
    onDeferred: (object, key) => {
      if (key === "body" && isDecodedDefinition(object)) {
        markDeferredBodyBuilt(object);
        if (!letFree.has(object)) {
          letOwners.defer(object);
        }
      }
    },
  });
  if (!isPreparedGraph(graph)) throw new TlaGraphError("A bundled graph holds no modules");
  for (const prepared of graph.modules) {
    const facts = prepared.facts;
    const definitions = prepared.module.definitions;
    if (facts !== undefined) {
      const slots = facts.definitionSlots;
      const letStarts = facts.letStarts;
      for (let index = 0; index < definitions.length; index++) {
        const definition = definitions[index];
        const isDeferred =
          definition instanceof DeferredOperatorDefinition && definition.isBodyDeferred();
        if (isDeferred) {
          registerDeferredBody(definition, deferredBodyGroup);
        }
        const slot = slots.get(definition.name);
        if (slot !== undefined && letStarts[slot + 1] === letStarts[slot]) {
          letFree.add(definition);
        } else if (!isDeferred) {
          letOwners.defer(definition);
        }
      }
    } else {
      for (let index = 0; index < definitions.length; index++) {
        const definition = definitions[index];
        const isDeferred =
          definition instanceof DeferredOperatorDefinition && definition.isBodyDeferred();
        if (isDeferred) {
          registerDeferredBody(definition, deferredBodyGroup);
        }
        if (!isDeferred) letOwners.defer(definition);
      }
    }
  }
  return graph.modules.map((prepared) => {
    const levels = prepared.levels && createLazyLevels(prepared.levels);
    const values = new DecodedMap(prepared.values);
    const module: PreparedModule = {
      ...prepared,
      letOwners,
      tokens: [],
      levels,
      values,
      facts: prepared.facts === undefined ? undefined : createPackedFactsMap(prepared.facts),
    };
    if (oobTexts !== undefined && prepared.text.startsWith(OOB_TEXT_PREFIX)) {
      const sliceIndex = Number(prepared.text.slice(OOB_TEXT_PREFIX.length));
      const readText = oobTexts[sliceIndex];
      let cachedText: string | undefined;
      Object.defineProperty(module, "text", {
        enumerable: true,
        configurable: true,
        get: () => (cachedText ??= readText()),
      });
    }
    return module;
  });
};

export const getGlobalNames = (properties: RealmQuery["properties"]) =>
  properties
    .filter((property) => property.owner === "GlobalObject")
    .map((property) => property.key);

export const readPrepared = (
  prepared: PreparedHost,
  oobTexts?: readonly (() => string)[],
  loadExtensionsGraph?: () => EncodedGraph,
): RuntimeParts => ({
  modules: readPreparedModules(prepared.graph, oobTexts),
  getExtensions: () =>
    readPreparedModules(
      loadExtensionsGraph !== undefined ? loadExtensionsGraph() : prepared.extensions,
    ),
  families: prepared.families,
  gates: prepared.gates,
  internalKeys: prepared.internalKeys,
  resumableSteps: prepared.resumableSteps,
  globals: getGlobalNames(prepared.realmQuery.properties),
});

export const createJsTlaRuntime = (parts: RuntimeParts, realm: HostRealm): JsTlaRuntime => {
  let extensions: ReadonlyMap<string, PreparedModule> | undefined;
  const getView = createModuleView(parts.modules[parts.modules.length - 1]);
  const viewCache = new Map<string, PreparedModule>();
  const MAX_VIEW_CACHE = 16;
  return {
    modules: parts.modules.slice(0, -1),
    getView: (names, leaves) => {
      const sortedNames = names.length > 1 ? names.toSorted() : names;
      const sortedLeaves = leaves.length > 1 ? leaves.toSorted() : leaves;
      const key = `${sortedNames.join("\0")}\u0001${sortedLeaves.join("\0")}`;
      const cached = viewCache.get(key);
      if (cached !== undefined) {
        viewCache.delete(key);
        viewCache.set(key, cached);
        return cached;
      }
      const viewed = getView(names, leaves);
      viewed.view = { names, leaves };
      if (viewCache.size >= MAX_VIEW_CACHE) {
        const oldest = viewCache.keys().next().value;
        if (oldest !== undefined) viewCache.delete(oldest);
      }
      viewCache.set(key, viewed);
      return viewed;
    },
    names: new Set(
      parts.modules.flatMap((prepared) =>
        [
          ...prepared.module.constants,
          ...prepared.module.variables,
          ...prepared.module.definitions,
        ].map((declared) => declared.name),
      ),
    ),
    families: parts.families,
    internalKeys: new Set(parts.internalKeys),
    resumableSteps: new Set(parts.resumableSteps),
    globals: new Set(parts.globals),
    gates: parts.gates,
    realm,
    getExtension: (name) => {
      extensions ??= new Map(parts.getExtensions().map((extension) => [extension.name, extension]));
      return extensions.get(name);
    },
  };
};

// Bun gives itself Node's version but has its own globals, so only Node records a realm.
export const recordNodeRealm = (query: RealmQuery) => {
  const bun = globalThis.process?.versions.bun;
  if (bun !== undefined) throw new TlaError(`tla-ts can't record the host on Bun ${bun}`);
  return recordHostRealm(query);
};

export const getPreparedRealm = (prepared: PreparedHost): HostRealm => {
  if (globalThis.process?.versions.bun === undefined) return recordNodeRealm(prepared.realmQuery);
  const path = process.getBuiltinModule("node:path").join(import.meta.dirname, REALM_FILE);
  return JSON.parse(process.getBuiltinModule("node:fs").readFileSync(path, "utf8"));
};

export const readPreparedHost = (
  forDifferential = false,
):
  | {
      prepared: PreparedHost;
      oobTexts: (() => string)[];
      loadExtensionsGraph?: () => EncodedGraph;
    }
  | undefined => {
  const fileSystem = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const getPath = (name: string) => path.join(import.meta.dirname, name);
  if (!fileSystem.existsSync(getPath(PREPARED_FILE))) return undefined;
  const written: WrittenPreparedHost = JSON.parse(
    fileSystem.readFileSync(getPath(PREPARED_FILE), "utf8"),
  );
  const buffer = fileSystem.readFileSync(getPath(STREAMS_FILE));
  const layout = written.binaryLayout;
  const textSlices = written.textSlices ?? [];
  const sliceBytes = (index: number, align = 4): Uint8Array | undefined => {
    const [offset, length] = layout[index];
    if (length === 0) return undefined;
    const view = buffer.subarray(offset, offset + length);
    return (view.byteOffset & (align - 1)) === 0 ? view : Uint8Array.from(view);
  };
  const readInt32Slice = (index: number): Int32Array | undefined => {
    if (index >= layout.length) return undefined;
    const bytes = sliceBytes(index, 4);
    return bytes === undefined
      ? undefined
      : new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >>> 2);
  };
  const readFloat64Slice = (index: number): Float64Array | undefined => {
    if (index >= layout.length) return undefined;
    const bytes = sliceBytes(index, 8);
    return bytes === undefined
      ? undefined
      : new Float64Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >>> 3);
  };
  const buildTables = (
    strings: string[],
    shapes: string[][],
    numbers: number[] | Float64Array,
    segments: number[] | Int32Array | undefined,
    deferredShapes: number[] | undefined,
    lazyPool: number[] | Int32Array | undefined,
  ): EncodedGraph["tables"] =>
    lazyPool !== undefined
      ? [strings, shapes, numbers, segments, deferredShapes, lazyPool]
      : deferredShapes !== undefined
        ? [strings, shapes, numbers, segments, deferredShapes]
        : segments !== undefined
          ? [strings, shapes, numbers, segments]
          : [strings, shapes, numbers];
  const hasBinaryStarts = layout.length >= 8;
  const graphStarts = hasBinaryStarts ? readInt32Slice(4) : written.graph.tables[3];
  const graphLazyStarts = hasBinaryStarts ? readInt32Slice(5) : written.graph.tables[5];
  const extensionStarts = hasBinaryStarts ? readInt32Slice(6) : written.extensions.tables[3];
  const extensionLazyStarts = hasBinaryStarts ? readInt32Slice(7) : written.extensions.tables[5];
  const graphNumbers =
    (layout.length > 8 ? readFloat64Slice(8) : undefined) ?? written.graph.tables[2];
  const graphStringsBin = written.graph.tables[0];
  const readExtTables = (): EncodedGraph["tables"] => {
    if (layout.length > 9 && layout[9][1] > 0) {
      const [offset, length] = layout[9];
      return JSON.parse(buffer.toString("utf8", offset, offset + length)) as EncodedGraph["tables"];
    }
    return written.extensions.tables;
  };
  if (forDifferential) {
    const graphStrings = graphStringsBin.slice();
    for (const [stringIndex, offset, length] of textSlices) {
      graphStrings[stringIndex] = buffer.toString("utf8", offset, offset + length);
    }
    const readStream = (
      index: number,
      starts: number[] | Int32Array | undefined,
      lazyStarts: number[] | Int32Array | undefined,
    ) => {
      const [offset, length] = layout[index];
      if (length === 0) {
        return {
          stream: "",
          starts: starts === undefined ? undefined : Array.from(starts),
          lazyStarts: lazyStarts === undefined ? undefined : Array.from(lazyStarts),
        };
      }
      if (written.binaryStream === true) {
        return convertBinaryToAsciiStream(
          buffer.subarray(offset, offset + length),
          starts,
          lazyStarts,
        );
      }
      return {
        stream: buffer.toString("latin1", offset, offset + length),
        starts: starts === undefined ? undefined : Array.from(starts),
        lazyStarts: lazyStarts === undefined ? undefined : Array.from(lazyStarts),
      };
    };
    const readBase64 = (index: number) => {
      const [offset, length] = layout[index];
      return length === 0 ? undefined : buffer.subarray(offset, offset + length).toString("base64");
    };
    const graphDecoded = readStream(0, graphStarts, graphLazyStarts);
    const extDecoded = readStream(2, extensionStarts, extensionLazyStarts);
    const graphBytes = readBase64(1);
    const extBytes = readBase64(3);
    const { binaryLayout: _b, binaryStream: _bs, textSlices: _t, ...rest } = written;
    const rawExtTables = readExtTables();
    const graphTables = buildTables(
      graphStrings,
      written.graph.tables[1],
      graphNumbers instanceof Float64Array ? Array.from(graphNumbers) : graphNumbers,
      graphDecoded.starts,
      written.graph.tables[4],
      graphDecoded.lazyStarts,
    );
    const extTables = buildTables(
      rawExtTables[0],
      rawExtTables[1],
      rawExtTables[2],
      extDecoded.starts,
      rawExtTables[4],
      extDecoded.lazyStarts,
    );
    return {
      prepared: {
        ...rest,
        graph: {
          tables: graphTables,
          stream: graphDecoded.stream,
          ...(graphBytes === undefined ? {} : { bytes: graphBytes }),
        },
        extensions: {
          tables: extTables,
          stream: extDecoded.stream,
          ...(extBytes === undefined ? {} : { bytes: extBytes }),
        },
      },
      oobTexts: [],
    };
  }
  const oobTexts = textSlices.map(
    ([_stringIndex, offset, length]) =>
      () =>
        buffer.toString("utf8", offset, offset + length),
  );
  const [gStreamOff, gStreamLen] = layout[0];
  const [eStreamOff, eStreamLen] = layout[2];
  const isBinaryStream = written.binaryStream === true;
  const loadExtensionsGraph = (): EncodedGraph => {
    const rawExtTables = readExtTables();
    return {
      tables: buildTables(
        rawExtTables[0],
        rawExtTables[1],
        rawExtTables[2],
        extensionStarts,
        rawExtTables[4],
        extensionLazyStarts,
      ),
      stream: "",
      streamBytes: buffer.subarray(eStreamOff, eStreamOff + eStreamLen),
      isBinaryStream,
      rawBytes: sliceBytes(3),
    };
  };
  return {
    prepared: {
      ...written,
      graph: {
        tables: buildTables(
          graphStringsBin,
          written.graph.tables[1],
          graphNumbers,
          graphStarts,
          written.graph.tables[4],
          graphLazyStarts,
        ),
        stream: "",
        streamBytes: buffer.subarray(gStreamOff, gStreamOff + gStreamLen),
        isBinaryStream,
        rawBytes: sliceBytes(1),
      },
      extensions: {
        tables: [[], [], []],
        stream: "",
      },
    },
    oobTexts,
    loadExtensionsGraph,
  };
};

export const applyPreparedModuleGlobals = (realm: HostRealm, prepared: PreparedHost) => {
  const records = prepared.moduleGlobalRecords;
  if (records === undefined || prepared.nodeVersion !== globalThis.process?.versions.node) return;
  const globals = realm.moduleGlobals;
  for (let index = 0; index < globals.length; index++) {
    const name = globals[index].name;
    if (name !== "localStorage" && Object.hasOwn(records, name)) {
      const value = records[name];
      globals[index] = { name, record: value === null ? undefined : value };
    }
  }
};

export const tryPrepareFastRuntime = (directory: string): JsTlaRuntime | undefined => {
  const loaded = readPreparedHost(false);
  const prepared = loaded?.prepared;
  if (prepared?.textsHash !== getJsTlaDirectoryHash(directory)) return undefined;
  const realm = getPreparedRealm(prepared);
  if (getRuntimeRealmKey(realm) !== prepared.realmKey) return undefined;
  applyPreparedModuleGlobals(realm, prepared);
  return createJsTlaRuntime(
    readPrepared(prepared, loaded?.oobTexts, loaded?.loadExtensionsGraph),
    realm,
  );
};
