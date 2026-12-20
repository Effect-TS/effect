import ts from "@typescript/typescript6";
import type { Bound, Definition, Expression } from "../../ast";
import { parseConfig } from "../../config";
import { parseModule } from "../../parser";
import { TlaTypeScriptError } from "../../errors";
import { ExportTables } from "../../export-tables";
import { printDefinition } from "../../printer";
import { getCommonJsExports, hasModifier, isCast } from "../context";
import { getCompiledText, getDomDeclarationText, parseFile, type Library } from "../program";
import { CANONICAL_MODULE } from "./canonical";
import { getExitCondition, getLoweredBindings, LOWERED_DEFINITIONS } from "./lowered";
import { getClockRuns } from "./clock";
import { getNativeFunctions, isIndexKey } from "./native";
import { NATIVE_MODULE } from "./native-module";
import type { LiteralValue } from "./call-sites";
import { printCode } from "./code-tree";
import { compileToJsTla, type JsTlaSpec } from "./compile";
import {
  ANY_TERM,
  frameModel,
  getDomainKey,
  type ExportCounts,
  type JsTlaScript,
  SKIPPED_EXPORT,
  UNKNOWN_VALUES,
} from "./frame";
import { foldNames } from "./library";
import { getNumber } from "./code-store";
import type { JsTlaRuntime } from "./prepare";
import type { ServiceVariables } from "./linearize";
import { getIoDriverCode, IO_CALLS, IO_DRIVER, IO_LOAD, IO_STEPS } from "./io";
import {
  DRIVER,
  DRIVER_CODE,
  DRIVER_IMPORT,
  type DomTables,
  getDomTablesFromText,
  getReactProject,
} from "./react";
import { getModuleFormat } from "./resolve";
import { prepareRefinements, type PreparedRefinement } from "./refinement";
import { stripTypes } from "./strip-types";
import { getHostSystem, type ProgramSystem } from "../system";
import { getUnitsOf, isTlaString } from "./units";

interface JsTlaModel extends JsTlaSpec {
  isScript: false;
  notes: string[];
  exportCounts: ExportCounts | undefined;
  frame: string;
  exportTables: ReadonlyMap<string, number>;
  shownNames: ReadonlyMap<string, string>;
  stateVariables: readonly string[];
  hasView: boolean;
  isLowered: boolean;
  serviceVariables: ServiceVariables | undefined;
}

const ENDLESS_STEPS = 20;

const DEFAULT_CALLS = 2;

const MOST_EVENTS = 10;

const MODEL_DEFINITIONS =
  foldNames(String.raw`CharacterOf == [u \in {CharacterUnits[c] : c \in DOMAIN CharacterUnits} |-> CHOOSE c \in DOMAIN CharacterUnits : CharacterUnits[c] = u]
RECURSIVE UnitsToString(_)
UnitsToString(units) ==
  IF units = <<>> THEN ""
  ELSE IF Head(units) \notin DOMAIN CharacterOf THEN Assert(FALSE, "tla-ts can't show a string of a character TLA+ strings lack")
  ELSE CharacterOf[Head(units)] \o UnitsToString(Tail(units))
\* The value that the module binds to name.
BindingValue(s, name) == GetValue(s, Val(ResolveBinding(s, ModelContext(s), name, TRUE)))
\* The function that a call of name calls: the one that the module binds to name, or, where name
\* is module.exports. and a key, the one that module.exports holds at the key in the call's state,
\* as a program that requires the module reads it there.
CalledValue(s, name) ==
  IF Len(name) <= 15 \/ SubSeq(name, 1, 15) # N("module.exports.") THEN BindingValue(s, name) ELSE
  IF HostEntryFile \notin DOMAIN s.required THEN Assert(FALSE, "tla-ts can't call " \o UnitsToString(name) \o " in a file that Node runs as no CommonJS module") ELSE
  LET exports == Get(s, s.required[HostEntryFile].module, SV("exports")) IN
  IF IsAbrupt(exports) THEN exports ELSE
  LET f == Get(exports.s, Val(exports), Str(SubSeq(name, 16, Len(name)))) IN
  IF IsAbrupt(f) \/ IsCallable(f.s, Val(f)) THEN f
  ELSE Assert(FALSE, "tla-ts can't call " \o UnitsToString(name) \o ", which holds no function as the call reads it")
\* What a call reads at path from r's value, and the value it read that from: [r, this].
RECURSIVE PathRead(_, _, _)
PathRead(r, this, path) ==
  IF path = <<>> \/ IsAbrupt(r) THEN [r |-> r, this |-> this]
  ELSE IF ~IsObject(Val(r)) THEN Assert(FALSE, "tla-ts can't read a constructor from a value that isn't an object")
  ELSE PathRead(Get(r.s, Val(r), Str(Head(path))), Val(r), Tail(path))
NotExited(r) == IF IsExiting(r.s) THEN Assert(FALSE, "tla-ts can't check a function that calls process.exit") ELSE r
\* A call of the function that the module's binding Head(path) holds at the properties Tail(path),
\* as Node calls ns.f(...) with ns as its this, or, where isNew, a new of it, and the jobs and
\* tasks it leaves.
PathCall(s, path, isNew, args) ==
  LET read == PathRead(BindingValue(s, Head(path)), Undefined, Tail(path))
      f == read.r
  IN IF IsAbrupt(f) THEN f ELSE
  IF ~IsCallable(f.s, Val(f)) \/ (isNew /\ ~IsConstructor(f.s, Val(f))) THEN Assert(FALSE, "tla-ts can't call " \o UnitsToString(Head(path)) \o "'s constructor, which holds no function as the call reads it")
  ELSE LET r == IF isNew THEN Construct(f.s, Val(f), args, Val(f)) ELSE Call(f.s, Val(f), read.this, args) IN
  NotExited(IF IsAbrupt(r) THEN r ELSE ModelSettle(r))
\* A call of the function that name names, or, where helper names one of the module's bindings, a
\* call of the function that it holds with that function and args, and the jobs and tasks it leaves,
\* which may exit the process.
HelperCall(s, name, helper, args) ==
  LET f == CalledValue(s, name)
      g == IF IsAbrupt(f) \/ helper = <<>> THEN f ELSE BindingValue(f.s, helper)
  IN IF IsAbrupt(g) THEN g ELSE
  LET r == Call(g.s, Val(g), Undefined, IF helper = <<>> THEN args ELSE <<Val(f)>> \o args) IN
  IF IsAbrupt(r) THEN r ELSE ModelSettle(r)
\* The driver's function that a call of name goes through: where name names a React component, a
\* render of it with the props args, as react-dom/server's renderToString renders it, or, where it
\* names a React hook, a render of a component that calls it with args, and <<>> for a plain call.
ActionHelper(name) ==
  CASE name \in RenderedComponents -> N("${DRIVER.render}") [] name \in RenderedHooks -> N("${DRIVER.renderHook}") [] OTHER -> <<>>
ActionCall(s, name, args) == HelperCall(s, name, ActionHelper(name), args)
ModelCall(s, name, args) == NotExited(ActionCall(s, name, args))
TimerStop == Assert(FALSE, "tla-ts can't fire a user's next event after a timer starts: the user may act before it fires or after")
\* A call of the driver's function that helper names with args, which stops where the call, or the
\* jobs and tasks it leaves, start a timer, and the jobs and tasks it leaves.
DriverCall(s, helper, args) ==
  LET g == BindingValue(s, helper) IN IF IsAbrupt(g) THEN g ELSE
  LET r == Call(g.s, Val(g), Undefined, args) IN
  IF IsAbrupt(r) THEN r ELSE IF Val(r) = True THEN TimerStop ELSE
  LET t == ModelSettle(r) IN
  IF IsAbrupt(t) THEN t ELSE
  LET c == ModelCall(t.s, N("${DRIVER.timed}"), <<>>) IN
  IF IsAbrupt(c) THEN c ELSE IF Val(c) = True THEN TimerStop ELSE t
\* A mount of the React component that name names with the props args, as react-dom/client mounts it.
MountCall(s, name, args) ==
  LET f == CalledValue(s, name) IN IF IsAbrupt(f) THEN f ELSE NotExited(DriverCall(f.s, N("${DRIVER.mount}"), <<Val(f)>> \o args))
${getClockRuns("ActionCall(t, call.name, call.args)", "[c |-> r.c, s |-> CanonicalState([r.s EXCEPT !.written = FALSE, !.writeMark = [objects |-> 0, environments |-> 0]])]")}
\* Whether a step threw an error that JS.tla made, with the message that Node writes, which no
\* program reads.
IsHostMessage(r) == IsObject(r.c.value) /\ O(r.s, r.c.value).class = "error" /\ "hostMessage" \in DOMAIN O(r.s, r.c.value).slots
\* The name of the constructor of what a step threw, as Node prints it before the message.
ThrownErrorName(r) == UnitsToString(ThrownNameUnits(ThrownName(r.s, r.c.value)))
\* The text of what a step threw: an error's message, as Node prints it, or the value as a string.
ThrownText(r) ==
  LET v == r.c.value
      m == IF IsObject(v) THEN Get(r.s, v, SV("message")) ELSE Ok(r.s, Undefined)
      t == IF ~IsAbrupt(m) /\ IsString(Val(m)) THEN m ELSE ToStr(r.s, v)
  IN IF ~IsAbrupt(t) /\ IsString(Val(t)) THEN UnitsToString(Val(t).value) ELSE "a value that isn't a string"
\* The text of what a check's call threw, which names an error whose message Node writes.
CheckText(r) == IF IsHostMessage(r) THEN ThrownErrorName(r) \o ", with the message that Node writes" ELSE ThrownText(r)
\* Whether a step threw an error that the engine raised itself, rather than one the program made.
IsEngineError(r) == IsObject(r.c.value) /\ O(r.s, r.c.value).class = "error" /\ "engine" \in DOMAIN O(r.s, r.c.value).slots
\* Whether a step threw a fault: an engine's error of a kind that marks a bug, as reading a property
\* of undefined or calling a value that isn't a function does, which the function's documentation,
\* of the names in documented, doesn't say it throws, or any error where documented holds never.
IsFault(r, documented) ==
  "never" \in documented \/ (IsEngineError(r) /\ O(r.s, r.c.value).slots.engine \in {"TypeError", "RangeError", "ReferenceError"} \ documented)
\* Whether a step threw an error that React or React DOM made, as they do where a component loops on
\* its updates or changes its hooks, which the top frame of the error's stack shows.
IsReactError(r) ==
  /\ IsObject(r.c.value)
  /\ O(r.s, r.c.value).class = "error"
  /\ "trace" \in DOMAIN O(r.s, r.c.value).slots
  /\ "callers" \in DOMAIN O(r.s, r.c.value).slots.trace
  /\ LET trace == O(r.s, r.c.value).slots.trace
         top == IF "at" \in DOMAIN trace THEN trace.at ELSE trace.callers.site
     IN top # <<>> /\ HostReactFile(PositionFile(top))
\* Whether a component whose render with react-dom/server threw thrown is still mounted: where the
\* render returned, or threw an error that React made, as a component that loops on its updates
\* makes, and that react-dom/server makes too where a component suspends without a Suspense boundary,
\* which only the mount tells apart.
IsMountable(thrown) == thrown = <<>> \/ IsReactError(thrown[1])
\* The text of an engine's error, as Node prints it: the error's name, then its message.
EngineText(r) == IF IsHostMessage(r) THEN CheckText(r) ELSE ThrownErrorName(r) \o ": " \o ThrownText(r)
\* The text of what a check's call threw, as a violation or a note shows it.
OutcomeText(r) == IF IsEngineError(r) THEN EngineText(r) ELSE CheckText(r)
\* The text of what the user's event a, <<state, kind, target, value>>, threw, or of the reason of a
\* promise that it left rejected with no handler, as a violation shows it.
EventText(a, r) ==
  LET name == a[2] \o " " \o a[3] \o (IF a[2] = "change" THEN " " \o ToString(a[4]) ELSE "")
      text == IF IsObject(r.c.value) /\ O(r.s, r.c.value).class = "error" THEN EngineText(r) ELSE CheckText(r)
  IN IF r.c.target # Empty /\ r.c.target.kind = "rejection" THEN name \o " leaves a promise rejected with no handler: " \o text
     ELSE name \o " throws: " \o text
Completed(r) == IF r.c.type = "throw" THEN Assert(FALSE, ThrownText(r)) ELSE r
\* A step's state, which starts counting the writes to what exists.
StepStart(s) == [s EXCEPT !.written = FALSE, !.writeMark = [objects |-> s.objs.size, environments |-> s.envs.size]]
\* Whether the records of heap h up to mark are those of before, or Kept of them.
HeapKept(before, h, mark, Kept(_, _)) ==
  /\ h.size >= mark
  /\ \A p \in 1..((mark + HeapPageSize - 1) \div HeapPageSize) :
       h.pages[p] = before.pages[p]
       \/ \A i \in 1..(IF p * HeapPageSize > mark THEN mark - (p - 1) * HeapPageSize ELSE HeapPageSize) : Kept(before.pages[p][i], h.pages[p][i])
\* Whether a check's call left the object o, which existed before it, as it was, or only added
\* entries to a WeakMap or a WeakSet under keys that it made, objects above mark.
WeakKept(o, after, mark) ==
  \/ o = after
  \/ /\ o.class = "weakMap"
     /\ [after EXCEPT !.slots.weakMapData = o.slots.weakMapData] = o
     /\ \A k \in DOMAIN o.slots.weakMapData : k \in DOMAIN after.slots.weakMapData /\ after.slots.weakMapData[k] = o.slots.weakMapData[k]
     /\ \A k \in DOMAIN after.slots.weakMapData \ DOMAIN o.slots.weakMapData : IsObject(k) /\ k.id > mark
  \/ /\ o.class = "weakSet"
     /\ [after EXCEPT !.slots.weakSetData = o.slots.weakSetData] = o
     /\ o.slots.weakSetData \subseteq after.slots.weakSetData
     /\ \A k \in after.slots.weakSetData \ o.slots.weakSetData : IsObject(k) /\ k.id > mark
\* Whether a check's call, from s to t, left every object, environment and other part of the state
\* that existed as it started as it was, but for the entries WeakKept allows: what it made is then
\* reachable from nothing that existed, so no check or later call can read what it wrote.
CheckKept(s, t) ==
  /\ [t EXCEPT !.objs = s.objs, !.envs = s.envs, !.envsHeld = s.envsHeld, !.written = s.written, !.out = s.out] = s
  /\ HeapKept(s.envs, t.envs, s.writeMark.environments, LAMBDA e, after : e = after)
  /\ HeapKept(s.objs, t.objs, s.writeMark.objects, LAMBDA o, after : WeakKept(o, after, s.writeMark.objects))
\* Whether a check's call r, from s, changed what existed as it started, where CheckKept can't
\* show that nothing reads the change.
IsChanged(s, r) == r.s.written /\ ~CheckKept(s, r.s)
ChangedStop(name) ==
  Assert(FALSE, "tla-ts can't check " \o UnitsToString(name) \o " as a function that changes nothing: its call changes the program's state")
\* The kind of a value that a return type's term names: typeof's, but for null's own.
ReturnedKind(s, v) == IF IsObject(v) THEN IF IsCallable(s, v) THEN "function" ELSE "object" ELSE v.type
\* The value of property k on o's chain: <<v>>, Undefined where nothing on it has k, or <<>> where
\* an accessor or a proxy holds k, which a check can't read without running code.
RECURSIVE ChainValue(_, _, _)
ChainValue(s, o, k) ==
  IF o = Null THEN <<Undefined>>
  ELSE IF O(s, o).class = "proxy" THEN <<>>
  ELSE LET d == OrdinaryGetOwnProperty(O(s, o), k) IN
       IF d = Absent THEN ChainValue(s, O(s, o).proto, k) ELSE IF IsDataDescriptor(d) THEN <<d.value>> ELSE <<>>
\* Whether v, a value of s, is of the type that frame.ts's getTypeTerm writes as t.
RECURSIVE IsOfType(_, _, _)
IsOfType(s, v, t) ==
  LET IsAt(k, u) == LET c == ChainValue(s, v, k) IN c = <<>> \/ IsOfType(s, c[1], u)
      length == IF O(s, v).class = "array" THEN NumToInt(ChainValue(s, v, SV("length"))[1].value) ELSE -1
      key(i) == Str(NumToString(NumFromInt(i)))
  IN CASE t.kind = "any" -> TRUE
       [] t.kind = "kind" -> ReturnedKind(s, v) \in t.kinds
       [] t.kind = "literal" -> IsStrictlyEqual(v, t.value)
       [] t.kind = "union" -> \E i \in DOMAIN t.types : IsOfType(s, v, t.types[i])
       [] t.kind = "all" -> \A i \in DOMAIN t.types : IsOfType(s, v, t.types[i])
       [] ~IsObject(v) -> t.kind = "object" /\ v.type \in t.primitives
       [] O(s, v).class = "proxy" -> TRUE
       [] t.kind = "array" -> length >= 0 /\ \A i \in 0..(length - 1) : IsAt(key(i), t.element)
       [] t.kind = "tuple" -> length = Len(t.types) /\ \A i \in DOMAIN t.types : IsAt(key(i - 1), t.types[i])
       [] t.kind = "object" -> \A i \in DOMAIN t.keys : IsAt(t.keys[i], t.types[i])
\* How a check names a value that a call returns outside its return type.
ReturnedText(s, v) ==
  CASE v.type \in {"undefined", "null"} -> v.type
    [] v.type = "boolean" -> IF v = True THEN "true" ELSE "false"
    [] v.type = "number" -> UnitsToString(NumToString(v.value))
    [] v.type = "string" -> "\"" \o UnitsToString(v.value) \o "\""
    [] v.type = "symbol" -> "a symbol"
    [] v.type = "bigint" -> "a BigInt"
    [] O(s, v).class = "array" -> "an array"
    [] OTHER -> IF IsCallable(s, v) THEN "a function" ELSE "an object"
\* ReturnedText of what a call r returns outside the return type whose term is returns, or of what an async function's promise holds once fulfilled, or "".
ReturnedOf(r, returns) ==
  IF r.c.type = "throw" \/ IsExiting(r.s) THEN "" ELSE LET v == IF returns.kind # "awaited" THEN <<Val(r)>> ELSE IF Slots(r.s, Val(r)).state = "fulfilled" THEN <<Slots(r.s, Val(r)).result>> ELSE <<>> IN IF v = <<>> \/ IsOfType(r.s, v[1], IF returns.kind = "awaited" THEN returns.type ELSE returns) THEN "" ELSE ReturnedText(r.s, v[1])
\* A call of name that an assumption checks: what it throws, as data rather than a failure, <<>>
\* where it returns and the call's result where it throws, whose text ThrownText gives, whether it
\* returns and changes what existed, and ReturnedOf it.
AssumedOf(s, name, args, returns) ==
  LET r == ModelCall(s, name, args) IN
  [thrown |-> IF r.c.type = "throw" THEN <<r>> ELSE <<>>, changed |-> r.c.type # "throw" /\ IsChanged(s, r),
   returned |-> ReturnedOf(r, returns)]
\* AssumedOf of the arguments that c converts, [s, args], with them, which the later checks of
\* functions of the same parameters' domains call with rather than converting them again.
ConvertedAssumedOf(c, name, returns) ==
  LET outcome == AssumedOf(c.s, name, c.args, returns) IN
  [thrown |-> outcome.thrown, changed |-> outcome.changed, returned |-> outcome.returned, converted |-> c]
\* A call of name that a check makes, which stops where it changes what existed as the check
\* started, as only a step may change the state: the frame reads a function as a check where it
\* sees no change.
CheckCall(s, name, args) ==
  LET r == ModelCall(s, name, args) IN IF IsChanged(s, r) THEN ChangedStop(name) ELSE r
\* Whether a call of name returns true.
HoldsOf(s, name, args) == Val(Completed(CheckCall(s, name, args))) = True
\* Whether a call of name returns, for a check that only calls it.
ReturnsOf(s, name, args) == Completed(CheckCall(s, name, args)).c.type = "normal"
\* Whether a call of name returns, for a check that only calls it, or throws an error other than a
\* fault, which the check counts as no violation.
FaultReturnsOf(s, name, args, documented) ==
  LET r == CheckCall(s, name, args) IN
  IF r.c.type = "throw" /\ IsFault(r, documented) THEN Assert(FALSE, OutcomeText(r)) ELSE TRUE
UnsettledText(name) ==
  "tla-ts can't tell whether " \o UnitsToString(name) \o " is an invariant: it returns false, and its return type may be a boolean but needn't be. Give it the return type boolean to check that it holds, or another type to check that it returns"
\* Whether a call of name returns, for a check whose return type may be a boolean but needn't be,
\* which stops where it returns false, as there it fails as an invariant and holds as a check.
SettledOf(s, name, args) ==
  IF Val(Completed(CheckCall(s, name, args))) = False THEN Assert(FALSE, UnsettledText(name)) ELSE TRUE
\* What a check shows of a value: TLA+'s values of today's compiler's model, where a number is an
\* integer, a string a string, an array a sequence, a Set a set, a Map a function, and another
\* object a record of its enumerable own data properties.
RECURSIVE Shown(_, _, _)
ShownKey(k) == IF IsArrayIndex(k) THEN NumToInt(StrToNum(k.value)) ELSE UnitsToString(k.value)
Shown(s, v, depth) ==
  IF depth > 64 THEN Assert(FALSE, "tla-ts can't show an object that holds itself") ELSE
  CASE IsRandomValue(v) ->
         Assert(FALSE, "tla-ts can't show a value made from Math.random, which the host picks at random")
    [] IsClock(v) -> ClockStop
    [] v.type = "undefined" -> TsUndefined
    [] v.type = "null" -> TsNull
    [] v.type = "boolean" -> v.value
    [] v.type = "number" ->
         IF NumIsIntegral(v.value) /\ NumFitsInt(v.value) THEN NumToInt(v.value) ELSE UnitsToString(NumToString(v.value))
    [] v.type = "string" -> UnitsToString(v.value)
    [] v.type = "object" ->
         LET o == O(s, v)
             data(k) == o.props[PropBucket(k)][k].value
             shown(k) == IF data(k) = Absent THEN Assert(FALSE, "tla-ts can't show an accessor") ELSE Shown(s, data(k), depth + 1)
         IN CASE o.class = "array" ->
                   LET length == NumToInt(data(SV("length")).value)
                       key(i) == Str(NumToString(NumFromInt(i - 1)))
                   IN [i \in 1..length |-> IF HasProp(o, key(i)) THEN shown(key(i)) ELSE TsUndefined]
              [] o.class = "set" -> {Shown(s, e, depth + 1) : e \in Range(SelectSeq(o.slots.setData, LAMBDA e : e # Empty))}
              [] o.class = "map" ->
                   LET entries == SelectSeq(o.slots.mapData, LAMBDA e : e # Empty)
                       keys == {Shown(s, entries[i].key, depth + 1) : i \in DOMAIN entries}
                   IN [k \in keys |-> Shown(s, entries[CHOOSE i \in DOMAIN entries : Shown(s, entries[i].key, depth + 1) = k].value, depth + 1)]
              [] o.class \in {"function", "builtin", "bound"} -> [function |-> UnitsToString(Val(ToStr(s, data(SV("name")))).value)]
              [] "randomKeys" \in DOMAIN o ->
                   Assert(FALSE, "tla-ts can't show an object with a key made from Math.random, which the host picks at random")
              [] OTHER ->
                   LET keys == SelectSeq(OwnKeysOf(o), LAMBDA k : IsString(k) /\ o.props[PropBucket(k)][k].enumerable = True)
                   IN [k \in {ShownKey(keys[i]) : i \in DOMAIN keys} |-> shown(keys[CHOOSE i \in DOMAIN keys : ShownKey(keys[i]) = k])]
    [] OTHER -> Assert(FALSE, "tla-ts can't show a symbol or a BigInt yet")
ShownBinding(s, name) == LET v == BindingValue(s, name) IN IF IsAbrupt(v) THEN TsUndefined ELSE Shown(v.s, Val(v), 0)
\* The elements of the Set that a call returns, which a guard chooses a parameter from.
GuardElements(s, name, args) ==
  LET r == Completed(ModelCall(s, name, args)) IN
  IF ~IsObject(Val(r)) \/ O(r.s, Val(r)).class # "set" THEN Assert(FALSE, "tla-ts can't choose a parameter from a value other than a Set")
  ELSE [state |-> r.s, elements |-> Range(SelectSeq(O(r.s, Val(r)).slots.setData, LAMBDA e : e # Empty))]
\* The built-in methods that change the collection or array they're called on, as today's compiler
\* reads a step's changes: a step that calls one on what existed before it changes the state, as
\* one that writes does, even where the collection stays as it was.
Mutators ==
  {<<"Array", m>> : m \in {"copyWithin", "fill", "pop", "push", "reverse", "shift", "sort", "splice", "unshift"}}
  \cup {<<"Map", m>> : m \in {"clear", "delete", "set"}} \cup {<<"Set", m>> : m \in {"add", "clear", "delete"}}
  \cup {<<"WeakMap", m>> : m \in {"delete", "set"}} \cup {<<"WeakSet", m>> : m \in {"add", "delete"}}
\* The accessors of RegExp's legacy static properties, whose values a model's write count leaves
\* out, so a model stops where its code reads or sets one.
LegacyRegExpAccessors ==
  {<<"RegExp", m>> : m \in {"legacyInput", "legacySetInput", "legacyLastMatch", "legacyLastParen", "legacyLeftContext",
                            "legacyRightContext", "legacyParen1", "legacyParen2", "legacyParen3", "legacyParen4",
                            "legacyParen5", "legacyParen6", "legacyParen7", "legacyParen8", "legacyParen9"}}
ModelCallBuiltin(s, f, id, this, args, nt) ==
  IF id \in LegacyRegExpAccessors THEN Assert(FALSE, "tla-ts can't read or set a legacy static property of RegExp in a model, whose state leaves out what a match writes there") ELSE
  ProgramCallBuiltin(IF id \in Mutators /\ IsObject(this) /\ this.id <= s.writeMark.objects THEN [s EXCEPT !.written = TRUE] ELSE s,
                     f, id, this, args, nt)
RECURSIVE SetToSeq(_)
SetToSeq(set) == IF set = {} THEN <<>> ELSE LET x == CHOOSE x \in set : TRUE IN <<x>> \o SetToSeq(set \ {x})
NewArray(s, values) == LET a == CreateArrayFromList(s, values) IN [s |-> a.s, v |-> Val(a)]
NewRecord(s, pairs) ==
  LET o == OrdinaryObjectCreate(s, Intrinsic(s, "ObjectPrototype"))
      object == WithDataProps(O(o.s, Val(o)), pairs)
  IN [s |-> SetO(o.s, Val(o), object), v |-> Val(o)]
NewSet(s, values) ==
  LET o == OrdinaryCreateFromConstructor(s, Intrinsic(s, "Set"), "SetPrototype", "set", [setData |-> values])
  IN [s |-> o.s, v |-> Val(o)]
NewMap(s, entries) ==
  LET o == OrdinaryCreateFromConstructor(s, Intrinsic(s, "Map"), "MapPrototype", "map", [mapData |-> entries])
  IN [s |-> o.s, v |-> Val(o)]
\* A copy, in the state s, of the value v of the state from, which a check of a step reads as the
\* state before it: [s, v].
RECURSIVE CopyIn(_, _, _, _)
RECURSIVE CopyList(_, _, _, _)
CopyList(s, from, list, depth) ==
  IF list = <<>> THEN [s |-> s, args |-> <<>>]
  ELSE LET head == CopyIn(s, from, Head(list), depth)
           rest == CopyList(head.s, from, Tail(list), depth)
       IN [s |-> rest.s, args |-> <<head.v>> \o rest.args]
CopyIn(s, from, v, depth) ==
  IF depth > 64 THEN Assert(FALSE, "tla-ts can't copy an object that holds itself") ELSE
  IF ~IsObject(v) THEN [s |-> s, v |-> v] ELSE
  LET o == O(from, v)
      data(k) == o.props[PropBucket(k)][k].value
  IN CASE o.class = "array" ->
            LET length == NumToInt(data(Str(<<108, 101, 110, 103, 116, 104>>)).value)
                key(i) == Str(NumToString(NumFromInt(i - 1)))
                e == CopyList(s, from, [i \in 1..length |-> IF HasProp(o, key(i)) THEN data(key(i)) ELSE Undefined], depth + 1)
            IN NewArray(e.s, e.args)
       [] o.class = "set" ->
            LET e == CopyList(s, from, SelectSeq(o.slots.setData, LAMBDA x : x # Empty), depth + 1) IN NewSet(e.s, e.args)
       [] o.class = "map" ->
            LET entries == SelectSeq(o.slots.mapData, LAMBDA x : x # Empty)
                k == CopyList(s, from, [i \in DOMAIN entries |-> entries[i].key], depth + 1)
                e == CopyList(k.s, from, [i \in DOMAIN entries |-> entries[i].value], depth + 1)
            IN NewMap(e.s, [i \in DOMAIN entries |-> [key |-> k.args[i], value |-> e.args[i]]])
       [] o.class = "ordinary" ->
            LET keys == SelectSeq(OwnKeysOf(o), LAMBDA k : data(k) # Absent)
                e == CopyList(s, from, [i \in DOMAIN keys |-> data(keys[i])], depth + 1)
            IN NewRecord(e.s, [i \in DOMAIN keys |-> <<keys[i], e.args[i]>>])
       [] OTHER -> Assert(FALSE, "tla-ts can't copy this object of the state before a step yet")
\* The object of the state variables' values in from, the state before a step, made in s.
BeforeOf(s, from, names) ==
  LET values == CopyList(s, from, [i \in DOMAIN names |-> Val(BindingValue(from, names[i]))], 0)
  IN NewRecord(values.s, [i \in DOMAIN names |-> <<Str(names[i]), values.args[i]>>])`);

const printExpression = (expression: Expression) =>
  printDefinition({
    kind: "Operator",
    name: "X",
    params: [],
    body: expression,
    isLocal: false,
    isRecursive: false,
    location: expression.location,
  }).replace(/^X ==\s*/, "");

const getDocumentedErrors = (node: ts.Node) =>
  ts
    .getJSDocCommentsAndTags(node)
    .flatMap((doc) =>
      [
        ...doc
          .getText()
          .matchAll(
            /(?:@throws\s*\{?\s*|\bThrows\s+(?:an?\s+)?`?)([A-Z]\w*Error)\b|@throws\s*\{\s*(never)\s*\}/g,
          ),
      ].map((match) => match[1] ?? match[2]),
    );

const getSymmetricName = (set: number, index: number) => `TsSymmetric${set + 1}v${index + 1}`;

const getSymmetricDefinitions = (symmetric: string[][], includeViewSym = false) => {
  const entries = symmetric.flatMap((values, set) =>
    values.map((value, index) => ({
      name: getSymmetricName(set, index),
      units: getUnitsOf(value),
    })),
  );
  if (entries.length === 0) {
    return ["SymmetricOf(u) == Empty", "SymmetricUnits(m) == <<>>", "SymmetricOrder == <<>>"];
  }
  const permSets = symmetric.map(
    (values, set) =>
      `Permutations({${values.map((_value, index) => getSymmetricName(set, index)).join(", ")}})`,
  );
  const viewSym = !includeViewSym
    ? []
    : [
        `SymmetricSets == <<${symmetric
          .map(
            (values, set) =>
              `<<${values.map((_value, index) => getSymmetricName(set, index)).join(", ")}>>`,
          )
          .join(", ")}>>`,
        foldNames(String.raw`RECURSIVE ShownSym(_, _, _)
ShownSymKey(k) ==
  IF IsArrayIndex(k) THEN NumToInt(StrToNum(k.value))
  ELSE LET sym == SymmetricOf(k.value) IN IF sym # Empty THEN sym ELSE UnitsToString(k.value)
ShownSym(s, v, depth) ==
  IF depth > 64 THEN Assert(FALSE, "tla-ts can't show an object that holds itself") ELSE
  CASE IsRandomValue(v) ->
         Assert(FALSE, "tla-ts can't show a value made from Math.random, which the host picks at random")
    [] IsClock(v) -> ClockStop
    [] v.type = "undefined" -> TsUndefined
    [] v.type = "null" -> TsNull
    [] v.type = "boolean" -> v.value
    [] v.type = "number" ->
         IF NumIsIntegral(v.value) /\ NumFitsInt(v.value) THEN NumToInt(v.value) ELSE UnitsToString(NumToString(v.value))
    [] v.type = "string" ->
         LET sym == SymmetricOf(v.value) IN IF sym # Empty THEN sym ELSE UnitsToString(v.value)
    [] v.type = "object" ->
         LET o == O(s, v)
             data(k) == o.props[PropBucket(k)][k].value
             shown(k) == IF data(k) = Absent THEN Assert(FALSE, "tla-ts can't show an accessor") ELSE ShownSym(s, data(k), depth + 1)
         IN CASE o.class = "array" ->
                   LET length == NumToInt(data(SV("length")).value)
                       key(i) == Str(NumToString(NumFromInt(i - 1)))
                   IN [i \in 1..length |-> IF HasProp(o, key(i)) THEN shown(key(i)) ELSE TsUndefined]
              [] o.class = "set" -> {ShownSym(s, e, depth + 1) : e \in Range(SelectSeq(o.slots.setData, LAMBDA e : e # Empty))}
              [] o.class = "map" ->
                   LET entries == SelectSeq(o.slots.mapData, LAMBDA e : e # Empty)
                       keys == {ShownSym(s, entries[i].key, depth + 1) : i \in DOMAIN entries}
                   IN [k \in keys |-> ShownSym(s, entries[CHOOSE i \in DOMAIN entries : ShownSym(s, entries[i].key, depth + 1) = k].value, depth + 1)]
              [] o.class \in {"function", "builtin", "bound"} -> [function |-> UnitsToString(Val(ToStr(s, data(SV("name")))).value)]
              [] "randomKeys" \in DOMAIN o ->
                   Assert(FALSE, "tla-ts can't show an object with a key made from Math.random, which the host picks at random")
              [] OTHER ->
                   LET keys == SelectSeq(OwnKeysOf(o), LAMBDA k : IsString(k) /\ o.props[PropBucket(k)][k].enumerable = True)
                   IN [k \in {ShownSymKey(keys[i]) : i \in DOMAIN keys} |-> shown(keys[CHOOSE i \in DOMAIN keys : ShownSymKey(keys[i]) = k])]
    [] OTHER -> Assert(FALSE, "tla-ts can't show a symbol or a BigInt yet")`),
      ];
  return [
    `CONSTANTS ${entries.map((entry) => entry.name).join(", ")}`,
    `SymmetricOf(u) ==\n  CASE ${entries.map((entry) => `u = ${entry.units} -> ${entry.name}`).join("\n    [] ")}\n    [] OTHER -> Empty`,
    `SymmetricUnits(m) ==\n  CASE ${entries.map((entry) => `m = ${entry.name} -> ${entry.units}`).join("\n    [] ")}`,
    `SymmetricOrder == <<${entries.map((entry) => entry.name).join(", ")}>>`,
    `SymmetricPerms == ${permSets.join(" \\cup ")}`,
    ...viewSym,
  ];
};

const getHeapSymmetricDefinitions = (symmetric: string[][]) => [
  `SymmetricHeapSets == <<${symmetric
    .map((values) => `<<${values.map((value) => `Str(${getUnitsOf(value)})`).join(", ")}>>`)
    .join(", ")}>>`,
];

interface StaticBlock {
  name: string | undefined;
  lines: number;
  text: string;
  references: readonly string[];
}

const STATIC_RECURSIVE = /^RECURSIVE ([A-Z][A-Za-z0-9_]*)\(/;
const STATIC_DEFINITION = /^([A-Z][A-Za-z0-9_]*)(?:\([^)]*\))? ==/;
const STATIC_COMMENT = /^\s*\\\*/;
const CAPITALIZED_WORD = /\b[A-Z]\w*\b/g;

const parseStaticBlocks = (source: string): readonly StaticBlock[] => {
  const rawLines = source.split("\n");
  const blocks: StaticBlock[] = [];
  let activeName: string | undefined;
  let activeLines: string[] = [];
  const flush = () => {
    if (activeLines.length === 0) return;
    const text = activeLines.join("\n");
    const references =
      activeName === undefined ? [] : [...new Set(text.match(CAPITALIZED_WORD) ?? [])];
    blocks.push({ name: activeName, lines: activeLines.length, text, references });
    activeName = undefined;
    activeLines = [];
  };
  for (let index = 0; index < rawLines.length; index++) {
    const line = rawLines[index];
    if (STATIC_COMMENT.test(line)) {
      flush();
      blocks.push({ name: undefined, lines: 1, text: "", references: [] });
      continue;
    }
    const recursive = STATIC_RECURSIVE.exec(line);
    if (recursive !== null) {
      flush();
      blocks.push({ name: recursive[1], lines: 1, text: line, references: [] });
      continue;
    }
    const defined = STATIC_DEFINITION.exec(line);
    if (defined !== null) {
      flush();
      activeName = defined[1];
      activeLines = [line];
      continue;
    }
    if (activeName !== undefined) {
      activeLines.push(line);
    } else {
      blocks.push({ name: undefined, lines: 1, text: line, references: [] });
    }
  }
  flush();
  return blocks;
};

const MODEL_BLOCKS = parseStaticBlocks(MODEL_DEFINITIONS);
const LOWERED_BLOCKS = parseStaticBlocks(LOWERED_DEFINITIONS);

const filterStaticBlocks = (
  sections: readonly (readonly StaticBlock[])[],
  roots: readonly string[],
) => {
  const byName = new Map<string, StaticBlock[]>();
  for (const section of sections) {
    for (const block of section) {
      if (block.name === undefined) continue;
      const existing = byName.get(block.name);
      if (existing === undefined) byName.set(block.name, [block]);
      else existing.push(block);
    }
  }
  const kept = new Set<string>();
  const queue: string[] = [];
  const mark = (name: string) => {
    if (kept.has(name) || !byName.has(name)) return;
    kept.add(name);
    queue.push(name);
  };
  for (const text of roots) {
    for (const match of text.matchAll(CAPITALIZED_WORD)) mark(match[0]);
  }
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const blocks = byName.get(queue[cursor]);
    if (blocks === undefined) continue;
    for (const block of blocks) {
      for (const reference of block.references) mark(reference);
    }
  }
  return sections.map((section) =>
    section
      .map((block) =>
        block.name === undefined || kept.has(block.name)
          ? block.text
          : "\n".repeat(block.lines - 1),
      )
      .join("\n"),
  );
};

const getLoweredSteps = (names: string[], loweredText = LOWERED_DEFINITIONS) => {
  const reset = (environment: string) =>
    `[${environment} EXCEPT ${names.map((name) => `!.b[${getUnitsOf(name)}].value = Undefined`).join(", ")}]`;
  return [
    loweredText,
    "ModelRun == ApplyTo(ModelStart, InitialState)",
    "ModelEnv == E(ModelRun, ModelRun.globalEnv).declRec",
    `ModelBase == CanonicalState([ModelRun EXCEPT !.envs = HeapSet(@, ModelEnv, ${reset("E(ModelRun, ModelEnv)")}), !.written = FALSE, !.writeMark = [objects |-> 0, environments |-> 0]])`,
    `ModelInitial == LET ${names.map((name, index) => `l${index + 1} == LowerValue(ModelRun, E(ModelRun, ModelEnv).b[${getUnitsOf(name)}].value, 0)`).join(" ")} ids == ${names.map((_value, index) => `l${index + 1}.ids`).join(" \\o ")} IN IF Cardinality(Range(ids)) # Len(ids) THEN LowerStop("an object that two places hold") ELSE [${names.map((name, index) => `${name} |-> l${index + 1}.v`).join(", ")}]`,
    `ModelState(m) ==\n  LET ${names.map((name, index) => `v${index + 1} == MaterializeValue(${index === 0 ? "ModelBase" : `v${index}.s`}, m.${name})`).join("\n      ")}\n  IN [v${names.length}.s EXCEPT !.envs = HeapSet(@, ModelEnv, [E(v${names.length}.s, ModelEnv) EXCEPT ${names.map((name, index) => `!.b[${getUnitsOf(name)}].value = v${index + 1}.v`).join(", ")}])]`,
    `LowerModel(s) ==\n  LET env == E(s, ModelEnv)\n      ${names.map((name, index) => `l${index + 1} == LowerValue(s, env.b[${getUnitsOf(name)}].value, 0)`).join("\n      ")}\n      ids == ${names.map((_value, index) => `l${index + 1}.ids`).join(" \\o ")}\n  IN IF s.time.nodes # ModelBase.time.nodes THEN LowerStop("a time the host's clock gives")\n     ELSE IF Cardinality(Range(ids)) # Len(ids) THEN LowerStop("an object that two places hold")\n     ELSE IF ~BaseKept(ModelBase, ModelEnv, s, ${reset("env")}) THEN LowerStop("a change outside the module's bindings")\n     ELSE [${names.map((name, index) => `${name} |-> l${index + 1}.v`).join(", ")}]`,
    "StepEnd(s) == LowerModel(s)",
    "StartState(s) == ModelStart(s)",
  ];
};

const STEP_OF = String.raw`ModelRuns(s, name, args) == ClockRuns([name |-> name, args |-> args], s)
\* The step of an action whose call from s exits the process in state e: s again, where the program
\* ends.
ExitStep(s, e) ==
  IF e.exitCode # 0 THEN ExitCodeStop(e)
  ELSE IF e.written THEN Assert(FALSE, "tla-ts can't model an action that changes the state and then calls process.exit")
  ELSE {StepEnd(s)}
StepOf(s, name, converted) ==
  UNION {IF IsExiting(r.s) THEN ExitStep(converted.s, r.s)
         ELSE IF Completed(r).s.written THEN {StepEnd(r.s)} ELSE {} : r \in ModelRuns(converted.s, name, converted.args)}
\* A step that stops where it throws a fault, and leaves no state where it throws another error, as
\* a check's call counts it as no violation.
FaultActionOf(s, name, converted, documented) ==
  UNION {IF IsExiting(r.s) THEN ExitStep(converted.s, r.s)
         ELSE IF r.c.type = "throw" THEN IF IsFault(r, documented) THEN Assert(FALSE, OutcomeText(r)) ELSE {}
         ELSE IF r.s.written THEN {StepEnd(r.s)} ELSE {} : r \in ModelRuns(converted.s, name, converted.args)}
\* The state that a check's call r, from s, leaves as a step, which a driver that calls the check
\* reaches whatever it returns: none where the call changes nothing that a later call may read.
ChangedOf(s, r) == IF IsChanged(s, r) THEN {StepEnd(r.s)} ELSE {}
\* A call of name that a check makes as a step, which stops where it throws, as the check does.
CheckStepOf(s, name, args) == UNION {ChangedOf(s, Completed(NotExited(r))) : r \in ModelRuns(s, name, args)}
\* A call of name that a check makes as a step, which stops where it throws a fault, as the check
\* does, and leaves no state where it throws another error, which the check notes.
FaultStepOf(s, name, args, documented) ==
  UNION {LET r == NotExited(x) IN
         IF r.c.type # "throw" THEN ChangedOf(s, r)
         ELSE IF IsFault(r, documented) THEN Assert(FALSE, OutcomeText(r)) ELSE {} : x \in ModelRuns(s, name, args)}
\* A call as a step of a check whose return type may be a boolean, which stops where it returns
\* false, as SettledOf does.
SettledStepOf(s, name, args) ==
  UNION {LET r == Completed(NotExited(x)) IN IF Val(r) = False THEN Assert(FALSE, UnsettledText(name)) ELSE ChangedOf(s, r) : x \in ModelRuns(s, name, args)}`;

const STEP_OF_BLOCKS = parseStaticBlocks(STEP_OF);

type CheckKind =
  | "FaultReturnsOf"
  | "FaultStepOf"
  | "HoldsOf"
  | "ReturnsOf"
  | "SettledOf"
  | "CheckStepOf"
  | "SettledStepOf"
  | "AssumedOf";

const getNativeOutcome = (kind: CheckKind, name: string) => {
  const changed = String.raw`IF n.w /\ n.m # a[1] THEN {n.m} ELSE {}`;
  const settled = (rest: string) =>
    `IF n.v = False THEN Assert(FALSE, UnsettledText(${name})) ELSE ${rest}`;
  const outcomes: Record<CheckKind, string> = {
    HoldsOf: "n.v = True",
    ReturnsOf: "TRUE",
    SettledOf: settled("TRUE"),
    CheckStepOf: changed,
    FaultReturnsOf: "TRUE",
    FaultStepOf: changed,
    SettledStepOf: settled(changed),
    AssumedOf: String.raw`[thrown |-> <<>>, changed |-> n.w /\ n.m # a[1], returned |-> ""]`,
  };
  return outcomes[kind];
};

const LOCAL_NAMES = new Set(
  (
    "listHead listRest listValues keyOrder choiceList converted constructed before s0 ka va ts " +
    "a c e f g i j k m n r s t v x"
  ).split(" "),
);

const TABLE = "$tlaTsTable";

const CONSTANT = "$tlaTsConstant";

const PROMISED = "$tlaTsPromised";

const isExpression = (node: object): node is Expression =>
  "kind" in node && typeof node.kind === "string";

const isTagged = (domain: Expression, field: string) =>
  domain.kind === "SetMap" &&
  domain.expression.kind === "Record" &&
  domain.expression.fields.length === 1 &&
  domain.expression.fields[0].name === field;

const getConstructed = (domain: Expression) => {
  const record =
    domain.kind === "SetMap"
      ? domain.expression
      : domain.kind === "SetEnumeration" && domain.elements.length === 1
        ? domain.elements[0]
        : undefined;
  const inner =
    record?.kind === "Record" &&
    record.fields.length === 1 &&
    record.fields[0].name === "constructed"
      ? record.fields[0].value
      : undefined;
  return inner?.kind === "Record" && inner.fields.length === 1
    ? { name: inner.fields[0].name, bounds: domain.kind === "SetMap" ? domain.bounds : [] }
    : undefined;
};

const holdsFunction = (node: unknown): boolean =>
  typeof node === "object" &&
  node !== null &&
  ((isExpression(node) &&
    (isTagged(node, "callback") ||
      isTagged(node, "guard") ||
      isTagged(node, "constant") ||
      isTagged(node, "promised") ||
      getConstructed(node) !== undefined)) ||
    Object.values(node).some(holdsFunction));

const INITIAL = "$tlaTsInitial";

const MODEL_VALUES = new Map([
  ["Null", "TsNull"],
  ["Undefined", "TsUndefined"],
]);

const FRAME_VALUES = new Map([...MODEL_VALUES].map((entry) => [entry[1], entry[0]]));

const renameModelValues = (expression: Expression, names = MODEL_VALUES): Expression =>
  JSON.parse(JSON.stringify(expression), (key, value: unknown) =>
    key === "name" && typeof value === "string" && names.has(value) ? names.get(value) : value,
  );

const getNames = (node: unknown, names = new Set<string>()): Set<string> => {
  if (Array.isArray(node)) for (const inner of node) getNames(inner, names);
  else if (typeof node === "object" && node !== null) {
    const kind: unknown = Reflect.get(node, "kind");
    const name: unknown = Reflect.get(node, "name");
    const operator: unknown = Reflect.get(node, "operator");
    if (kind === "Identifier" && typeof name === "string") names.add(name);
    if (kind === "Apply" && typeof operator === "string") names.add(operator);
    for (const inner of Object.values(node)) getNames(inner, names);
  }
  return names;
};

interface Application {
  name: string;
  args: string[];
}

interface Guard {
  name: string;
  parameters: string[];
  native: string | undefined;
}

interface Converter {
  name: string;
  lowered: string | undefined;
}

interface ConstructedTable {
  construct: string;
  built: string;
  call: string;
}

interface UnbuiltGroup {
  isAnyBuilt: string;
  thrown: string;
}

interface ModelPlan {
  isScript: false;
  code: string;
  isModule: boolean;
  isStrict: boolean;
  entries: ReadonlySet<string>;
  reads: string;
  domTables: DomTables | undefined;
  refinementKey: string | undefined;
  getSteps: () => string;
  extensions: readonly string[];
  assumptions: readonly string[];
  finish: (compiled: JsTlaSpec) => JsTlaModel;
}

const isReadingImportMeta = (node: ts.Node): boolean =>
  (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) ||
  (ts.forEachChild(node, isReadingImportMeta) ?? false);

interface ModelOptions {
  library?: Library;
  isLowerable?: boolean;
  // The most values that TLC puts in a set, as its -maxSetSize sets it.
  setBound?: number;
  system?: ProgramSystem;
  /** Only an entry that owns the TypeScript project can release it. */
  releaseParsedFiles?: () => void;
  isStrict?: boolean;
  heldExports?: ReadonlyMap<number, string>;
  /** Calls each exported async function as an action that starts a call, and completes tla-ts:io's requests. */
  isService?: boolean;
  /** The most calls of each exported async function that run at once in a service. */
  calls?: number;
  compiledText?: string;
  /** Disable symmetry reduction (used internally when exploring abstract specs for @refines). */
  isSymmetric?: boolean;
  /** Active @refines resolution stack to prevent cycles. */
  refiningStack?: ReadonlySet<string>;
}

const planModel = (
  source: string,
  fileName: string,
  runtime: JsTlaRuntime,
  options: ModelOptions = {},
): ModelPlan | JsTlaScript => {
  const system = options.system ?? getHostSystem();
  const isStrict = options.isStrict ?? false;
  const text = options.compiledText ?? getCompiledText(fileName, source, system);
  const file = parseFile(fileName, text);
  const identifiers = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) identifiers.add(node.text);
    ts.forEachChild(node, collect);
  };
  collect(file);
  const hostGlobals = [
    ...runtime.realm.scriptGlobals.map((global) => global.name),
    ...runtime.realm.moduleGlobals.map((global) => global.name),
  ];
  const commonJs = getCommonJsExports(file);
  const isCommonJs =
    (commonJs.locals.size > 0 || commonJs.functions.size > 0) &&
    getModuleFormat(fileName, text, system) === "commonjs";
  const unnamed =
    getModuleFormat(fileName, text, system) === "commonjs" ? commonJs.unnamed : undefined;
  if (unnamed !== undefined) {
    throw new TlaTypeScriptError(
      `tla-ts can't check a function that ${unnamed.getText()} sets without a binding that names it, as exports.name = name names one`,
      unnamed,
    );
  }
  const today = frameModel(
    source,
    fileName,
    options.library,
    runtime.names,
    options.setBound,
    LOCAL_NAMES,
    system,
    getReactProject(file, fileName, isCommonJs, system),
    options.heldExports ?? new Map(),
    file,
    options.isService,
  );
  if (today.isScript) {
    return {
      isScript: true,
      notes: today.notes,
      exportCounts: today.exportCounts,
    };
  }
  const stripped = /\.[cm]?ts$/.test(fileName) ? stripTypes(file) : text;
  const getStrippedText = (node: ts.Node) => stripped.slice(node.getStart(), node.end);
  const isModule =
    file.statements.some(
      (statement) =>
        (ts.isExportAssignment(statement) && statement.isExportEquals !== true) ||
        hasModifier(statement, ts.SyntaxKind.DefaultKeyword) ||
        (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly !== true) ||
        (ts.isExportDeclaration(statement) &&
          statement.moduleSpecifier !== undefined &&
          !statement.isTypeOnly),
    ) ||
    (getModuleFormat(fileName, text, system) === "module" &&
      (hostGlobals.some((name) => name !== "process" && identifiers.has(name)) ||
        isReadingImportMeta(file) ||
        [...today.constructors.values()].some((constructor) => constructor.module !== undefined)));
  const module = today.source;
  const config = parseConfig(today.config);
  const bindings = today.bindings;
  const getBinding = (name: string) =>
    getUnitsOf(
      `${today.properties.has(name) ? "module.exports." : ""}${bindings.get(name) ?? name}`,
    );
  const definitions = new Map<string, Definition>(
    module.definitions.map((definition) => [definition.name, definition]),
  );
  const variables = new Set(module.variables.map((variable) => variable.name));
  const exported = new Map<
    string,
    {
      parameters: string[];
      types: (ts.TypeNode | undefined)[];
      tags: Map<string, string>;
      node: ts.FunctionLikeDeclaration | ts.SignatureDeclaration;
      documented: string[];
    }
  >();
  const getFunction = (node: ts.Node | undefined): ts.FunctionLikeDeclaration | undefined =>
    node === undefined
      ? undefined
      : ts.isArrowFunction(node) || ts.isFunctionExpression(node)
        ? node
        : ts.isParenthesizedExpression(node) ||
            ts.isAsExpression(node) ||
            ts.isSatisfiesExpression(node) ||
            ts.isNonNullExpression(node)
          ? getFunction(node.expression)
          : undefined;
  const listed = new Set([
    ...commonJs.locals.values(),
    ...file.statements.flatMap((statement) =>
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier === undefined &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
        ? statement.exportClause.elements.map(
            (element) => element.propertyName?.getText() ?? element.name.text,
          )
        : [],
    ),
  ]);
  const getTags = (node: ts.Node) =>
    new Map(
      ts
        .getJSDocTags(node)
        .map((tag) => [
          tag.tagName.text,
          typeof tag.comment === "string" ? tag.comment.trim() : "",
        ]),
    );
  for (const statement of file.statements) {
    const isExported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
    if (
      ts.isFunctionDeclaration(statement) &&
      (isExported || (statement.name !== undefined && listed.has(statement.name.text)))
    ) {
      const name = statement.name?.text ?? "*default*";
      const called = today.signatures.get(name) ?? statement;
      exported.set(name, {
        parameters: called.parameters.map((parameter) => parameter.name.getText()),
        types: called.parameters.map((parameter) => parameter.type),
        tags: getTags(statement),
        documented: getDocumentedErrors(statement),
        node: called,
      });
    }
    if (ts.isExportAssignment(statement) && statement.isExportEquals !== true) {
      const node = getFunction(statement.expression);
      if (node !== undefined) {
        exported.set("*default*", {
          parameters: node.parameters.map((parameter) => parameter.name.getText()),
          types: node.parameters.map((parameter) => parameter.type),
          tags: getTags(statement),
          documented: getDocumentedErrors(statement),
          node,
        });
      }
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const isHidden =
          declaration.initializer !== undefined &&
          declaration.type !== undefined &&
          isCast(declaration.initializer);
        const functionNode =
          (isHidden ? undefined : getFunction(declaration.initializer)) ??
          (declaration.initializer !== undefined &&
          declaration.type !== undefined &&
          ts.isFunctionTypeNode(declaration.type)
            ? declaration.type
            : ts.isIdentifier(declaration.name)
              ? today.signatures.get(declaration.name.text)
              : undefined);
        if (
          functionNode !== undefined &&
          ts.isIdentifier(declaration.name) &&
          (isExported || listed.has(declaration.name.text))
        ) {
          exported.set(declaration.name.text, {
            parameters: functionNode.parameters.map((parameter) => parameter.name.getText()),
            types: functionNode.parameters.map((parameter) => parameter.type),
            tags: getTags(statement),
            documented: getDocumentedErrors(statement),
            node: functionNode,
          });
        }
      }
    }
  }
  const commonJsExported =
    [...commonJs.locals].find((entry) => exported.has(entry[1]))?.[0] ??
    [...commonJs.functions.values()].find(
      (commonJsFunction) =>
        !ts.isFunctionExpression(commonJsFunction.node) || commonJsFunction.node.name === undefined,
    )?.identifier.text ??
    "";
  for (const name of today.properties) {
    const found = commonJs.functions.get(bindings.get(name) ?? name);
    if (found === undefined) {
      throw new TlaTypeScriptError(`tla-ts can't find the exported function ${name}`);
    }
    exported.set(name, {
      parameters: found.node.parameters.map((parameter) => parameter.name.getText()),
      types: found.node.parameters.map((parameter) => parameter.type),
      tags: getTags(found.tagged),
      documented: getDocumentedErrors(found.tagged),
      node: found.node,
    });
  }
  for (const [binding, imported] of today.imported) {
    exported.set(binding, {
      parameters: imported.node.parameters.map((parameter) => parameter.name.getText()),
      types: imported.node.parameters.map((parameter) => parameter.type),
      tags: getTags(imported.statement),
      documented: getDocumentedErrors(imported.statement),
      node: imported.node,
    });
  }
  for (const [name, binding] of bindings) {
    if (today.variables.some((stateVariable) => stateVariable.name === name)) continue;
    if (today.properties.has(name)) continue;
    const found = exported.get(binding);
    if (found === undefined) {
      throw new TlaTypeScriptError(`tla-ts can't find the exported function ${binding}`);
    }
    exported.set(name, found);
  }
  for (const [name, count] of today.keptCounts) {
    const found = exported.get(name);
    if (found === undefined) {
      throw new TlaTypeScriptError(`tla-ts can't find the exported function ${name}`);
    }
    exported.set(name, {
      ...found,
      parameters: found.parameters.slice(0, count),
      types: found.types.slice(0, count),
    });
  }
  const steps: string[] = [];
  const isMounting = today.components.size > 0;
  const isDriven = isMounting || today.hooks.size > 0;
  const startIndexes = new Map(today.started.map((name, index) => [name, index]));
  const appended = [
    ...(isDriven ? [DRIVER_CODE] : []),
    ...(options.isService === true
      ? [getIoDriverCode(startIndexes.size, options.calls ?? DEFAULT_CALLS)]
      : []),
    ...[...today.imported].map(
      (entry) =>
        `import { ${/^[A-Za-z_$][\w$]*$/.test(entry[1].name) ? entry[1].name : JSON.stringify(entry[1].name)} as ${entry[0]} } from ${JSON.stringify(entry[1].specifier)};`,
    ),
  ];
  const entries = new Set([
    ...(isDriven ? Object.values(DRIVER) : []),
    ...(options.isService === true ? Object.values(IO_DRIVER) : []),
  ]);
  let count = 0;
  const define = (prefix: string, innerText: (name: string) => string) => {
    count += 1;
    const name = `${prefix}${count}`;
    steps.push(innerText(name));
    return name;
  };
  const copied = new Map<string, string>();
  const copyDefinitions = (expression: Expression): Expression => {
    for (const name of getNames(expression)) {
      const definition = definitions.get(name);
      if (definition === undefined || copied.has(name) || definition.kind !== "Operator") continue;
      copied.set(name, `Today${name}`);
      const body = copyDefinitions(definition.body);
      steps.push(
        printDefinition({ ...definition, name: `Today${name}`, body: renameModelValues(body) }),
      );
    }
    return JSON.parse(JSON.stringify(expression), (key, value: unknown) =>
      (key === "name" || key === "operator") && typeof value === "string" && copied.has(value)
        ? copied.get(value)
        : value,
    );
  };
  const isStateful = (expression: Expression, seen = new Set<string>()): boolean =>
    [...getNames(expression)].some((name) => {
      if (variables.has(name)) return true;
      const definition = definitions.get(name);
      if (definition === undefined || seen.has(name)) return false;
      seen.add(name);
      return isStateful(definition.body, seen);
    });
  const isComputed = (expression: Expression, seen = new Set<string>()): boolean =>
    [...getNames(expression)].some((name) => {
      const definition = definitions.get(name);
      if (definition?.kind !== "Operator" || seen.has(name)) return false;
      seen.add(name);
      return definition.params.length > 0 || isComputed(definition.body, seen);
    });
  const converters = new Map<string, Converter>();
  const PRIMITIVE_TYPES = new Map([
    [ts.SyntaxKind.NumberKeyword, "IntV(x)"],
    [ts.SyntaxKind.StringKeyword, "Str(StringUnits(x))"],
    [ts.SyntaxKind.BooleanKeyword, "Bool(x)"],
  ]);
  const getConverter = (domain: Expression, type?: ts.TypeNode): Converter => {
    const key = JSON.stringify(domain, (field, value: unknown) =>
      field === "location" ? undefined : value,
    );
    const known = converters.get(key);
    if (known !== undefined) return known;
    const name = createConverter(domain, type);
    const converter = { name, lowered: lowerings.get(name) };
    converters.set(key, converter);
    if (holdsFunction(domain)) opaque.add(name);
    return converter;
  };
  const getConstructedCall = (domain: Expression, state: string) => {
    const constructed = getConstructed(domain);
    const parts = (constructed?.bounds ?? []).map(
      (bound) => getConverter(renameModelValues(bound.set, FRAME_VALUES)).name,
    );
    const constructor = today.constructors.get(constructed?.name ?? "");
    const reached = constructor?.module;
    if (reached !== undefined && !entries.has(reached.binding)) {
      if (!isModule) {
        throw new TlaTypeScriptError(
          `tla-ts can't call ${constructor?.path.join(".")} of ${reached.specifier} from a file that Node runs as no ES module`,
        );
      }
      appended.push(`import * as ${reached.binding} from ${JSON.stringify(reached.specifier)};`);
    }
    const path = [
      ...(reached === undefined ? [] : [reached.binding]),
      ...(constructor?.path ?? [constructed?.name ?? ""]),
    ];
    for (const part of path) entries.add(part);
    const called = parts.length === 0 ? state : `e${parts.length}.s`;
    const args = `<<${parts.map((_value, index) => `e${index + 1}.v`).join(", ")}>>`;
    const runner = constructor?.runner;
    for (const part of runner ?? []) entries.add(part);
    const call =
      path.length === 1 && constructor?.isNew !== true
        ? `ModelCall(${called}, ${getUnitsOf(path[0])}, ${args})`
        : `PathCall(${called}, <<${path.map(getUnitsOf).join(", ")}>>, ${constructor?.isNew === true ? "TRUE" : "FALSE"}, ${args})`;
    return `${parts.map((part, index) => `e${index + 1} == ${part}(${index === 0 ? state : `e${index}.s`}, x.constructed.${constructed?.name}[${index + 1}])\n      `).join("")}${
      runner === undefined
        ? `r == ${call}`
        : `c == ${call}\n      r == IF IsAbrupt(c) THEN c ELSE PathCall(c.s, <<${runner.map(getUnitsOf).join(", ")}>>, FALSE, <<Val(c)>>)`
    }`;
  };
  const getStepStart = () => {
    const definition = `ModelStepStart == StepStart(${lowered === undefined ? "ModelStartState" : "ModelState(ModelInitial)"})`;
    if (!steps.includes(definition)) steps.push(definition);
    return "ModelStepStart";
  };
  const constructedTables = new Map<string, ConstructedTable>();
  const getConstructedTable = (domain: Expression) => {
    const key = getDomainKey(domain);
    const known = constructedTables.get(key);
    if (known !== undefined) return known;
    const construct = define(
      "Construct",
      (name) => `${name}(s, x) ==\n  LET ${getConstructedCall(domain, "s")}\n  IN r`,
    );
    const stepStart = getStepStart();
    const built = define(
      "Built",
      (name) =>
        `${name} == TLCEval([x \\in ${printExpression(domain)} |-> ${construct}(${stepStart}, x)])`,
    );
    const constructor = today.constructors.get(getConstructed(domain)?.name ?? "");
    const call = `${constructor?.isNew === true ? "new " : ""}${constructor?.module === undefined ? "" : `import(${JSON.stringify(constructor.module.specifier)}).`}${constructor?.path.join(".")}`;
    const table = {
      construct,
      built,
      call: constructor?.runner === undefined ? call : `${constructor.runner.join(".")}(${call})`,
    };
    constructedTables.set(key, table);
    return table;
  };
  const isConstructsFilter = (
    expression: Expression,
  ): expression is Extract<Expression, { kind: "SetFilter" }> =>
    expression.kind === "SetFilter" &&
    expression.predicate.kind === "Apply" &&
    /^Constructs\d*$/.test(expression.predicate.operator);
  const getConstructsFilters = (
    expression: Expression,
  ): Extract<Expression, { kind: "SetFilter" }>[] | undefined => {
    if (isConstructsFilter(expression)) return [expression];
    if (expression.kind !== "Apply" || expression.operator !== "\\cup") return undefined;
    const filters = expression.args.map(getConstructsFilters);
    return filters.every((found) => found !== undefined) ? filters.flat() : undefined;
  };
  const groupFilters = new Map<string, string[]>();
  const unbuiltGroups = new Map<string, UnbuiltGroup>();
  const getGroupFilters = (tables: ConstructedTable[], isStopping: boolean) => {
    const key = `${isStopping} ${tables.map((table) => table.built).join(" ")}`;
    const known = groupFilters.get(key);
    if (known !== undefined) return known;
    const isAnyBuilt = isStopping
      ? define(
          "IsAnyBuilt",
          (name) =>
            `${name} == ${tables.map((table) => `(\\E x \\in DOMAIN ${table.built} : ${table.built}[x].c.type # "throw")`).join(" \\/ ")}`,
        )
      : undefined;
    const operators = tables.map((table) =>
      define(
        "Constructs",
        (name) =>
          `${name}(x) == ${table.built}[x].c.type # "throw"${isAnyBuilt === undefined ? "" : ` \\/ (~${isAnyBuilt} /\\ Assert(FALSE, ${JSON.stringify(`tla-ts can't build a value with ${table.call}, as every call of it throws: `)} \\o CheckText(${table.built}[x])))`}`,
      ),
    );
    if (isAnyBuilt !== undefined) {
      const thrown = `(CASE ${tables.map((table) => `DOMAIN ${table.built} # {} -> ${JSON.stringify(`every call of ${table.call} throws: `)} \\o CheckText(${table.built}[CHOOSE x \\in DOMAIN ${table.built} : TRUE])`).join(" [] ")} [] OTHER -> "its constructor has no arguments to call it with")`;
      for (const operator of operators) unbuiltGroups.set(operator, { isAnyBuilt, thrown });
    }
    groupFilters.set(key, operators);
    return operators;
  };
  const setGroupFilters = (
    filters: Extract<Expression, { kind: "SetFilter" }>[],
    isStopping: boolean,
  ) => {
    const operators = getGroupFilters(
      filters.map((filter) => getConstructedTable(filter.bound.set)),
      isStopping,
    );
    for (const [index, filter] of filters.entries()) {
      const location = filter.location;
      filter.predicate = {
        kind: "Apply",
        operator: operators[index],
        args: [{ kind: "Identifier", name: "constructed", location }],
        location,
      };
    }
  };
  const stopUnlessAnyBuilt = (node: unknown) => {
    if (typeof node !== "object" || node === null) return;
    const expression = !Array.isArray(node) && isExpression(node) ? node : undefined;
    const filters = expression === undefined ? undefined : getConstructsFilters(expression);
    if (filters !== undefined) {
      setGroupFilters(filters, true);
      return;
    }
    const arms = expression === undefined ? [] : getUnion(expression);
    const built = arms.filter(isConstructsFilter);
    if (built.length > 0) {
      setGroupFilters(built, false);
      for (const arm of arms) if (!isConstructsFilter(arm)) stopUnlessAnyBuilt(arm);
      return;
    }
    for (const value of Object.values(node)) stopUnlessAnyBuilt(value);
  };
  const filterConstructed = (expression: Expression): Expression =>
    JSON.parse(JSON.stringify(expression), (_value, value: unknown) => {
      if (typeof value !== "object" || value === null || !isExpression(value)) return value;
      if (isConstructsFilter(value) && isConstructsFilter(value.bound.set)) return value.bound.set;
      if (getConstructed(value) === undefined) return value;
      stopUnlessAnyBuilt(value);
      getConstructedTable(value);
      const location = value.location;
      return {
        kind: "SetFilter",
        bound: { pattern: { kind: "Name", name: "constructed" }, set: value },
        predicate: {
          kind: "Apply",
          operator: "Constructs",
          args: [{ kind: "Identifier", name: "constructed", location }],
          location,
        },
        location,
      };
    });
  const filterBuilt = (expression: Expression) => {
    const filtered = filterConstructed(expression);
    stopUnlessAnyBuilt(filtered);
    return filtered;
  };
  const opaque = new Set<string>();
  const lowerings = new Map<string, string | undefined>();
  const lowerAs = (name: string, innerText: string | undefined) => {
    lowerings.set(name, innerText === undefined ? undefined : `Lower${name}`);
    if (innerText !== undefined) steps.push(`Lower${name}(x) == ${innerText}`);
    return name;
  };
  const unsupported = (domain: Expression, type?: ts.TypeNode): string => {
    const primitive = type === undefined ? undefined : PRIMITIVE_TYPES.get(type.kind);
    if (primitive === undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't pass a value of ${printExpression(domain)} to a JS.tla model yet`,
      );
    }
    return lowerAs(
      define("Convert", (name) => `${name}(s, x) == [s |-> s, v |-> ${primitive}]`),
      primitive,
    );
  };
  const getUnion = (expression: Expression): Expression[] =>
    expression.kind === "Apply" && expression.operator === "\\cup"
      ? expression.args.flatMap(getUnion)
      : [expression];
  const getTupleFactors = (set: Expression): Expression[] | undefined =>
    set.kind === "SetEnumeration" &&
    set.elements.length === 1 &&
    set.elements[0].kind === "Tuple" &&
    set.elements[0].elements.length === 0
      ? []
      : set.kind === "SetMap" &&
          set.expression.kind === "Tuple" &&
          set.expression.elements.length === 1 &&
          set.bounds.length === 1
        ? [set.bounds[0].set]
        : set.kind === "Product"
          ? set.factors
          : undefined;
  const getTupleElements = (set: Expression): string | undefined => {
    const factors = getTupleFactors(set);
    if (factors === undefined) return undefined;
    if (factors.length === 0) return "";
    const first = printExpression(factors[0]);
    return factors.every((factor) => printExpression(factor) === first) ? first : undefined;
  };
  const getPrimitive = (element: Expression): string | undefined =>
    element.kind === "Number" ||
    (element.kind === "Apply" && element.operator === "-." && element.args[0].kind === "Number")
      ? "IntV(x)"
      : element.kind === "String"
        ? "Str(StringUnits(x))"
        : element.kind === "Identifier" && (element.name === "TRUE" || element.name === "FALSE")
          ? "Bool(x)"
          : undefined;
  const defineList = (element: string) =>
    define(
      "ConvertList",
      (name) =>
        `RECURSIVE ${name}(_, _)\n${name}(s, listValues) ==\n  IF listValues = <<>> THEN [s |-> s, args |-> <<>>]\n  ELSE LET listHead == ${element}(s, Head(listValues))\n           listRest == ${name}(listHead.s, Tail(listValues))\n       IN [s |-> listRest.s, args |-> <<listHead.v>> \\o listRest.args]`,
    );
  const createConverter = (domain: Expression, type?: ts.TypeNode): string => {
    const plain = (body: string) =>
      lowerAs(
        define("Convert", (name) => `${name}(s, x) == [s |-> s, v |-> ${body}]`),
        body,
      );
    const lowered = (parts: Converter[], innerText: (names: string[]) => string) =>
      parts.every((part) => part.lowered !== undefined)
        ? innerText(parts.map((part) => part.lowered ?? ""))
        : undefined;
    if (domain.kind === "Identifier" && domain.name === "BOOLEAN") return plain("Bool(x)");
    if (domain.kind === "Apply" && domain.operator === "..") return plain("IntV(x)");
    if (isTagged(domain, "bigint")) return plain("BigInt(BigIntFromInt(x.bigint))");
    const kind = ["number", "string"].find((candidate) => isTagged(domain, candidate));
    if (kind !== undefined && domain.kind === "SetMap") {
      const inner = getConverter(domain.bounds[0].set);
      return lowerAs(
        define("Convert", (name) => `${name}(s, x) == ${inner.name}(s, x.${kind})`),
        inner.lowered === undefined ? undefined : `${inner.lowered}(x.${kind})`,
      );
    }
    if (isTagged(domain, "unknown")) {
      const getCases = (values: string[]) =>
        `CASE ${values.map((value, index) => `x.unknown = ${index + 1} -> ${value}`).join("\n    [] ")}`;
      return lowerAs(
        define(
          "Convert",
          (name) => `${name}(s, x) ==\n  ${getCases(UNKNOWN_VALUES.map((value) => value.value))}`,
        ),
        getCases(UNKNOWN_VALUES.map((value) => value.lowered)),
      );
    }
    if (domain.kind === "SetFilter") return createConverter(domain.bound.set);
    if (getConstructed(domain) !== undefined) {
      const renamed = copyDefinitions(renameModelValues(domain));
      const table = getConstructedTable(
        renamed.kind === "SetMap"
          ? {
              ...renamed,
              bounds: renamed.bounds.map((bound) => ({
                ...bound,
                set: filterBuilt(bound.set),
              })),
            }
          : renamed,
      );
      return lowerAs(
        define(
          "Convert",
          (name) =>
            `${name}(s, x) ==\n  LET r == IF s = ${getStepStart()} /\\ x \\in DOMAIN ${table.built} THEN ${table.built}[x] ELSE ${table.construct}(s, x)\n  IN IF r.c.type = "throw" THEN Assert(FALSE, "tla-ts can't construct a value whose constructor throws: " \\o ThrownText(r)) ELSE [s |-> r.s, v |-> Val(r)]`,
        ),
        undefined,
      );
    }
    const isGuard = isTagged(domain, "guard");
    if (isGuard || isTagged(domain, "callback")) {
      const table = domain.kind === "SetMap" ? domain.bounds[0].set : domain;
      if (table.kind !== "FunctionSet") return unsupported(domain, type);
      const keys = getConverter(table.domain);
      const values = isGuard ? undefined : getConverter(table.range);
      if (!entries.has(TABLE)) {
        appended.push(
          `const ${TABLE} = (keys, values) => (key) => {\n  for (let index = 0; index < keys.length; index += 1) if (keys[index] === key) return values[index];\n  return undefined;\n};`,
        );
        entries.add(TABLE);
      }
      return lowerAs(
        define(
          "Convert",
          (name) =>
            `${name}(s, x) ==\n  LET keyOrder == SetToSeq(DOMAIN x.${isGuard ? "guard" : "callback"})\n      k == ${defineList(keys.name)}(s, keyOrder)\n${
              values === undefined
                ? "      ka == NewArray(k.s, k.args)\n      va == NewArray(ka.s, [i \\in DOMAIN keyOrder |-> Bool(IsOfType(ka.s, k.args[i], x.guard[keyOrder[i]]))])"
                : `      e == ${defineList(values.name)}(k.s, [i \\in DOMAIN keyOrder |-> x.callback[keyOrder[i]]])\n      ka == NewArray(e.s, k.args)\n      va == NewArray(ka.s, e.args)`
            }\n      r == Completed(ModelCall(va.s, ${getUnitsOf(TABLE)}, <<ka.v, va.v>>))\n  IN [s |-> r.s, v |-> Val(r)]`,
        ),
        undefined,
      );
    }
    if (isTagged(domain, "promised") && domain.kind === "SetMap") {
      const callback = getConverter(domain.bounds[0].set);
      if (!entries.has(PROMISED)) {
        appended.push(`const ${PROMISED} = (callback) => async (...args) => callback(...args);`);
        entries.add(PROMISED);
      }
      return lowerAs(
        define(
          "Convert",
          (name) =>
            `${name}(s, x) ==\n  LET e == ${callback.name}(s, x.promised)\n      r == Completed(ModelCall(e.s, ${getUnitsOf(PROMISED)}, <<e.v>>))\n  IN [s |-> r.s, v |-> Val(r)]`,
        ),
        undefined,
      );
    }
    if (isTagged(domain, "constant") && domain.kind === "SetMap") {
      const value = getConverter(domain.bounds[0].set);
      if (!entries.has(CONSTANT)) {
        appended.push(`const ${CONSTANT} = (value) => () => value;`);
        entries.add(CONSTANT);
      }
      return lowerAs(
        define(
          "Convert",
          (name) =>
            `${name}(s, x) ==\n  LET e == ${value.name}(s, x.constant)\n      r == Completed(ModelCall(e.s, ${getUnitsOf(CONSTANT)}, <<e.v>>))\n  IN [s |-> r.s, v |-> Val(r)]`,
        ),
        undefined,
      );
    }
    if (domain.kind === "Identifier") {
      const definition = definitions.get(domain.name);
      return definition?.kind === "Operator" && definition.params.length === 0
        ? createConverter(definition.body)
        : unsupported(domain, type);
    }
    const tupleFactors = getTupleFactors(domain);
    if (tupleFactors !== undefined) {
      const factors = tupleFactors.map((factor) => getConverter(factor));
      return lowerAs(
        define("Convert", (name) =>
          factors.length === 0
            ? `${name}(s, x) == NewArray(s, <<>>)`
            : `${name}(s, x) ==\n  LET ${factors.map((factor, index) => `e${index + 1} == ${factor.name}(${index === 0 ? "s" : `e${index}.s`}, x[${index + 1}])`).join("\n      ")}\n  IN NewArray(e${factors.length}.s, <<${factors.map((_value, index) => `e${index + 1}.v`).join(", ")}>>)`,
        ),
        lowered(
          factors,
          (names) =>
            `[type |-> "larray", elems |-> <<${names.map((name, index) => `${name}(x[${index + 1}])`).join(", ")}>>]`,
        ),
      );
    }
    if (
      domain.kind === "SetEnumeration" &&
      domain.elements.length === 1 &&
      domain.elements[0].kind === "FunctionConstruction"
    ) {
      return lowerAs(
        define("Convert", (name) => `${name}(s, x) == NewRecord(s, <<>>)`),
        `[type |-> "lobject", keys |-> <<>>, vals |-> <<>>]`,
      );
    }
    if (domain.kind === "SetEnumeration") {
      const primitives = domain.elements.flatMap((element) =>
        element.kind === "Identifier" && MODEL_VALUES.has(element.name)
          ? []
          : [getPrimitive(element)],
      );
      const kinds = new Set(primitives);
      if (kinds.size > 1 || kinds.has(undefined)) return unsupported(domain, type);
      const names = new Set(
        domain.elements.flatMap((element) => (element.kind === "Identifier" ? [element.name] : [])),
      );
      const unlisted = domain.elements.flatMap((element) =>
        element.kind === "String" && !isTlaString(element.value) ? [element] : [],
      );
      const primitive =
        unlisted.length === 0
          ? ([...kinds][0] ?? "Undefined")
          : `Str(CASE ${unlisted.map((element) => `x = ${printExpression(element)} -> ${getUnitsOf(element.value)}`).join(" [] ")} [] OTHER -> StringUnits(x))`;
      return plain(
        `${names.has("Null") ? "IF x = TsNull THEN Null ELSE " : ""}${names.has("Undefined") ? "IF x = TsUndefined THEN Undefined ELSE " : ""}${primitive}`,
      );
    }
    if (
      domain.kind === "FunctionSet" &&
      domain.domain.kind === "SetEnumeration" &&
      domain.domain.elements.every((key) => getPrimitive(key) === "IntV(x)")
    ) {
      const keys = domain.domain.elements.map(printExpression);
      const value = getConverter(domain.range);
      return lowerAs(
        define(
          "Convert",
          (name) =>
            `${name}(s, x) ==\n  LET ${keys.map((key, index) => `e${index + 1} == ${value.name}(${index === 0 ? "s" : `e${index}.s`}, x[${key}])`).join("\n      ")}\n  IN NewRecord(e${keys.length}.s, <<${keys.map((key, index) => `<<Str(${getUnitsOf(key)}), e${index + 1}.v>>`).join(", ")}>>)`,
        ),
        undefined,
      );
    }
    if (domain.kind === "RecordSet") {
      const fields = domain.fields.map((field) => ({
        name: field.name,
        converter: getConverter(field.value),
      }));
      return lowerAs(
        define(
          "Convert",
          (name) =>
            `${name}(s, x) ==\n  LET ${fields.map((field, index) => `e${index + 1} == ${field.converter.name}(${index === 0 ? "s" : `e${index}.s`}, x.${field.name})`).join("\n      ")}\n  IN NewRecord(e${fields.length}.s, <<${fields.map((field, index) => `<<Str(${getUnitsOf(field.name)}), e${index + 1}.v>>`).join(", ")}>>)`,
        ),
        fields.some((field) => isIndexKey(field.name))
          ? undefined
          : lowered(
              fields.map((field) => field.converter),
              (names) =>
                `[type |-> "lobject", keys |-> <<${fields.map((field) => getUnitsOf(field.name)).join(", ")}>>, vals |-> ${fields.length === 0 ? "<<>>" : fields.map((field, index) => `(${getUnitsOf(field.name)} :> ${names[index]}(x.${field.name}))`).join(" @@ ")}]`,
            ),
      );
    }
    if (
      domain.kind === "Apply" &&
      domain.operator === "UNION" &&
      domain.args[0].kind === "SetMap" &&
      domain.args[0].expression.kind === "FunctionSet"
    ) {
      const set = domain.args[0].expression;
      const range = getConverter(set.range);
      const isArray = set.domain.kind === "Apply" && set.domain.operator === "..";
      const bound = domain.args[0].bounds[0];
      const keys =
        !isArray && bound.set.kind === "Apply" && bound.set.operator === "SUBSET"
          ? getConverter(bound.set.args[0])
          : undefined;
      if (!isArray && keys === undefined) return unsupported(domain, type);
      if (keys !== undefined) entries.add("Map");
      return lowerAs(
        define("Convert", (name) =>
          keys === undefined
            ? `${name}(s, x) ==\n  LET e == ${defineList(range.name)}(s, x) IN NewArray(e.s, e.args)`
            : `${name}(s, x) ==\n  LET keyOrder == SetToSeq(DOMAIN x)\n      k == ${defineList(keys.name)}(s, keyOrder)\n      e == ${defineList(range.name)}(k.s, [i \\in DOMAIN keyOrder |-> x[keyOrder[i]]])\n  IN NewMap(e.s, [i \\in DOMAIN keyOrder |-> [key |-> k.args[i], value |-> e.args[i]]])`,
        ),
        keys === undefined
          ? lowered(
              [range],
              (names) => `[type |-> "larray", elems |-> [i \\in DOMAIN x |-> ${names[0]}(x[i])]]`,
            )
          : lowered(
              [keys, range],
              (names) =>
                `LET keyOrder == SetToSeq(DOMAIN x) IN [type |-> "lmap", keys |-> [i \\in DOMAIN keyOrder |-> ${names[0]}(keyOrder[i])], vals |-> [i \\in DOMAIN keyOrder |-> ${names[1]}(x[keyOrder[i]])]]`,
            ),
      );
    }
    const union = getUnion(domain);
    const tuples = union.map(getTupleElements);
    const elements = new Set(tuples.filter((element) => element !== ""));
    if (
      union.length > 1 &&
      tuples.every((element) => element !== undefined) &&
      elements.size === 1
    ) {
      const elementDomain = union.flatMap((inner) => getTupleFactors(inner) ?? []).at(0);
      if (elementDomain !== undefined) {
        const element = getConverter(elementDomain);
        return lowerAs(
          define(
            "Convert",
            (name) =>
              `${name}(s, x) ==\n  LET e == ${defineList(element.name)}(s, x) IN NewArray(e.s, e.args)`,
          ),
          lowered(
            [element],
            (names) => `[type |-> "larray", elems |-> [i \\in DOMAIN x |-> ${names[0]}(x[i])]]`,
          ),
        );
      }
    }
    if (domain.kind === "Apply" && domain.operator === "\\cup") {
      const parts = getUnion(domain).map((argument) => ({
        set: printExpression(renameModelValues(argument)),
        converter: getConverter(argument),
      }));
      // TLC evaluates each set once as a constant. They share a line, keeping ProgramCode's lines.
      const innerUnion = define("Convert", (name) => {
        const sets = parts
          .slice(0, -1)
          .map((part, index) => `${name}In${index + 1} == ${part.set}`);
        return `${sets.join(" ")}\n${name}(s, x) == ${parts.map((part, index) => (index === parts.length - 1 ? `${part.converter.name}(s, x)` : `IF x \\in ${name}In${index + 1} THEN ${part.converter.name}(s, x) ELSE `)).join("")}`;
      });
      return lowerAs(
        innerUnion,
        lowered(
          parts.map((part) => part.converter),
          (names) =>
            names
              .map((name, index) =>
                index === names.length - 1
                  ? `${name}(x)`
                  : `IF x \\in ${innerUnion}In${index + 1} THEN ${name}(x) ELSE `,
              )
              .join(""),
        ),
      );
    }
    if (domain.kind === "Apply" && domain.operator === "SUBSET") {
      const element = getConverter(domain.args[0]);
      entries.add("Set");
      return lowerAs(
        define(
          "Convert",
          (name) =>
            `${name}(s, x) ==\n  LET e == ${defineList(element.name)}(s, SetToSeq(x)) IN NewSet(e.s, e.args)`,
        ),
        lowered(
          [element],
          (names) =>
            `LET keyOrder == SetToSeq(x) IN [type |-> "lset", elems |-> [i \\in DOMAIN keyOrder |-> ${names[0]}(keyOrder[i])]]`,
        ),
      );
    }
    return unsupported(domain, type);
  };

  const notes = [...today.notes];
  const getGuard = (action: string, parameter: string) => {
    const definition = exported.get(action);
    const body =
      definition === undefined || !("body" in definition.node) ? undefined : definition.node.body;
    const statement =
      body !== undefined && ts.isBlock(body)
        ? body.statements.find(
            (candidate) =>
              ts.isIfStatement(candidate) &&
              ts.isPrefixUnaryExpression(candidate.expression) &&
              candidate.expression.operator === ts.SyntaxKind.ExclamationToken &&
              (() => {
                const operand = ts.isParenthesizedExpression(candidate.expression.operand)
                  ? candidate.expression.operand.expression
                  : candidate.expression.operand;
                return (
                  ts.isCallExpression(operand) &&
                  ts.isPropertyAccessExpression(operand.expression) &&
                  operand.expression.name.text === "has" &&
                  operand.arguments.length === 1 &&
                  operand.arguments[0].getText() === parameter
                );
              })(),
          )
        : undefined;
    if (statement === undefined || definition === undefined || !ts.isIfStatement(statement)) {
      throw new TlaTypeScriptError(
        `tla-ts can't find the guard that chooses ${action}'s parameter ${parameter}`,
      );
    }
    const condition = statement.expression;
    const operand =
      ts.isPrefixUnaryExpression(condition) && ts.isParenthesizedExpression(condition.operand)
        ? condition.operand.expression
        : ts.isPrefixUnaryExpression(condition)
          ? condition.operand
          : condition;
    const set =
      ts.isCallExpression(operand) && ts.isPropertyAccessExpression(operand.expression)
        ? operand.expression.expression
        : operand;
    const read = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) read.add(node.text);
      ts.forEachChild(node, visit);
    };
    visit(set);
    const parameters = definition.parameters.filter((name) => read.has(name));
    const name = `$tlaTsGuard${appended.length}`;
    appended.push(`const ${name} = (${parameters.join(", ")}) => ${getStrippedText(set)};`);
    entries.add(name);
    return { name, parameters, native: native?.getExpressionOperator(set, parameters) };
  };
  const getNativeGuardCall = (
    action: string,
    guard: Guard,
    model: string,
    values: (index: number) => string,
  ) => {
    const parameters = exported.get(action)?.parameters ?? [];
    const args = guard.parameters.map((name) => {
      const index = parameters.indexOf(name);
      const converter = boundConverters.get(`${action} ${index}`);
      const lowering = converter === undefined ? undefined : lowerings.get(converter);
      return lowering === undefined ? undefined : `${lowering}(${values(index)})`;
    });
    return guard.native === undefined || args.some((argument) => argument === undefined)
      ? undefined
      : `${guard.native}(${[model, "FALSE", ...args].join(", ")})`;
  };
  const KEPT = new Set(["Init", "Next", "vars", "Spec"]);
  const isKept = (name: string) => KEPT.has(name) || exported.has(name);
  const rewriteGuards = (expression: Expression, application?: Application): Expression => {
    switch (expression.kind) {
      case "Or":
      case "And":
        return {
          ...expression,
          operands: expression.operands.map((operand) => rewriteGuards(operand, application)),
        };
      case "Exists":
      case "Forall": {
        const inner = application ?? getApplication(expression.body);
        return {
          ...expression,
          bounds: expression.bounds.map((bound) => rewriteBound(bound, inner)),
          body: rewriteGuards(expression.body, inner),
        };
      }
      case "WeakFairness":
      case "StrongFairness":
        return {
          ...expression,
          action: rewriteGuards(
            expression.action,
            application ?? getApplication(expression.action),
          ),
        };
      case "BoxAction":
      case "AngleAction":
        return { ...expression, action: rewriteGuards(expression.action, application) };
      case "Always":
      case "Eventually":
      case "Unchanged":
        return { ...expression, expression: rewriteGuards(expression.expression, application) };
      case "Identifier":
        if (isKept(expression.name)) return expression;
        break;
      case "Apply":
        if (isKept(expression.operator)) {
          return {
            ...expression,
            args: expression.args.map((argument) => rewriteGuards(argument, application)),
          };
        }
        if (
          expression.operator === "\\in" &&
          application !== undefined &&
          expression.args[0].kind === "Identifier" &&
          isStateful(expression.args[1])
        ) {
          return {
            ...expression,
            args: [expression.args[0], getGuardDomain(application, expression.args[0].name)],
          };
        }
        break;
      default:
        break;
    }
    if (isStateful(expression)) {
      throw new TlaTypeScriptError(
        `tla-ts can't read today's state in ${printExpression(expression)} on JS.tla yet`,
      );
    }
    return filterBuilt(copyDefinitions(renameModelValues(expression)));
  };
  const getApplication = (expression: Expression): Application | undefined =>
    expression.kind === "Apply" && exported.has(expression.operator)
      ? {
          name: expression.operator,
          args: expression.args.map((argument) =>
            argument.kind === "Identifier" ? argument.name : "",
          ),
        }
      : expression.kind === "Identifier" && exported.has(expression.name)
        ? { name: expression.name, args: [] }
        : expression.kind === "And"
          ? expression.operands.map(getApplication).find((found) => found !== undefined)
          : expression.kind === "Exists" || expression.kind === "Forall"
            ? getApplication(expression.body)
            : expression.kind === "WeakFairness" || expression.kind === "StrongFairness"
              ? getApplication(expression.action)
              : undefined;
  const actionParameters = new Map<string, string[]>();
  const getGuardDomain = (application: Application, bound: string): Expression => {
    const action = application.name;
    const parameters = application.args;
    const position = parameters.indexOf(bound);
    const parameter = exported.get(action)?.parameters[position];
    if (parameter === undefined) {
      throw new TlaTypeScriptError(`tla-ts can't tell which parameter of ${action} ${bound} is`);
    }
    const guard = getGuard(action, parameter);
    const read = guard.parameters.map((name) => {
      const index = exported.get(action)?.parameters.indexOf(name) ?? -1;
      const choice = guardChoices.get(action)?.get(index);
      return {
        bound: parameters[index],
        converter: boundConverters.get(`${action} ${index}`),
        choice: choice?.parameters.length === 0 ? choice : undefined,
      };
    });
    if (read.some((entry) => entry.converter === undefined && entry.choice === undefined)) {
      throw new TlaTypeScriptError(
        `tla-ts can't pass the parameters that ${action}'s guard reads to JS.tla yet`,
      );
    }
    const getRead = (entry: (typeof read)[number], index: number) => {
      const previous = index === 0 ? getState("a[1]") : `e${index}.s`;
      return entry.choice === undefined
        ? `e${index + 1} == ${entry.converter}(${previous}, a[${index + 2}])`
        : `c${index + 1} == GuardElements(${previous}, ${getUnitsOf(entry.choice.name)}, <<>>)\n      e${index + 1} == [s |-> c${index + 1}.state, v |-> CHOOSE e \\in c${index + 1}.elements : Shown(c${index + 1}.state, e, 0) = a[${index + 2}]]`;
    };
    const jsTla = define(
      "GuardDomain",
      (name) =>
        `${name}(a) ==\n  LET ${read.map(getRead).join("\n      ")}${read.length === 0 ? "" : "\n     "} g == GuardElements(${read.length === 0 ? getState("a[1]") : `e${read.length}.s`}, ${getUnitsOf(guard.name)}, <<${read.map((_value, index) => `e${index + 1}.v`).join(", ")}>>)\n  IN {Shown(g.state, e, 0) : e \\in g.elements}`,
    );
    const nativeGuard = getNativeGuardCall(action, guard, "a[1]", (index) => {
      const parameterIndex = guard.parameters.indexOf(
        exported.get(action)?.parameters[index] ?? "",
      );
      return `a[${parameterIndex + 2}]`;
    });
    const operator =
      nativeGuard === undefined
        ? jsTla
        : define(
            "NativeGuardDomain",
            (name) =>
              `${name}(a) ==\n  LET n == ${nativeGuard} IN\n  IF n.type # "bail" /\\ n.v.type = "lset" /\\ LPrimitives(n.v) THEN {Shown(ModelBase, e, 0) : e \\in Range(n.v.elems)} ELSE ${jsTla}(a)`,
          );
    guardChoices.set(
      action,
      (guardChoices.get(action) ?? new Map<number, Guard>()).set(position, guard),
    );
    return {
      kind: "Apply",
      operator: "ApplyTo",
      args: [
        { kind: "Identifier", name: operator, location: module.location },
        {
          kind: "Tuple",
          elements: [
            { kind: "Identifier", name: variable, location: module.location },
            ...read.map((entry) => ({
              kind: "Identifier" as const,
              name: entry.bound,
              location: module.location,
            })),
          ],
          location: module.location,
        },
      ],
      location: module.location,
    };
  };
  const boundConverters = new Map<string, string>();
  const guardChoices = new Map<string, Map<number, Guard>>();
  const rewriteBound = (bound: Bound, application: Application | undefined): Bound => {
    if (bound.pattern.kind !== "Name" || application === undefined) {
      throw new TlaTypeScriptError("tla-ts can't bind these parameters on JS.tla yet");
    }
    const name = bound.pattern.name;
    const position = application.args.indexOf(name);
    if (isStateful(bound.set) || isComputed(bound.set)) {
      return { ...bound, set: getGuardDomain(application, name) };
    }
    if (position >= 0) {
      boundConverters.set(
        `${application.name} ${position}`,
        isRestAt(application.name, position)
          ? getSpreader(bound.set)
          : getConverter(bound.set, exported.get(application.name)?.types[position]).name,
      );
    }
    return { ...bound, set: rewriteGuards(bound.set, application) };
  };

  const next = definitions.get("Next");
  const findApplied = (expression: Expression): void => {
    if (expression.kind === "Apply" && exported.has(expression.operator)) {
      actionParameters.set(
        expression.operator,
        expression.args.map((argument) => (argument.kind === "Identifier" ? argument.name : "")),
      );
    } else if (expression.kind === "Identifier" && exported.has(expression.name)) {
      actionParameters.set(expression.name, []);
    } else if (expression.kind === "Or" || expression.kind === "And") {
      for (const item of expression.operands) findApplied(item);
    } else if (expression.kind === "Exists") findApplied(expression.body);
  };
  if (next?.kind === "Operator") findApplied(next.body);
  const actions = [...actionParameters];
  const init = definitions.get("Init");
  const conjuncts =
    init?.kind !== "Operator" ? [] : init.body.kind === "And" ? init.body.operands : [init.body];
  const choices = conjuncts.flatMap((conjunct) =>
    conjunct.kind === "Apply" &&
    conjunct.operator === "\\in" &&
    conjunct.args[0].kind === "Identifier" &&
    variables.has(conjunct.args[0].name)
      ? [{ name: conjunct.args[0].name, domain: conjunct.args[1] }]
      : [],
  );
  const isStateless = module.variables.length === 0 && actions.length === 0 && !isMounting;
  const isAsync = /\b(?:async|Promise|then|setTimeout)\b/.test(text);
  const isRenamed = today.variables.some((stateVariable) => bindings.has(stateVariable.name));
  const lowered =
    isAsync ||
    isModule ||
    isCommonJs ||
    options.isLowerable === false ||
    options.isService === true ||
    isRenamed ||
    isDriven
      ? undefined
      : getLoweredBindings(file, new Set(choices.map((choice) => choice.name)));
  const starts = (lowered === undefined ? [] : file.statements).flatMap((statement, index) => {
    const condition = getExitCondition(statement);
    return condition === undefined ? [] : [{ name: `$tlaTsStart${index}`, statement, condition }];
  });
  const variable = lowered === undefined ? "heap" : "model";
  const getState = (state: string) => (lowered === undefined ? state : `ModelState(${state})`);
  const refiningStack = options.refiningStack ?? new Set([system.resolvePath(fileName)]);
  const preparedRefinements: PreparedRefinement[] =
    today.refinements.length === 0
      ? []
      : prepareRefinements(
          today.refinements,
          fileName,
          system,
          (absSource, absPath, nextStack) => {
            const absModel = compileModelToJsTla(absSource, absPath, runtime, {
              library: options.library,
              system,
              isSymmetric: false,
              refiningStack: nextStack,
            });
            if (absModel.isScript) {
              throw new TlaTypeScriptError(
                `@refines target ${absPath} is a script, not a stateful model`,
              );
            }
            return {
              spec: absModel,
              variables: absModel.stateVariables,
              hasView: absModel.hasView,
            };
          },
          refiningStack,
        );
  const refinementsByName = new Map(preparedRefinements.map((ref) => [ref.name, ref]));
  const hasTemporalProperty = config.properties.some((name) => {
    const propTags = exported.get(name)?.tags;
    if (propTags === undefined) return false;
    if (
      propTags.has("eventually") ||
      propTags.has("alwaysEventually") ||
      propTags.has("eventuallyAlways") ||
      propTags.has("leadsTo")
    ) {
      return true;
    }
    if (propTags.has("refines")) {
      return refinementsByName.get(name)?.hasLiveness === true;
    }
    return false;
  });
  const eligibleSymmetric =
    lowered === undefined
      ? today.symmetric.filter((type) => type.explicit === true)
      : today.symmetric;
  const canUseTlcSymmetry =
    options.isSymmetric !== false && lowered !== undefined && config.properties.length === 0;
  const canUseViewSymmetry =
    options.isSymmetric !== false &&
    !canUseTlcSymmetry &&
    config.view !== undefined &&
    !hasTemporalProperty;
  const canUseHeapSymmetry =
    options.isSymmetric !== false &&
    lowered === undefined &&
    config.view === undefined &&
    !hasTemporalProperty;
  const symmetricTypes =
    canUseTlcSymmetry || canUseViewSymmetry || canUseHeapSymmetry ? eligibleSymmetric : [];
  for (const type of symmetricTypes) {
    notes.push(`tla-ts checks the model up to permutations of ${type.name}`);
  }
  const symmetric = symmetricTypes.map((type) => type.values);
  const useTlcSymmetry = canUseTlcSymmetry && symmetric.length > 0;
  const useViewSymmetry = canUseViewSymmetry && symmetric.length > 0;
  const useHeapSymmetry = canUseHeapSymmetry && symmetric.length > 0;
  const native =
    lowered === undefined || useTlcSymmetry ? undefined : getNativeFunctions(file, lowered);
  const getReturns = (name: string) => today.returns.get(name)?.term ?? ANY_TERM;
  const getDocumented = (name: string) =>
    `{${(exported.get(name)?.documented ?? []).map((error) => JSON.stringify(error)).join(", ")}}`;
  const hasRest = (name: string) =>
    exported.get(name)?.node.parameters.at(-1)?.dotDotDotToken !== undefined;
  const isRestAt = (name: string, index: number) =>
    hasRest(name) && index === (exported.get(name)?.node.parameters.length ?? 0) - 1;
  const getSpreader = (domain: Expression) => {
    const tupleFactors = getTupleFactors(domain);
    if (tupleFactors !== undefined) {
      const factors = tupleFactors.map((factor) => getConverter(factor).name);
      return define("ConvertSpread", (name) =>
        factors.length === 0
          ? `${name}(s, x) == [s |-> s, args |-> <<>>]`
          : `${name}(s, x) ==\n  LET ${factors.map((factor, index) => `e${index + 1} == ${factor}(${index === 0 ? "s" : `e${index}.s`}, x[${index + 1}])`).join("\n      ")}\n  IN [s |-> e${factors.length}.s, args |-> <<${factors.map((_value, index) => `e${index + 1}.v`).join(", ")}>>]`,
      );
    }
    const mapped =
      domain.kind === "Apply" &&
      domain.operator === "UNION" &&
      domain.args[0].kind === "SetMap" &&
      domain.args[0].expression.kind === "FunctionSet" &&
      domain.args[0].expression.domain.kind === "Apply" &&
      domain.args[0].expression.domain.operator === ".."
        ? domain.args[0].expression
        : undefined;
    if (mapped === undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't spread a value of ${printExpression(domain)} to a rest parameter's arguments`,
      );
    }
    return defineList(getConverter(mapped.range).name);
  };
  const getArgumentList = (name: string, total: number) => {
    const isSpread = isRestAt(name, total - 1);
    const values = Array.from(
      { length: isSpread ? total - 1 : total },
      (_value, index) => `e${index + 1}.v`,
    );
    return `<<${values.join(", ")}>>${isSpread ? ` \\o e${total}.args` : ""}`;
  };
  const getNativeCall = (
    name: string,
    model: string,
    values: (index: number) => string,
    argumentsOf = name,
  ) => {
    const operator =
      hasRest(argumentsOf) || today.callSites.has(argumentsOf)
        ? undefined
        : native?.getOperator(name);
    const parameters = exported.get(argumentsOf)?.parameters ?? [];
    const args = parameters.map((_value, index) => {
      const guard = guardChoices.get(argumentsOf)?.get(index);
      const converter = boundConverters.get(`${argumentsOf} ${index}`);
      if (guard !== undefined) {
        const call = getNativeGuardCall(argumentsOf, guard, model, values);
        return call === undefined
          ? undefined
          : `LET g == ${call} IN IF g.type = "bail" \\/ g.v.type # "lset" \\/ ~LPrimitives(g.v) \\/ ~\\E e \\in Range(g.v.elems) : Shown(ModelBase, e, 0) = ${values(index)} THEN LBail ELSE CHOOSE e \\in Range(g.v.elems) : Shown(ModelBase, e, 0) = ${values(index)}`;
      }
      return converter === undefined || opaque.has(converter)
        ? undefined
        : lowerings.get(converter) !== undefined
          ? `${lowerings.get(converter)}(${values(index)})`
          : `LowerConverted(${converter}(ModelBase, ${values(index)}))`;
    });
    if (operator === undefined || args.some((argument) => argument === undefined)) return undefined;
    const names = args.map((_value, index) => `nva${index + 1}`);
    const call = `${operator}(${[model, "FALSE", ...names].join(", ")})`;
    return args.length === 0
      ? call
      : `(LET ${args.map((argument, index) => `${names[index]} == ${argument}`).join("\n      ")}\n  IN IF ${names.map((innerName) => `${innerName}.type = "bail"`).join(" \\/ ")} THEN LBail ELSE ${call})`;
  };
  const callSiteOperators = new Map<string, string>();
  const getCallSiteArguments = (name: string) => {
    const known = callSiteOperators.get(name);
    if (known !== undefined) return known;
    const operator = define("CallSites", (operatorName) => {
      const arms = (today.callSites.get(name) ?? []).map((site, index) => {
        const made: string[] = [];
        let state = "s";
        const convert = (value: LiteralValue): string => {
          if (value.kind === "primitive") {
            const primitive = value.value;
            return typeof primitive === "string"
              ? `Str(${getUnitsOf(primitive)})`
              : typeof primitive === "number"
                ? `Num(${printCode(getNumber(primitive))})`
                : primitive === true
                  ? "True"
                  : primitive === false
                    ? "False"
                    : primitive === null
                      ? "Null"
                      : "Undefined";
          }
          const items =
            value.kind === "array"
              ? value.elements.map(convert)
              : value.entries.map(
                  (entry) => `<<Str(${getUnitsOf(entry[0])}), ${convert(entry[1])}>>`,
                );
          const literal = `lit${made.length + 1}`;
          made.push(
            `${literal} == ${value.kind === "array" ? "NewArray" : "NewRecord"}(${state}, <<${items.join(", ")}>>)`,
          );
          state = `${literal}.s`;
          return `${literal}.v`;
        };
        const args = site.args.map(convert);
        const converted = `[s |-> ${state}, args |-> <<${args.join(", ")}>>]`;
        return `x = ${index + 1} -> ${made.length === 0 ? converted : `(LET ${made.join("\n          ")}\n        IN ${converted})`}`;
      });
      return `${operatorName}(s, x) ==\n  CASE ${arms.join("\n    [] ")}`;
    });
    callSiteOperators.set(name, operator);
    return operator;
  };
  const getLeadingArguments = (
    action: string,
    total: number,
    state: string,
    values: (position: number) => string,
  ) => {
    const parameters = (exported.get(action)?.parameters ?? []).slice(0, total);
    return parameters.length === 0
      ? `[s |-> ${state}, args |-> <<>>]`
      : `LET ${parameters
          .map((_value, index) => {
            const choice = guardChoices.get(action)?.get(index);
            const converter = boundConverters.get(`${action} ${index}`);
            const previous = index === 0 ? state : `e${index}.s`;
            return choice !== undefined
              ? `g${index + 1} == GuardElements(${previous}, ${getUnitsOf(choice.name)}, <<${choice.parameters.map((name) => `e${parameters.indexOf(name) + 1}.v`).join(", ")}>>)\n      e${index + 1} == [s |-> ${previous}, v |-> CHOOSE e \\in g${index + 1}.elements : Shown(g${index + 1}.state, e, 0) = ${values(index)}]`
              : converter === undefined
                ? (() => {
                    throw new TlaTypeScriptError(
                      `tla-ts can't tell the domain of ${action}'s parameter ${parameters[index]}`,
                    );
                  })()
                : `e${index + 1} == ${converter}(${previous}, ${values(index)})`;
          })
          .join(
            "\n      ",
          )}\n  IN [s |-> e${parameters.length}.s, args |-> ${getArgumentList(action, parameters.length)}]`;
  };
  const getArguments = (action: string, state: string, values: (position: number) => string) =>
    today.callSites.has(action)
      ? `${getCallSiteArguments(action)}(${state}, ${values(0)})`
      : getLeadingArguments(action, exported.get(action)?.parameters.length ?? 0, state, values);
  const rewrittenNext = next?.kind === "Operator" ? rewriteGuards(next.body) : undefined;
  const getFreeName = (base: string): string =>
    definitions.has(base) || exported.has(base) || runtime.names.has(base)
      ? getFreeName(`${base}_`)
      : base;
  const calls = getFreeName("serviceCalls");
  const idleInit =
    options.isService === true
      ? ` /\\ ${calls} = [isIdle |-> ApplyTo(IoLabels, ${variable}) = <<>>, running |-> <<>>, returned |-> <<>>]`
      : "";
  const getServiceStep = (outcomes: string, names: readonly string[]) => {
    let outcome = "o";
    while (names.includes(outcome)) outcome += "_";
    return `\\E ${outcome} \\in ${outcomes} : IoStepped(${outcome}) /\\ ${variable}' = ${outcome}.s /\\ ${calls}' = IoCalls(${calls}, ${outcome})`;
  };
  const serviceActions: string[] = [];
  for (const [action, bounds] of actions) {
    entries.add(bindings.get(action) ?? action);
    const startIndex = startIndexes.get(action);
    const step = define(
      "Step",
      (name) =>
        `${name}(a) ==\n  LET s == StepStart(${getState("a[1]")})\n      converted == ${getArguments(action, "s", (index) => `a[${index + 2}]`).replaceAll("\n", "\n      ")}\n  IN ${startIndex !== undefined ? `IoSettled(IoStart(converted.s, ${startIndex}, ${getBinding(action)}, converted.args), <<IoCallText(<<${startIndex}, [i \\in DOMAIN converted.args |-> Shown(converted.s, converted.args[i], 0)]>>)>>)` : `${isStrict ? "StepOf" : "FaultActionOf"}(s, ${getBinding(action)}, converted${isStrict ? "" : `, ${getDocumented(action)}`})`}`,
    );
    if (startIndex !== undefined) {
      serviceActions.push(
        `${action}${bounds.length === 0 ? "" : `(${bounds.join(", ")})`} == ${getServiceStep(`ApplyTo(${step}, <<${variable}${bounds.map((bound) => `, ${bound}`).join("")}>>)`, bounds)}`,
      );
      continue;
    }
    const nativeCall = getNativeCall(action, "a[1]", (index) => `a[${index + 2}]`);
    const run =
      nativeCall === undefined
        ? step
        : define(
            "NativeStep",
            (name) =>
              `${name}(a) ==\n  LET n == ${nativeCall} IN\n  IF n.type = "bail" THEN ${step}(a) ELSE IF n.w THEN {n.m} ELSE {}`,
          );
    steps.push(
      `${action}${bounds.length === 0 ? "" : `(${bounds.join(", ")})`} == ${variable}' \\in ApplyTo(${run}, <<${variable}${bounds.map((bound) => `, ${bound}`).join("")}>>)`,
    );
  }
  const addCheckedFunction = (name: string, bounds: Bound[]) => {
    entries.add(bindings.get(name) ?? name);
    const names = bounds.map((bound) => (bound.pattern.kind === "Name" ? bound.pattern.name : ""));
    const innerConverters = today.callSites.has(name)
      ? []
      : bounds.map((bound, index) =>
          isRestAt(name, index) ? getSpreader(bound.set) : getConverter(bound.set).name,
        );
    for (let index = 0; index < innerConverters.length; index++) {
      const converter = innerConverters[index];
      boundConverters.set(`${name} ${index}`, converter);
    }
    actionParameters.set(name, names);
    return innerConverters;
  };
  const defineCheck = (name: string, kind: CheckKind, bounds: Bound[]) => {
    const innerConverters = addCheckedFunction(name, bounds);
    const last = innerConverters.length - 1;
    const converter = innerConverters.at(-1);
    const fused =
      (kind === "CheckStepOf" || kind === "FaultStepOf" || kind === "SettledStepOf") &&
      converter !== undefined &&
      !isRestAt(name, last) &&
      !guardChoices.get(name)?.has(last)
        ? `${kind}${converter}`
        : undefined;
    const documented =
      kind === "FaultStepOf" || kind === "FaultReturnsOf"
        ? `, ${getDocumented(name)}`
        : kind === "AssumedOf"
          ? `, ${getReturns(name)}`
          : "";
    const start = `StepStart(${getState("a[1]")})`;
    const getValue = (index: number) => `a[${index + 2}]`;
    const operator = define("Check", (operatorName) => {
      const check = `${operatorName}(a) ==\n  LET converted == ${getArguments(name, start, getValue).replaceAll("\n", "\n      ")}\n  IN ${kind}(converted.s, ${getBinding(name)}, converted.args${documented})`;
      // TLC prints ProgramCode's lines and columns in a trace, so the fused twin moves none.
      return fused === undefined
        ? check
        : `${check} ${operatorName}${fused}(a) == LET converted == ${getLeadingArguments(name, last, start, getValue).replaceAll("\n", " ")} IN <<converted.s, ${getBinding(name)}, converted.args${documented}, ${getValue(last)}>>`;
    });
    const nativeCall = getNativeCall(name, "a[1]", (index) => `a[${index + 2}]`);
    const checked =
      nativeCall === undefined
        ? operator
        : define(
            "NativeCheck",
            (operatorName) =>
              `${operatorName}(a) ==\n  LET n == ${nativeCall} IN\n  IF n.type = "bail"${kind === "AssumedOf" && today.returns.has(name) ? ` \\/ ~(LIsPrimitive(n.v) /\\ IsOfType(a[1], n.v, ${getReturns(name)}))` : ""} THEN ${operator}(a) ELSE ${getNativeOutcome(kind, getBinding(name))}`,
          );
    return (state: string, values: string[]) =>
      `ApplyTo(${checked}, <<${[state, ...values].join(", ")}>>)`;
  };
  const findBounds = (name: string, expression: Expression | undefined) => {
    const innerCount = today.callSites.has(name) ? 1 : (exported.get(name)?.parameters.length ?? 0);
    const innerCollect = (inner: Expression | undefined, found: Bound[]): Bound[] =>
      found.length >= innerCount || inner?.kind !== "Forall"
        ? found
        : innerCollect(inner.body, [...found, ...inner.bounds]);
    const bounds = innerCollect(expression, []);
    return bounds.length < innerCount ? undefined : bounds.slice(0, innerCount);
  };
  const getBounds = (name: string, expression: Expression | undefined): Bound[] => {
    const bounds = findBounds(name, expression);
    if (bounds === undefined) {
      throw new TlaTypeScriptError(`tla-ts can't find the domains of ${name}'s parameters`);
    }
    return bounds;
  };
  const quantify = (bounds: Bound[], body: string) =>
    bounds.length === 0
      ? body
      : `\\A ${bounds.map((bound) => `${bound.pattern.kind === "Name" ? bound.pattern.name : ""} \\in ${printExpression(rewriteGuards(bound.set))}`).join(", ")} : ${body}`;
  const boundNames = (bounds: Bound[]) =>
    bounds.map((bound) => (bound.pattern.kind === "Name" ? bound.pattern.name : ""));
  const isCallCheck = (expression: Expression | undefined): boolean =>
    expression?.kind === "Forall"
      ? isCallCheck(expression.body)
      : expression?.kind === "Let" &&
        expression.body.kind === "Apply" &&
        expression.body.operator === "=" &&
        expression.definitions.some((definition) => /^result(_\d+)?$/.test(definition.name));
  const started = lowered === undefined ? "ModelStartState" : "ModelInitial";
  const defined = new Set<string>();
  const assumedNames = new Map<string, string>();
  const defineAssumed = (name: string, body: string) => {
    if (!isStateless) {
      steps.push(`${name} == ${body}`);
      return;
    }
    assumedNames.set(
      name,
      define("Assumed", (operatorName) => `${operatorName} == ${body}`),
    );
  };
  const laterInvariants: string[] = [];
  const checkSteps: Expression[] = [];
  const argumentDomains = new Map<string, string>();
  const guardedDomains = new Map<string, string>();
  const getEmptyingGroups = (set: Expression): UnbuiltGroup[] => {
    if (set.kind === "SetFilter") {
      const group =
        set.predicate.kind === "Apply" ? unbuiltGroups.get(set.predicate.operator) : undefined;
      return group === undefined ? getEmptyingGroups(set.bound.set) : [group];
    }
    if (set.kind === "RecordSet")
      return set.fields.flatMap((field) => getEmptyingGroups(field.value));
    if (set.kind === "SetMap") return set.bounds.flatMap((bound) => getEmptyingGroups(bound.set));
    if (set.kind !== "Apply" || set.operator !== "\\cup") return [];
    const arms = set.args.map(getEmptyingGroups);
    return arms[0].filter((group) => arms.every((arm) => arm.includes(group)));
  };
  const getBoundGroups = (bound: Bound) => [
    ...new Set(getEmptyingGroups(rewriteGuards(bound.set))),
  ];
  const guardEmptying = (set: Expression, emptied: UnbuiltGroup[]): Expression => {
    if (set.kind === "SetFilter") {
      const group =
        set.predicate.kind === "Apply" ? unbuiltGroups.get(set.predicate.operator) : undefined;
      if (group === undefined)
        return { ...set, bound: { ...set.bound, set: guardEmptying(set.bound.set, emptied) } };
      if (!emptied.includes(group)) return set;
      const location = set.location;
      const isAnyBuilt: Expression = { kind: "Identifier", name: group.isAnyBuilt, location };
      return {
        ...set,
        predicate: { kind: "And", operands: [isAnyBuilt, set.predicate], location },
      };
    }
    if (set.kind === "RecordSet")
      return {
        ...set,
        fields: set.fields.map((field) => ({
          ...field,
          value: guardEmptying(field.value, emptied),
        })),
      };
    if (set.kind === "SetMap")
      return {
        ...set,
        bounds: set.bounds.map((bound) => ({ ...bound, set: guardEmptying(bound.set, emptied) })),
      };
    if (set.kind !== "Apply" || set.operator !== "\\cup") return set;
    return { ...set, args: set.args.map((argument) => guardEmptying(argument, emptied)) };
  };
  const getArgumentDomain = (set: Expression, isSkippable: boolean) => {
    const key = getDomainKey(set);
    const getEmptied = (rewritten: Expression) => (isSkippable ? getEmptyingGroups(rewritten) : []);
    const isFiltered = argumentDomains.has(key) || guardedDomains.has(key);
    const emptied = isFiltered ? getEmptied(rewriteGuards(set)) : undefined;
    const known = ((emptied?.length ?? 0) > 0 ? guardedDomains : argumentDomains).get(key);
    if (emptied !== undefined && known !== undefined) return known;
    let isGuarded = false;
    const domain = define("ArgumentDomain", (operatorName) => {
      const rewritten = rewriteGuards(set);
      const guarded = emptied ?? getEmptied(rewritten);
      isGuarded = guarded.length > 0;
      return `${operatorName} == ${printExpression(guardEmptying(rewritten, guarded))}`;
    });
    (isGuarded ? guardedDomains : argumentDomains).set(key, domain);
    return domain;
  };
  const defineCheckStep = (
    name: string,
    kind: "CheckStepOf" | "FaultStepOf" | "SettledStepOf",
    bounds: Bound[],
    isSkippable: boolean,
  ): Expression => {
    const names = boundNames(bounds);
    const step = defineCheck(name, kind, bounds);
    steps.push(
      `${name}${names.length === 0 ? "" : `(${names.join(", ")})`} == ${variable}' \\in ${step(variable, names)}`,
    );
    const location = module.location;
    const applied: Expression =
      names.length === 0
        ? { kind: "Identifier", name, location }
        : {
            kind: "Apply",
            operator: name,
            args: names.map((bound) => ({ kind: "Identifier", name: bound, location })),
            location,
          };
    return bounds.length === 0
      ? applied
      : {
          kind: "Exists",
          bounds: bounds.map((bound) => ({
            ...bound,
            set: { kind: "Identifier", name: getArgumentDomain(bound.set, isSkippable), location },
          })),
          body: applied,
          location,
        };
  };
  const checkStepNames = new Set(
    config.invariants.filter((name) => {
      const definition = definitions.get(name);
      return (
        rewrittenNext !== undefined &&
        definition?.kind === "Operator" &&
        isCallCheck(definition.body) &&
        !config.constraints.includes(name)
      );
    }),
  );
  const defineInvariant = (name: string) => {
    if (defined.has(name)) return;
    defined.add(name);
    const definition = definitions.get(name);
    const body = definition?.kind === "Operator" ? definition.body : undefined;
    const bounds = getBounds(name, body);
    const names = boundNames(bounds);
    const isSettled = today.unsettled.has(name);
    const kind = !isCallCheck(body)
      ? "HoldsOf"
      : isSettled
        ? "SettledOf"
        : isStrict
          ? "ReturnsOf"
          : "FaultReturnsOf";
    if (checkStepNames.has(name)) {
      if (isStateless) {
        defineAssumed(name, quantify(bounds, defineCheck(name, kind, bounds)(started, names)));
      }
      checkSteps.push(
        defineCheckStep(
          name,
          isSettled ? "SettledStepOf" : isStrict ? "CheckStepOf" : "FaultStepOf",
          bounds,
          false,
        ),
      );
      return;
    }
    const check = defineCheck(name, kind, bounds);
    if (isStateless && config.invariants.includes(name)) {
      defineAssumed(name, quantify(bounds, check(started, names)));
    }
    steps.push(`${name} == ${quantify(bounds, check(variable, names))}`);
  };
  for (const item of config.invariants) defineInvariant(item);
  for (const item of config.constraints) defineInvariant(item);
  const getShownName = (name: string) => {
    const binding = bindings.get(name);
    return (
      today.imported.get(binding ?? "")?.path ??
      (binding === "*default*" ? "default" : (binding ?? name))
    );
  };
  const changes: string[] = [];
  const convertedTables = new Map<string, string>();
  const getConvertedTable = (set: Expression, converter: string, isSkippable: boolean) => {
    const domain = getArgumentDomain(set, isSkippable);
    const known = convertedTables.get(domain);
    if (known !== undefined) return known;
    const convert = define(
      "ConvertedAtStart",
      (operatorName) => `${operatorName}(x) == ${converter}(${getStepStart()}, x)`,
    );
    // TLC evaluates a function constructor's body at each application; TLCEval makes a table.
    const table = define(
      "ConvertedTable",
      (operatorName) => `${operatorName} == TLCEval([x \\in ${domain} |-> ApplyTo(${convert}, x)])`,
    );
    convertedTables.set(domain, table);
    return table;
  };
  const getDomainsKey = (bounds: Bound[]) =>
    bounds.map((bound) => getDomainKey(bound.set)).join("\n");
  const domainCounts = new Map<string, number>();
  for (const assumption of module.assumptions) {
    if (assumption.expression.kind !== "Identifier") continue;
    const definition = definitions.get(assumption.expression.name);
    const body = definition?.kind === "Operator" ? definition.body : undefined;
    const bounds = findBounds(assumption.expression.name, body);
    if (!isCallCheck(body) || bounds === undefined || bounds.length < 2) continue;
    const key = getDomainsKey(bounds);
    domainCounts.set(key, (domainCounts.get(key) ?? 0) + 1);
  }
  const convertingCalls = new Map<string, string>();
  const callTables = new Map<string, string>();
  const exportTables = new ExportTables();
  const defineCalls = (name: string, bounds: Bound[], isSkippable: boolean) => {
    const defineTable = (domain: string, call: string) =>
      define(
        "Calls",
        (operatorName) => `${operatorName} == TLCEval([v \\in ${domain} |-> ${call}])`,
      );
    if (
      bounds.length > 0 &&
      native === undefined &&
      !today.callSites.has(name) &&
      bounds.every((_bound, index) => !guardChoices.get(name)?.has(index)) &&
      !hasRest(name)
    ) {
      const innerConverters = addCheckedFunction(name, bounds);
      const domains = bounds
        .map((bound) => getArgumentDomain(bound.set, isSkippable))
        .join(" \\X ");
      const table = getConvertedTable(bounds[0].set, innerConverters[0], isSkippable);
      const key = getDomainsKey(bounds);
      const converting = convertingCalls.get(key);
      if (converting !== undefined) {
        const check = define(
          "Check",
          (operatorName) =>
            `${operatorName}(a) == AssumedOf(a[1].s, ${getBinding(name)}, a[1].args, ${getReturns(name)})`,
        );
        const calls = defineTable(domains, `ApplyTo(${check}, <<${converting}[v].converted>>)`);
        exportTables.addReader(converting, "call", calls);
        return calls;
      }
      const converted = innerConverters.map((converter, index) =>
        index === 0 ? "e1 == a[1]" : `e${index + 1} == ${converter}(e${index}.s, a[${index + 1}])`,
      );
      const args = `<<${bounds.map((_bound, index) => `e${index + 1}.v`).join(", ")}>>`;
      const isShared = (domainCounts.get(key) ?? 0) > 1;
      const check = define(
        "Check",
        (operatorName) =>
          `${operatorName}(a) ==\n  LET ${converted.join("\n      ")}\n  IN ${isShared ? `ConvertedAssumedOf([s |-> e${bounds.length}.s, args |-> ${args}], ${getBinding(name)}, ${getReturns(name)})` : `AssumedOf(e${bounds.length}.s, ${getBinding(name)}, ${args}, ${getReturns(name)})`}`,
      );
      const values =
        bounds.length === 1
          ? [`${table}[v]`]
          : bounds.map((_bound, index) => (index === 0 ? `${table}[v[1]]` : `v[${index + 1}]`));
      const calls = defineTable(domains, `ApplyTo(${check}, <<${values.join(", ")}>>)`);
      exportTables.addReader(table, "argument", calls);
      if (isShared) convertingCalls.set(key, calls);
      return calls;
    }
    const check = defineCheck(name, "AssumedOf", bounds);
    if (bounds.length === 0) return defineTable("{<<>>}", check(started, []));
    const sets = bounds.map((bound) => `(${printExpression(rewriteGuards(bound.set))})`);
    return defineTable(
      sets.join(" \\X "),
      check(started, sets.length === 1 ? ["v"] : sets.map((_value, index) => `v[${index + 1}]`)),
    );
  };
  const getSkipped = (name: string, bounds: Bound[]) => {
    if (unbuiltGroups.size === 0) return undefined;
    const parameters = exported.get(name)?.parameters ?? [];
    const arms = bounds.flatMap((bound, index) =>
      getBoundGroups(bound).map(
        (group) =>
          `~${group.isAnyBuilt} -> ${JSON.stringify(`${SKIPPED_EXPORT}${getShownName(name)}: ${index < parameters.length ? `its parameter ${parameters[index]} takes` : "its parameters take"} no value, as `)} \\o ${group.thrown}`,
      ),
    );
    return arms.length === 0 ? undefined : `(CASE ${arms.join(" [] ")} [] OTHER -> "")`;
  };
  for (const assumption of module.assumptions) {
    if (assumption.expression.kind === "Identifier") {
      const name = assumption.expression.name;
      const definition = definitions.get(name);
      const body = definition?.kind === "Operator" ? definition.body : undefined;
      const bounds = getBounds(name, body);
      const names = boundNames(bounds);
      defined.add(name);
      if (!isCallCheck(body) || bounds.some((bound) => bound.pattern.kind !== "Name")) {
        const check = defineCheck(
          name,
          isCallCheck(body) ? (today.unsettled.has(name) ? "SettledOf" : "ReturnsOf") : "HoldsOf",
          bounds,
        );
        const holds = quantify(bounds, check(started, names));
        const skipped = getSkipped(name, bounds);
        defineAssumed(
          name,
          skipped === undefined
            ? holds
            : `IF ${skipped} # "" THEN PrintT(${skipped}) ELSE ${holds}`,
        );
        if (isStateless) {
          const later = quantify(bounds, check(variable, names));
          steps.push(
            `${name} == ${skipped === undefined ? later : `${skipped} # "" \\/ ${later}`}`,
          );
          laterInvariants.push(name);
        }
        continue;
      }
      const isSkippable = !today.components.has(name);
      const calls = defineCalls(name, bounds, isSkippable);
      const skipped = isSkippable ? getSkipped(name, bounds) : undefined;
      callTables.set(name, calls);
      const exportIndex = today.exportIndexes.get(name);
      if (exportIndex !== undefined) exportTables.set(calls, exportIndex);
      const faults = isStrict
        ? "t"
        : `{v \\in t : IsFault(${calls}[v].thrown[1], ${getDocumented(name)})}`;
      const shownName = getShownName(name);
      const shownArguments = bounds.length === 1 ? "<<v>>" : "v";
      const returns = today.returns.get(name);
      const isAwaited = today.awaited.has(name);
      const thrownVerb = isAwaited ? "rejects" : "throws";
      const strayed =
        returns === undefined
          ? ""
          : `\n     ELSE IF r # {} THEN LET m == ${JSON.stringify(`${shownName} ${isAwaited ? "resolves to" : "returns"} `)} \\o ${calls}[CHOOSE v \\in r : TRUE].returned \\o ${JSON.stringify(`, outside its declared return type ${returns.written}`)}\n                         IN <<m, FALSE, <<>>, m>>`;
      const outcome = define(
        "Thrown",
        (operatorName) =>
          `${operatorName} ==\n  ${skipped === undefined ? "" : `IF ${skipped} # "" THEN <<>> ELSE `}LET t == {v \\in DOMAIN ${calls} : ${!isStrict && today.components.has(name) ? `~IsMountable(${calls}[v].thrown)` : `${calls}[v].thrown # <<>>`}}\n      f == ${faults}${returns === undefined ? "" : `\n      r == {v \\in DOMAIN ${calls} : ${calls}[v].returned # ""}`}\n  IN IF f # {} THEN LET v == CHOOSE v \\in f : TRUE\n                        m == ${isStrict ? "CheckText" : "OutcomeText"}(${calls}[v].thrown[1])\n                    IN <<m, TRUE, ${shownArguments}, ${JSON.stringify(`${shownName} ${thrownVerb}: `)} \\o m>>\n     ELSE IF t # {} THEN LET m == OutcomeText(${calls}[CHOOSE v \\in t : TRUE].thrown[1])\n                         IN <<m, FALSE, <<>>, ${JSON.stringify(`${shownName} ${thrownVerb} (not a violation): `)} \\o m>>${strayed}\n     ELSE <<>>`,
      );
      const changed = `(${skipped === undefined ? "" : `${skipped} = "" /\\ `}\\E v \\in DOMAIN ${calls} : ${calls}[v].changed)`;
      const declared = exported.get(name)?.node;
      const location =
        declared === undefined
          ? ""
          : `, at |-> ${JSON.stringify(`${declared.getSourceFile().fileName}:${declared.getSourceFile().getLineAndCharacterOfPosition(declared.getStart()).line + 1}`)}`;
      const printed = `${skipped === undefined ? "" : `IF ${skipped} # "" THEN PrintT(${skipped}) ELSE `}IF ${outcome} = <<>> THEN TRUE ELSE IF ${outcome}[2] THEN PrintT(${outcome}[4]) /\\ PrintT([function |-> ${JSON.stringify(shownName)}, arguments |-> ${outcome}[3]${location}]) ELSE PrintT(${outcome}[4])`;
      if (isStateless) {
        changes.push(changed);
        checkSteps.push(
          defineCheckStep(name, isStrict ? "CheckStepOf" : "FaultStepOf", bounds, isSkippable),
        );
      }
      defineAssumed(
        name,
        isStateless || today.components.has(name) || today.hooks.has(name)
          ? printed
          : `IF ${changed} THEN ChangedStop(${getBinding(name)}) ELSE ${printed}`,
      );
      exportTables.reports.push({ outcome, assumption: assumedNames.get(name) ?? name });
    }
  }
  const returned =
    exportTables.reports.length === 0
      ? undefined
      : define(
          "Returned",
          (operatorName) =>
            `${operatorName} ==\n  LET ts == <<${exportTables.reports.map((report) => report.outcome).join(", ")}>>\n      IsFailed(i) == ts[i] # <<>> /\\ ts[i][2]\n  IN IF \\A i \\in DOMAIN ts : ~IsFailed(i) THEN TRUE\n  ELSE Assert(FALSE, ts[CHOOSE i \\in DOMAIN ts : IsFailed(i) /\\ \\A j \\in 1..(i - 1) : ~IsFailed(j)][1])`,
        );
  const shownNames = today.variables.map((innerVariable) => innerVariable.name);
  const beforeNames =
    lowered === undefined && today.prevConstBindings.length > 0
      ? [...shownNames, ...today.prevConstBindings]
      : shownNames;
  const defineStepCheck = (name: string) => {
    entries.add(name);
    defined.add(name);
    const arity = exported.get(name)?.parameters.length;
    const operator = define("StepCheck", (operatorName) =>
      arity === 0
        ? `${operatorName}(a) == HoldsOf(${getState("a[2]")}, ${getUnitsOf(name)}, <<>>)`
        : `${operatorName}(a) ==\n  LET before == ${lowered === undefined ? `BeforeOf(a[2], a[1], <<${beforeNames.map(getBinding).join(", ")}>>)` : `MaterializeValue(ModelState(a[2]), LObj(<<${shownNames.map(getUnitsOf).join(", ")}>>, <<${shownNames.map((shownName) => `a[1].${shownName}`).join(", ")}>>))`}\n  IN HoldsOf(before.s, ${getUnitsOf(name)}, <<before.v>>)`,
    );
    const nativeOperator = arity === 0 || arity === 1 ? native?.getOperator(name) : undefined;
    const checked =
      nativeOperator === undefined
        ? operator
        : define(
            "NativeStepCheck",
            (operatorName) =>
              `${operatorName}(a) ==\n  LET n == ${nativeOperator}(a[2], FALSE${arity === 0 ? "" : `, LObj(<<${shownNames.map(getUnitsOf).join(", ")}>>, <<${shownNames.map((shownName) => `a[1].${shownName}`).join(", ")}>>)`}) IN\n  IF n.type = "bail" THEN ${operator}(a) ELSE n.v = True`,
          );
    return `ApplyTo(${checked}, <<${variable}, ${variable}'>>)`;
  };
  for (const name of config.actionConstraints) {
    steps.push(`${name} == ${defineStepCheck(name)}`);
  }
  let generatedViewName: string | undefined;
  if (config.view !== undefined) {
    const viewName = config.view;
    entries.add(viewName);
    defined.add(viewName);
    const viewOp = define("ViewOf", (operatorName) =>
      useViewSymmetry
        ? `${operatorName}(m) ==\n  LET r == Completed(CheckCall(${getState("m")}, ${getUnitsOf(viewName)}, <<>>))\n  IN CanonicalSymmetry(ShownSym(r.s, Val(r), 0), SymmetricSets)`
        : `${operatorName}(m) ==\n  LET r == Completed(CheckCall(${getState("m")}, ${getUnitsOf(viewName)}, <<>>))\n  IN Shown(r.s, Val(r), 0)`,
    );
    steps.push(`${viewName} == ApplyTo(${viewOp}, ${variable})`);
  } else if (useHeapSymmetry) {
    generatedViewName = getFreeName("TsSymmetricView");
    const symHeapOp = define(
      "SymHeapView",
      (operatorName) =>
        `${operatorName}(m) == CanonicalSymHeap(m, InitialState, SymmetricHeapSets)`,
    );
    steps.push(`${generatedViewName} == ApplyTo(${symHeapOp}, ${variable})`);
  }
  for (const name of config.properties) {
    const definition = definitions.get(name);
    const tags = exported.get(name)?.tags;
    const body = definition?.kind === "Operator" ? definition.body : undefined;
    if (tags === undefined) {
      throw new TlaTypeScriptError(`tla-ts can't find the function of the property ${name}`);
    }
    const refinement = refinementsByName.get(name);
    if (refinement !== undefined) {
      entries.add(name);
      defined.add(name);
      const mapOp = define(
        "RefinementMap",
        (operatorName) =>
          `${operatorName}(m) == RefinementValue(${JSON.stringify(`${operatorName}:${refinement.fingerprint.slice(0, 12)}`)}, m,\n  LET r == Completed(CheckCall(${getState("m")}, ${getUnitsOf(name)}, <<>>))\n      mapped == Shown(r.s, Val(r), 0)\n  IN ${refinement.variables.map((v) => `IF ${JSON.stringify(v)} \\notin DOMAIN mapped THEN Assert(FALSE, ${JSON.stringify(`@refines function ${getShownName(name)} must return an object with field ${v}`)}) ELSE `).join("")}mapped)`,
      );
      const stateOp = getFreeName(`RefinementState${refinement.index + 1}`);
      const instanceOp = getFreeName(`RefinementInstance${refinement.index + 1}`);
      const substitutions = refinement.variables.map((v) => `${v} <- ${stateOp}.${v}`).join(", ");
      const abstractVars = `<<${refinement.variables.map((v) => `${stateOp}.${v}`).join(", ")}>>`;
      steps.push(
        `${stateOp} == ApplyTo(${mapOp}, ${variable})`,
        `${instanceOp} == INSTANCE ${refinement.moduleName} WITH ${substitutions}`,
        refinement.spec !== undefined
          ? `${name} == ${instanceOp}!${refinement.spec}`
          : `${name} == ${instanceOp}!${refinement.initName} /\\ [][${instanceOp}!${refinement.nextName}]_${abstractVars}`,
      );
      continue;
    }
    if (tags.has("always")) {
      steps.push(`${name} == [][${defineStepCheck(name)}]_vars`);
      continue;
    }
    const bounds = getBounds(name, body);
    const names = boundNames(bounds);
    const predicate = defineCheck(name, "HoldsOf", bounds)(variable, names);
    defined.add(name);
    if (tags.has("eventually")) steps.push(`${name} == ${quantify(bounds, `<>(${predicate})`)}`);
    else if (tags.has("alwaysEventually"))
      steps.push(`${name} == ${quantify(bounds, `[]<>(${predicate})`)}`);
    else if (tags.has("eventuallyAlways"))
      steps.push(`${name} == ${quantify(bounds, `<>[](${predicate})`)}`);
    else if (tags.has("leadsTo")) {
      const target = tags.get("leadsTo")?.split(/\s/)[0] ?? "";
      entries.add(target);
      const jsTla = define(
        "Target",
        (operatorName) =>
          `${operatorName}(a) ==\n  LET converted == ${getArguments(name, getState("a[1]"), (index) => `a[${index + 2}]`).replaceAll("\n", "\n      ")}\n  IN HoldsOf(converted.s, ${getUnitsOf(target)}, converted.args)`,
      );
      const targetCall = getNativeCall(target, "a[1]", (index) => `a[${index + 2}]`, name);
      const operator =
        targetCall === undefined
          ? jsTla
          : define(
              "NativeTarget",
              (operatorName) =>
                `${operatorName}(a) ==\n  LET n == ${targetCall} IN\n  IF n.type = "bail" THEN ${jsTla}(a) ELSE n.v = True`,
            );
      steps.push(
        `${name} == ${quantify(bounds, `(${predicate}) ~> ApplyTo(${operator}, <<${variable}${names.map((bound) => `, ${bound}`).join("")}>>)`)}`,
      );
    } else {
      throw new TlaTypeScriptError(`tla-ts can't check the property ${name} on JS.tla yet`);
    }
  }
  for (const start of starts) entries.add(start.name);
  const choose = choices.map((choice, index) => ({
    ...choice,
    bound: `v${index + 1}`,
    converter: getConverter(choice.domain).name,
    lowered: getConverter(choice.domain).lowered,
    set: printExpression(rewriteGuards(choice.domain)),
  }));
  const settle =
    "ModelSettle(r) == LET t == SettleJobs(r.s) IN IF IsAbrupt(t) THEN t ELSE [t EXCEPT !.c = r.c]";
  const isChoiceLowered = !useTlcSymmetry && choose.every((choice) => choice.lowered !== undefined);
  const loweredInitialSteps = [
    `InitialModel(a) ==\n  LET s0 == ModelBase${choose
      .map((choice, index) =>
        isChoiceLowered
          ? `\n      l${index + 1} == [v |-> ${choice.lowered}(a[${index + 2}])]`
          : `\n      c${index + 1} == ${choice.converter}(${index === 0 ? "s0" : `c${index}.s`}, a[${index + 2}])\n      l${index + 1} == LowerValue(c${index + 1}.s, c${index + 1}.v, 0)`,
      )
      .join(
        "",
      )}\n      m == ${choose.length === 0 ? "ModelInitial" : `[ModelInitial EXCEPT ${choose.map((choice, index) => `!.${choice.name} = l${index + 1}.v`).join(", ")}]`}\n  IN m`,
    `InitialHolds(m) ==\n  ${
      starts.length === 0
        ? "TRUE"
        : starts
            .map((start) => {
              const holds = `HoldsOf(ModelState(m), ${getUnitsOf(start.name)}, <<>>)`;
              const operator = native?.getExpressionOperator(start.condition, []);
              return operator === undefined
                ? holds
                : `(LET n == ${operator}(m, FALSE) IN IF n.type # "bail" /\\ n.v \\in {True, False} THEN n.v = False ELSE ${holds})`;
            })
            .join(" /\\ ")
    }`,
    `InitialStates(s) ==\n  {m \\in {ApplyTo(InitialModel, <<s${choose.map((choice) => `, ${choice.bound}`).join("")}>>) : ${choose.length === 0 ? "x \\in {0}" : choose.map((choice) => `${choice.bound} \\in ${choice.set}`).join(", ")}} : ApplyTo(InitialHolds, m)}`,
  ];
  const initialSteps = [
    `InitialChoice(a) ==\n  LET s0 == a[1]${choose
      .map(
        (choice, index) =>
          `\n      c${index + 1} == ${choice.converter}(${index === 0 ? "s0" : `c${index}.s`}, a[${index + 2}])`,
      )
      .join("")}${
      choose.length === 0
        ? "\n      s == ModelLoad(s0)"
        : `\n      choiceList == NewArray(c${choose.length}.s, <<${choose.map((_value, index) => `c${index + 1}.v`).join(", ")}>>)\n      g == Completed(CreateDataPropertyOrThrow(choiceList.s, Intrinsic(choiceList.s, "GlobalObject"), Str(${getUnitsOf(INITIAL)}), choiceList.v))\n      s == ModelLoad(g.s)`
    }\n  IN IF IsExiting(s) THEN IF s.exitCode # 0 THEN ExitCodeStop(s) ELSE {}\n     ELSE {StepEnd(s)}`,
    `InitialStates(s) ==\n  UNION {ApplyTo(InitialChoice, <<s${choose.map((choice) => `, ${choice.bound}`).join("")}>>) : ${choose.length === 0 ? "x \\in {0}" : choose.map((choice) => `${choice.bound} \\in ${choice.set}`).join(", ")}}`,
    // The initial states are a constant, which TLC and tla-ts evaluate once, as they start.
    "InitialSet == ApplyTo(InitialStates, InitialState)",
    `Init == ${variable} \\in InitialSet${idleInit}`,
  ];
  const mounts = [...today.components].map((name) => {
    const definition = definitions.get(name);
    const bounds = getBounds(name, definition?.kind === "Operator" ? definition.body : undefined);
    addCheckedFunction(name, bounds);
    const shownName = bindings.get(name) ?? name;
    const outcome = isStrict ? "CheckText" : "OutcomeText";
    const mount = define(
      "Mount",
      (operatorName) =>
        `${operatorName}(a) ==\n  LET converted == ${getArguments(name, "StepStart(a[1])", (index) => `a[${index + 2}]`).replaceAll("\n", "\n      ")}\n      r == MountCall(converted.s, ${getBinding(name)}, converted.args)\n  IN IF r.c.type # "throw" THEN {StepEnd(r.s)}\n     ELSE IF ${isStrict ? "TRUE" : `IsFault(r, ${getDocumented(name)}) \\/ IsReactError(r)`} THEN IF PrintT(${JSON.stringify(`${shownName} throws: `)} \\o ${outcome}(r)) THEN Assert(FALSE, ${outcome}(r)) ELSE {}\n     ELSE IF PrintT(${JSON.stringify(`${shownName} throws (not a violation): `)} \\o ${outcome}(r)) THEN {} ELSE {}`,
    );
    const calls = callTables.get(name);
    return bounds.length === 0
      ? `(IF ${isStrict ? `${calls}[<<>>].thrown = <<>>` : `IsMountable(${calls}[<<>>].thrown)`} THEN UNION {ApplyTo(${mount}, <<s>>) : s \\in InitialSet} ELSE {})`
      : `(UNION {ApplyTo(${mount}, <<s, v>>) : s \\in InitialSet, v \\in {x \\in DOMAIN ${calls} : ${isStrict ? `${calls}[x].thrown = <<>>` : `IsMountable(${calls}[x].thrown)`}}})`;
  });
  if (isMounting) {
    const events = define(
      "Events",
      (operatorName) =>
        `${operatorName}(m) == LET r == Completed(ModelCall(m, ${getUnitsOf(DRIVER.events)}, <<>>)) IN Range(Shown(r.s, Val(r), 0))`,
    );
    const fire = define(
      "Fire",
      (operatorName) =>
        `${operatorName}(a) ==\n  LET r == NotExited(DriverCall(StepStart(a[1]), ${getUnitsOf(DRIVER.fire)}, <<Str(StringUnits(a[2])), Str(StringUnits(a[3])), Str(StringUnits(a[4]))>>)) IN\n  IF r.c.type = "throw" THEN Assert(FALSE, EventText(a, r))\n  ELSE IF r.s.written THEN {StepEnd(r.s)} ELSE {}`,
    );
    const targets = define(
      "Targets",
      (operatorName) =>
        `${operatorName}(kind) == {x[2] : x \\in {y \\in ApplyTo(${events}, ${variable}) : y[1] = kind}}`,
    );
    const values = define(
      "Values",
      (operatorName) =>
        `${operatorName}(target) == {x[3] : x \\in {y \\in ApplyTo(${events}, ${variable}) : y[1] = "change" /\\ y[2] = target}}`,
    );
    const fired = ["click", "change", "submit"].map((kind) => {
      const name = getFreeName(kind);
      steps.push(
        `${name}(target${kind === "change" ? ", value" : ""}) == ${variable}' \\in ApplyTo(${fire}, <<${variable}, ${JSON.stringify(kind)}, target, ${kind === "change" ? "value" : '""'}>>)`,
      );
      return `\\E target \\in ${targets}(${JSON.stringify(kind)})${kind === "change" ? ` : \\E value \\in ${values}(target) : ${name}(target, value)` : ` : ${name}(target)`}`;
    });
    for (const definition of parseModule(
      `---- MODULE Fired ----\n${fired.map((body, index) => `Fired${index} == ${body}`).join("\n")}\n====`,
    ).definitions) {
      if (definition.kind === "Operator") checkSteps.push(definition.body);
    }
  }
  if (options.isService === true) {
    const complete = getFreeName("CompleteRequest");
    steps.push(
      IO_CALLS,
      ...serviceActions,
      `${complete} == \\E i \\in 1..Len(ApplyTo(IoLabels, ${variable})) : ${getServiceStep(`ApplyTo(IoComplete, <<${variable}, i>>)`, ["i"])}`,
    );
    checkSteps.push({ kind: "Identifier", name: complete, location: module.location });
  }
  const startConditions = [
    ...changes,
    ...config.invariants
      .filter((name) => !checkStepNames.has(name))
      .map((name) => `~${assumedNames.get(name) ?? name}`),
  ];
  const hasModelStepStart = steps.some((step) => step.startsWith("ModelStepStart =="));
  const resolvedInitialSteps =
    choose.length === 0 && lowered === undefined && hasModelStepStart
      ? ["InitialSet == {ModelStartState}", `Init == ${variable} \\in InitialSet${idleInit}`]
      : initialSteps;
  steps.push(
    ...(isStateless
      ? [
          `Init == ${variable} \\in ${startConditions.length === 0 ? "{}" : `IF ${startConditions.join(" \\/ ")} THEN {${started}} ELSE {}`}${idleInit}`,
          "ModuleRuns == ModelStartState.objs.size > 0",
          "ASSUME ModuleRuns",
        ]
      : lowered !== undefined
        ? [...loweredInitialSteps, ...initialSteps.slice(2)]
        : isMounting
          ? [
              ...resolvedInitialSteps.slice(0, -1),
              `Init == ${variable} \\in ${mounts.join(" \\cup ")}`,
            ]
          : resolvedInitialSteps),
  );
  if (next?.kind === "Operator" && rewrittenNext !== undefined) {
    steps.push(
      printDefinition({
        ...next,
        body:
          checkSteps.length === 0
            ? rewrittenNext
            : {
                kind: "Or",
                operands: [rewrittenNext, ...checkSteps],
                isBulleted: true,
                location: module.location,
              },
      }),
    );
  }
  const spec = definitions.get("Spec");
  if (spec?.kind === "Operator") {
    steps.push(printDefinition({ ...spec, body: rewriteGuards(spec.body) }));
  }
  const fields = [
    ...(isMounting
      ? [
          { name: "event", value: "view[1]" },
          { name: "dom", value: "view[2]" },
        ]
      : []),
    ...today.variables.map((innerVariable) => {
      const name = bindings.get(innerVariable.name) ?? innerVariable.name;
      return { name, value: `ShownBinding(s, ${getUnitsOf(name)})` };
    }),
    ...(options.isService === true
      ? [
          { name: "openRequests", value: "IoLabels(s)" },
          { name: "running", value: `${calls}.running` },
          {
            name: "returned",
            value: `[i \\in DOMAIN ${calls}.returned |-> ${calls}.returned[i].call \\o " " \\o ${calls}.returned[i].result]`,
          },
        ]
      : []),
  ];
  const isSpelled = fields.every((field) => /^\w*[A-Za-z]\w*$/.test(field.name));
  const alias = define(
    "Shown",
    (name) =>
      `${name}(m) == LET s == ${getState("m")}${isMounting ? `\n      r == Completed(ModelCall(s, ${getUnitsOf(DRIVER.view)}, <<>>))\n      view == Shown(r.s, Val(r), 0)\n ` : ""} IN ${
        fields.length === 0
          ? "[heap |-> s.objs.size]"
          : isSpelled
            ? `[${fields.map((field) => `${field.name} |-> ${field.value}`).join(", ")}]`
            : fields
                .map((field) => `(${JSON.stringify(field.name)} :> ${field.value})`)
                .join(" @@ ")
      }`,
  );
  const declarations = file.statements.flatMap((statement) =>
    ts.isVariableStatement(statement) ? statement.declarationList.declarations : [],
  );
  const exports = file.statements.flatMap((statement) =>
    isModule
      ? []
      : ts.isExportDeclaration(statement) && statement.moduleSpecifier === undefined
        ? [
            {
              start: statement.getStart(),
              end: statement.getEnd(),
              text: getStrippedText(statement).replace(/\S/g, " "),
            },
          ]
        : ts.canHaveModifiers(statement)
          ? (ts.getModifiers(statement) ?? []).flatMap((modifier) =>
              modifier.kind === ts.SyntaxKind.ExportKeyword &&
              getStrippedText(modifier) === "export"
                ? [
                    {
                      start: modifier.getStart(),
                      end: modifier.getEnd(),
                      text: modifier.getText().replace(/\S/g, " "),
                    },
                  ]
                : [],
            )
          : [],
  );
  const replaced = (lowered === undefined ? choose : [])
    .map((choice, index) => {
      const declaration = declarations.find(
        (candidate) =>
          ts.isIdentifier(candidate.name) &&
          candidate.name.text === (bindings.get(choice.name) ?? choice.name) &&
          candidate.initializer === undefined,
      );
      if (declaration === undefined) {
        throw new TlaTypeScriptError(`tla-ts can't find the declaration of ${choice.name}`);
      }
      return {
        start: declaration.getStart(),
        end: declaration.end,
        text: `${bindings.get(choice.name) ?? choice.name} = globalThis.${INITIAL}?.[${index}]`,
      };
    })
    .concat(exports)
    .concat(
      starts.map((start) => ({
        start: start.statement.getStart(),
        end: start.statement.getEnd(),
        text: `const ${start.name} = () => !(${getStrippedText(start.condition)});`,
      })),
    )
    .sort((left, right) => right.start - left.start)
    .reduce(
      (changed, change) => changed.slice(0, change.start) + change.text + changed.slice(change.end),
      stripped,
    );
  const augmented = [
    replaced,
    ...appended,
    ...(choose.length === 0 || lowered !== undefined ? [] : [`delete globalThis.${INITIAL};`]),
    "",
  ].join("\n");
  const endlessEvents = getFreeName("EndlessEvents");
  if (isMounting) {
    steps.push(
      `${endlessEvents} == TLCGet("level") <= ${MOST_EVENTS + 1} \\/ Assert(FALSE, ${JSON.stringify(`tla-ts can't tell whether the states of a mounted React component end: the check stopped after every state within ${MOST_EVENTS} events`)})`,
    );
  }
  if (today.endlessCount !== undefined) {
    steps.push(
      `EndlessCount == TLCGet("level") <= ${ENDLESS_STEPS + 1} \\/ Assert(FALSE, ${JSON.stringify(`tla-ts can't check a model whose states never end: an action counts ${today.endlessCount} on at each step, and the check stopped after every state within ${ENDLESS_STEPS} steps`)})`,
    );
  }
  const refinementConstants = [...new Set(preparedRefinements.flatMap((ref) => ref.constants))];
  const getModelSteps = () => {
    const modelHeader = [
      `CONSTANTS ${["TsNull", "TsUndefined", ...refinementConstants].join(", ")}`,
      ...(options.isService === true
        ? [`VARIABLES ${variable}, ${calls}`, `vars == <<${variable}, ${calls}>>`]
        : [`VARIABLE ${variable}`, `vars == <<${variable}>>`]),
      "CanonicalState(s) == CanonicalStateOf(s, InitialState, HostFileIds)",
      settle,
      isModule
        ? `ModelContext(s) == ModuleContext(ModuleAt(s, s.moduleIds[<<s.realmId, HostEntryFile>>]).env)`
        : isCommonJs
          ? `ModelContext(s) ==\n  LET f == Val(Get(s, Val(Get(s, s.required[HostEntryFile].module, Str(${getUnitsOf("exports")}))), Str(${getUnitsOf(commonJsExported)}))) IN\n  IF ~IsObject(f) \\/ O(s, f).class # "function" THEN Assert(FALSE, ${JSON.stringify(`tla-ts can't find the module's scope, where module.exports.${commonJsExported} holds no function of it`)})\n  ELSE ModuleContext(O(s, f).slots.env)`
          : "ModelContext(s) == ScriptContext(s)",
      `RenderedComponents == {${[...today.components].map(getBinding).join(", ")}}`,
      `RenderedHooks == {${[...today.hooks].map(getBinding).join(", ")}}`,
    ];
    const modelLoad = [
      ...(options.isService === true
        ? [IO_LOAD, "ModelLoad(s) == IoLoad(s)"]
        : ["ModelLoad(s) == Completed(ApplyTo(RunProgram, s)).s"]),
      `ModelStart(s) ==\n  LET started == ModelLoad(s) IN\n  IF IsExiting(started) THEN Assert(FALSE, "tla-ts can't check a model that calls process.exit as it loads") ELSE started`,
    ];
    const modelStartState =
      isStateless ||
      hasModelStepStart ||
      lowered !== undefined ||
      steps.some((step) => step.includes("ModelStartState"))
        ? [
            lowered === undefined
              ? "ModelStartState == ApplyTo(StartState, InitialState)"
              : "ModelStartState == ModelRun",
          ]
        : [];
    const modelTail = [
      ...(options.isService === true
        ? [
            `IoStops(e) == ${isStrict ? "TRUE" : "IsFault(e, {})"}`,
            `IoNames == <<${today.started.map((name) => JSON.stringify(getShownName(name))).join(", ")}>>`,
            IO_STEPS,
          ]
        : []),
      ...steps,
      `ModelAlias == ApplyTo(${alias}, ${variable})`,
    ];
    const loweredTail =
      lowered === undefined
        ? [
            ...(useViewSymmetry ? getSymmetricDefinitions(symmetric, true) : []),
            ...(useHeapSymmetry ? getHeapSymmetricDefinitions(symmetric) : []),
            "StepEnd(s) == ClockStepEnd(CanonicalState([s EXCEPT !.written = FALSE, !.writeMark = [objects |-> 0, environments |-> 0]]))",
            "StartState(s) == StepEnd(ModelStart(s))",
          ]
        : [
            ...getSymmetricDefinitions(symmetric, useViewSymmetry),
            ...getLoweredSteps(lowered, "").slice(1),
            "LowerConverted(c) == LowerValue(c.s, c.v, 0).v",
            ...(native?.definitions ?? []),
          ];
    const roots = [
      "ModelCallBuiltin",
      "SetToSeq",
      ...modelHeader,
      ...modelLoad,
      ...loweredTail,
      ...modelStartState,
      ...modelTail,
      ...assumptions,
    ];
    const [filteredModel, filteredLowered, filteredStepOf] =
      lowered === undefined
        ? (() => {
            const [keptModel, keptStepOf] = filterStaticBlocks(
              [MODEL_BLOCKS, STEP_OF_BLOCKS],
              roots,
            );
            return [keptModel, "", keptStepOf];
          })()
        : filterStaticBlocks([MODEL_BLOCKS, LOWERED_BLOCKS, STEP_OF_BLOCKS], roots);
    return [
      ...modelHeader,
      filteredModel,
      ...modelLoad,
      ...(lowered === undefined
        ? loweredTail
        : [
            ...getSymmetricDefinitions(symmetric, useViewSymmetry),
            ...getLoweredSteps(lowered, filteredLowered),
            "LowerConverted(c) == LowerValue(c.s, c.v, 0).v",
            ...(native?.definitions ?? []),
          ]),
      ...modelStartState,
      filteredStepOf,
      ...modelTail,
    ].join("\n");
  };
  const assumptions = [
    ...module.assumptions.flatMap((assumption) =>
      assumption.expression.kind === "Identifier"
        ? [`ASSUME ${assumedNames.get(assumption.expression.name) ?? assumption.expression.name}`]
        : [],
    ),
    ...(returned === undefined ? [] : [`ASSUME ${returned}`]),
    ...(isStateless
      ? config.invariants
          .filter((name) => checkStepNames.has(name))
          .map((name) => `ASSUME ${assumedNames.get(name) ?? name}`)
      : []),
  ];
  const finish = (compiled: JsTlaSpec): JsTlaModel => {
    const configLines = [
      ...getModelConstants(compiled.config),
      config.specification === undefined
        ? "INIT Init\nNEXT Next"
        : `SPECIFICATION ${config.specification}`,
      ...[...config.invariants, ...laterInvariants]
        .filter((name) => !checkStepNames.has(name))
        .map((name) => `INVARIANT ${name}`),
      ...config.properties.map((name) => `PROPERTY ${name}`),
      ...config.constraints.map((name) => `CONSTRAINT ${name}`),
      ...config.actionConstraints.map((name) => `ACTION_CONSTRAINT ${name}`),
      ...(today.endlessCount === undefined ? [] : ["CONSTRAINT EndlessCount"]),
      ...(isMounting ? [`CONSTRAINT ${endlessEvents}`] : []),
      ...(config.view !== undefined
        ? [`VIEW ${config.view}`]
        : generatedViewName !== undefined
          ? [`VIEW ${generatedViewName}`]
          : []),
      ...[...new Set(preparedRefinements.flatMap((ref) => ref.extraConfigLines))],
      ...(useTlcSymmetry || useViewSymmetry
        ? symmetric.flatMap((values, set) =>
            values.map(
              (_value, index) =>
                `CONSTANT ${getSymmetricName(set, index)} = ${getSymmetricName(set, index)}`,
            ),
          )
        : []),
      ...(useTlcSymmetry ? ["SYMMETRY SymmetricPerms"] : []),
      ...(config.checkDeadlock && actions.length > 0 && !isMounting
        ? []
        : ["CHECK_DEADLOCK FALSE"]),
      "ALIAS ModelAlias",
      "",
    ];
    return {
      ...compiled,
      config: configLines.join("\n"),
      preparedModules: [
        ...compiled.preparedModules,
        ...["ESCanonical", ...(lowered === undefined ? [] : ["ESNative"])].flatMap(
          (name) => runtime.getExtension(name) ?? [],
        ),
      ],
      loadModule: (name) => {
        if (name === "ESCanonical") return CANONICAL_MODULE;
        if (name === "ESNative" && lowered !== undefined) return NATIVE_MODULE;
        for (const ref of preparedRefinements) {
          const loaded = ref.loadModule(name);
          if (loaded !== undefined) return loaded;
        }
        return compiled.loadModule(name);
      },
      isScript: false,
      learnKeys: (keys) => finish(compiled.learnKeys(keys)),
      answerHost: compiled.answerHost,
      notes,
      exportCounts: today.exportCounts,
      frame: `${today.text}\n${today.config}`,
      exportTables,
      shownNames: new Map(
        [...config.invariants, ...config.properties].map((name) => [name, getShownName(name)]),
      ),
      stateVariables: today.variables.map((v) => v.name),
      hasView: config.view !== undefined,
      isLowered: lowered !== undefined,
      serviceVariables: options.isService === true ? { heap: variable, calls } : undefined,
      entryCache: preparedRefinements.length === 0 ? compiled.entryCache : undefined,
    };
  };
  return {
    isScript: false,
    code: isDriven ? `${DRIVER_IMPORT}${augmented}` : augmented,
    isModule: isModule || isCommonJs,
    isStrict: !isDriven && !isModule && !isCommonJs,
    entries,
    reads: lowered === undefined ? CANONICAL_MODULE : `${CANONICAL_MODULE}\n${NATIVE_MODULE}`,
    domTables: isDriven ? getDomTablesFromText(getDomDeclarationText(options.library)) : undefined,
    refinementKey:
      preparedRefinements.length === 0
        ? undefined
        : preparedRefinements.map((ref) => ref.fingerprint).join("|"),
    getSteps: getModelSteps,
    extensions: lowered === undefined ? ["ESCanonical"] : ["ESCanonical", "ESNative"],
    assumptions,
    finish,
  };
};

const getModelConstants = (config: string) => [
  ...config
    .trimEnd()
    .split("\n")
    .filter((line) => !/^(INIT|NEXT) /.test(line))
    .map((line) =>
      line === "CONSTANT CallBuiltin <- ProgramCallBuiltin"
        ? "CONSTANT CallBuiltin <- ModelCallBuiltin"
        : line,
    ),
  "CONSTANTS TsNull = Null TsUndefined = Undefined",
];

export const compileModelToJsTla = (
  source: string,
  fileName: string,
  runtime: JsTlaRuntime,
  options: ModelOptions = {},
): JsTlaModel | JsTlaScript => {
  const system = options.system ?? getHostSystem();
  const plan = planModel(source, fileName, runtime, { ...options, system });
  if (plan.isScript) return plan;
  return plan.finish(
    compileToJsTla(plan.code, fileName, runtime, {
      isModule: plan.isModule,
      releaseParsedFiles: options.releaseParsedFiles,
      model: {
        steps: plan.getSteps(),
        entries: [...plan.entries],
        hasProcess: true,
        isStrict: plan.isStrict,
        isCompiled: true,
        reads: plan.reads,
        extensions: plan.extensions,
        assumptions: plan.assumptions,
        domTables: plan.domTables,
        refinementKey: plan.refinementKey,
        isService: options.isService,
      },
      system,
    }),
  );
};
