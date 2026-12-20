import { TlaError } from "../../errors";
import { CLOCK_STOP } from "./clock";
import { JSON_ERROR_DEFINITIONS } from "./json-errors";
import { REGEXP_DEFINITIONS, REGEXP_PATCHES } from "./regexp";
import { CHARACTERS, getUnitsOf } from "./units";
import {
  type DefinitionPatch,
  type GeneratedDefinition,
  getGeneratedDefinition,
  getPatchedDefinitions,
  type Library,
} from "./library";
import type { RuntimeRealm } from "./realm";
export { getHostLocale, getHostRealmFacts, getLocaleEntry, LOCALE_METHODS } from "./host-locale";
export { getHostCalendars, getHostDateFormat, getHostTimeZone } from "./host-intl-data";

const DEFINITIONS = [
  `SetO(s, v, o) == [s EXCEPT !.objs = HeapSet(@, v.id, o), !.written = @ \\/ v.id <= s.writeMark.objects]`,
  `SetE(s, e, env) == [s EXCEPT !.envs = HeapSet(@, e, env), !.written = @ \\/ e <= s.writeMark.environments]`,
  `CodeFunctionCreate(s, proto, code, isLexicalThis, env, priv) ==
  LET thisMode == IF isLexicalThis THEN "lexical" ELSE IF code.strict THEN "strict" ELSE "global"
      o == PutProp(MakeObject(proto, "function",
                              FunctionSlots(code.kind, <<>>, code, env, priv, thisMode, code.strict, code.sourceText, s.realmId)),
                   SV("length"), DataDesc(IntV(code.length), FALSE, FALSE, TRUE))
  IN Alloc(s, o)`,
  `OrdinaryCallEvaluateBody(s, f, ctx, args) == CallCode(s, f, ctx, args, O(s, f).slots.body.id)`,
  `RunGeneratorBody(s, gen) ==
  LET slots == O(s, gen).slots IN RunBody(s, [slots.ctx EXCEPT !.gen = gen], slots.body)`,
  `UpdateValueThen(isIncrement, isPostfix, r) ==
  IF IsAbrupt(r) THEN r ELSE
  IF Val(r).type # "reference" THEN ThrowError(r.s, "ReferenceError") ELSE
  LET old == GetValue(r.s, Val(r)) IN
  IF IsAbrupt(old) THEN old ELSE
  LET num == IF IsNumber(Val(old)) /\\ "host" \\notin DOMAIN Val(old) THEN old ELSE ToNumeric(old.s, Val(old)) IN
  IF IsAbrupt(num) THEN num ELSE
  LET v == Val(num)
      new == IF IsNumber(v)
             THEN Num(IF isIncrement THEN NumAdd(v.value, NumFromInt(1)) ELSE NumSub(v.value, NumFromInt(1)))
             ELSE BigInt(IF isIncrement THEN BigIntAdd(v.value, BigIntFromInt(1)) ELSE BigIntSub(v.value, BigIntFromInt(1)))
      p == PutValue(num.s, Val(r), new)
  IN IF IsAbrupt(p) THEN p ELSE Ok(p.s, IF isPostfix THEN v ELSE new)`,
  `IsDirectEval(r, f) == ~IsAbrupt(r) /\\ SameValue(f, Intrinsic(r.s, "eval"))`,
  `DirectEval(r, ctx, strict) ==
  IF Val(r) = <<>> THEN Ok(r.s, Undefined) ELSE PerformEval(r.s, ctx, Val(r)[1], strict, TRUE)`,
  `CalleeThen(r) ==
  IF IsAbrupt(r) THEN r ELSE
  LET f == GetValue(r.s, Val(r)) IN
  IF IsAbrupt(f) THEN f ELSE Ok(f.s, [f |-> Val(f), this |-> CallThisValue(f.s, Val(r))])`,
  `ArrayElementResult(array, key, r) ==
  IF IsAbrupt(r) THEN r ELSE CreateDataPropertyOrThrow(r.s, array, key, Val(r))`,
  `UnhandledRejection(s) ==
  LET rejected == {i \\in 1..s.objs.size :
                     LET o == HeapGet(s.objs, i) IN
                     o.class = "promise" /\\ o.slots.state = "rejected" /\\ ~o.slots.isHandled}
  IN IF rejected = {} THEN Ok(s, Undefined)
     ELSE Abrupt(s, Completion("throw", HeapGet(s.objs, CHOOSE i \\in rejected : \\A j \\in rejected : i <= j).slots.result,
                               [kind |-> "rejection"]))`,
  `ThrowRejection(s, promise) ==
  ThrowValue(SetSlots(s, promise, [isHandled |-> TRUE]), Slots(s, promise).result)`,
  `RunTasks(s) ==
  LET ready == SelectSeq(s.tasks, LAMBDA task : IsReadyTask(s, task)) IN
  IF ready = <<>> THEN Ok(s, Undefined)
  ELSE IF \\E i \\in DOMAIN ready : ready[i].kind # ready[1].kind
  THEN IF \\A i \\in DOMAIN ready : ready[i].kind \\in {"timer", "unrefTimer"} THEN RunUnrefTasks(s, ready)
       ELSE IF \\E i \\in DOMAIN ready : ready[i].kind = "waiters"
       THEN Assert(FALSE, "tla-ts can't tell when Node runs the task that resolves a woken wait among its timers, immediates and messages")
       ELSE IF \\E i \\in DOMAIN ready : ready[i].kind = "message"
       THEN Assert(FALSE, "tla-ts can't tell when Node delivers a MessagePort's message among its timers and immediates")
       ELSE Assert(FALSE, "tla-ts can't tell whether Node runs a timer or an immediate first, which its clock decides")
  ELSE IF ready[1].kind = "unrefTimer" THEN RunUnrefTasks(s, ready)
  ELSE IF \\E i \\in DOMAIN ready : ready[1].kind = "message" /\\ ready[i].port # ready[1].port
  THEN Assert(FALSE, "tla-ts can't tell which of two MessagePorts Node delivers a message to first")
  ELSE RunFirstTask(s, FALSE)`,
  // Node fires an unref'd timer only while a ref'd task keeps it running, so tla-ts marks one that waits past another task.
  `RunUnrefTasks(s, ready) ==
  IF \\A i \\in DOMAIN ready : ready[i].kind = "unrefTimer"
  THEN IF \\A i \\in DOMAIN ready : ready[i].isFresh THEN Ok(s, Undefined)
       ELSE Assert(FALSE, "tla-ts can't tell whether Node fires the timer of AbortSignal.timeout before it exits, which its clock decides")
  ELSE IF \\E i \\in DOMAIN ready : ready[i].kind = "unrefTimer" /\\ ready[i].isLate
  THEN Assert(FALSE, "tla-ts can't tell when Node fires the timer of AbortSignal.timeout among other tasks, which its clock decides")
  ELSE RunFirstTask(s, TRUE)`,
  `RunFirstTask(s, isStale) ==
  LET first == CHOOSE i \\in DOMAIN s.tasks : IsReadyTask(s, s.tasks[i]) /\\ \\A j \\in 1..(i - 1) : ~IsReadyTask(s, s.tasks[j])
      task == s.tasks[first]
      rest == SubSeq(s.tasks, 1, first - 1) \\o SubSeq(s.tasks, first + 1, Len(s.tasks))
      r == RunTask([s EXCEPT !.tasks = IF isStale THEN StaleTasks(rest) ELSE rest, !.task = [kind |-> "timer"]], task)
  IN IF IsAbrupt(r) THEN r ELSE
  LET j == RunJobs([r.s EXCEPT !.task = s.task]) IN IF IsAbrupt(j) THEN j ELSE
  LET u == UnhandledRejection(j.s) IN IF IsAbrupt(u) THEN u ELSE RunTasks(u.s)`,
  `StaleTasks(tasks) == [i \\in DOMAIN tasks |-> IF tasks[i].kind = "unrefTimer" THEN [tasks[i] EXCEPT !.isFresh = FALSE] ELSE tasks[i]]`,
  // Whether Node would run a task: any but a message to a MessagePort that doesn't listen yet.
  `IsReadyTask(s, task) == task.kind # "message" \\/ PortField(s, task.port, SV("started")) = True`,
  `RunTask(s, task) ==
  IF task.kind = "waiters" THEN Ok(ResolveWaiters(s, task.waiters, SV("ok")), Undefined) ELSE
  LET r == IF task.kind # "message" THEN Call([s EXCEPT !.contextFrame = task.contextFrame], task.callback, task.this, task.args) ELSE
           LET target == Alloc(s, MakeObject(Null, "ordinary", [hostName |-> N("MessageEvent")]))
               event == StoppingProxy(target.s, target.v, N("MessageEvent"), <<[trap |-> SV("get"), method |-> "messageEventGet", data |-> task.data]>>)
           IN Call([event.s EXCEPT !.contextFrame = PortField(s, task.port, SV("contextFrame"))],
                   PortField(s, task.port, SV("onmessage")), task.port, <<Val(event)>>)
  IN [r EXCEPT !.s.contextFrame = s.contextFrame]`,
  // An error that JS.tla throws with V8's message, which, as V8's, is the error's own property.
  `ThrowMessage(s, kind, units) ==
  LET a == Alloc(s, MakeObject(Obj(s.realm[kind \\o "Prototype"]), "error", [data |-> Empty, engine |-> kind]))
      m == CreateMethodProperty(InstallStack(a.s, a.v), a.v, SV("message"), Str(units))
  IN ThrowValue(m.s, a.v)`,
  `DerivedReturnError(s) == ThrowMessage(s, "TypeError", N("Derived constructors may only return object or undefined"))`,
  `MessageValue(s, v) ==
  CASE IsObject(v) -> ObjectDisplay(s, v)
    [] v.type = "bigint" -> PrimitiveToUnits(v)
    [] OTHER -> MessageKey(s, v)`,
  `ClassSfiName(s, f) ==
  LET o == O(s, f) IN
  CASE o.class = "function" /\\ "naming" \\in DOMAIN o.slots.body -> o.slots.body.naming.sfi
    [] o.class = "builtin" /\\ o.slots.data # Empty -> IF IsRuntimeNamedClass(o.slots.data) THEN <<>> ELSE o.slots.initialName
    [] OTHER -> Empty`,
  `ClassCallError(s, f) ==
  CASE ClassSfiName(s, f) = Empty -> ThrowTypeError(s)
    [] ClassSfiName(s, f) = <<>> -> ThrowMessage(s, "TypeError", N("Class constructors cannot be invoked without 'new'"))
    [] OTHER -> ThrowMessage(s, "TypeError", N("Class constructor ") \\o ClassSfiName(s, f) \\o N(" cannot be invoked without 'new'"))`,
  `SuperConstructorText(s, func) ==
  CASE func = Null -> N("null")
    [] O(s, func).class = "function" /\\ "naming" \\in DOMAIN O(s, func).slots.body ->
         IF O(s, func).slots.body.naming.sfi = <<>> THEN N("null") ELSE O(s, func).slots.body.naming.sfi
    [] O(s, func).class = "builtin" -> IF O(s, func).slots.initialName = <<>> THEN N("null") ELSE O(s, func).slots.initialName
    [] OTHER -> ObjectDisplay(s, func)`,
  `NotSuperConstructorError(s, func, f) ==
  CASE SuperConstructorText(s, func) = Empty \\/ ClassSfiName(s, f) = Empty -> ThrowTypeError(s)
    [] ClassSfiName(s, f) = <<>> ->
         ThrowMessage(s, "TypeError", N("Super constructor ") \\o SuperConstructorText(s, func) \\o N(" of anonymous class is not a constructor"))
    [] OTHER ->
         ThrowMessage(s, "TypeError", N("Super constructor ") \\o SuperConstructorText(s, func) \\o N(" of ") \\o ClassSfiName(s, f) \\o N(" is not a constructor"))`,
  `ExtendsValueError(s, v) ==
  IF MessageValue(s, v) = Empty THEN ThrowTypeError(s)
  ELSE ThrowMessage(s, "TypeError", N("Class extends value ") \\o MessageValue(s, v) \\o N(" is not a constructor or null"))`,
  `ExtendsPrototypeError(s, p) ==
  IF MessageValue(s, p) = Empty THEN ThrowTypeError(s)
  ELSE ThrowMessage(s, "TypeError", N("Class extends value does not have valid prototype property ") \\o MessageValue(s, p))`,
  `InOperatorError(s, key, target) ==
  IF key = Empty \\/ MessageValue(s, target) = Empty THEN ThrowTypeError(s)
  ELSE ThrowMessage(s, "TypeError", N("Cannot use 'in' operator to search for '") \\o key \\o N("' in ") \\o MessageValue(s, target))`,
  `IteratorResultError(s, v) ==
  IF MessageValue(s, v) = Empty THEN ThrowTypeError(s)
  ELSE ThrowMessage(s, "TypeError", N("Iterator result ") \\o MessageValue(s, v) \\o N(" is not an object"))`,
  `IsPrivateField(s, p) ==
  \\E i \\in 1..s.objs.size :
    LET o == O(s, Obj(i)) IN
    \\/ \\E j \\in DOMAIN o.privs : o.privs[j].key.id = p.id /\\ o.privs[j].kind = "field"
    \\/ "fields" \\in DOMAIN o.slots /\\ \\E j \\in DOMAIN o.slots.fields : o.slots.fields[j].key.type = "private" /\\ o.slots.fields[j].key.id = p.id`,
  // A key as V8 writes it in a message, or Empty for one that V8 writes as its object.
  `MessageKey(s, k) ==
  CASE k.type = "symbol" -> SymbolDescriptiveString(s, k).value
    [] k.type \\in {"string", "number", "boolean", "undefined", "null"} /\\ ~IsClock(k) -> PrimitiveToUnits(k)
    [] k.type = "private" /\\ IsPrivateField(s, k) -> k.description
    [] OTHER -> Empty`,
  `ObjectDisplay(s, o) ==
  CASE O(s, o).class = "array" /\\ O(s, o).proto = Intrinsic(s, "ArrayPrototype") -> N("[object Array]")
    [] O(s, o).class = "ordinary" /\\ O(s, o).proto = Intrinsic(s, "ObjectPrototype") -> N("#<Object>")
    [] O(s, o).class = "ordinary" /\\ O(s, o).proto = Null -> N("[object Object]")
    [] OTHER -> Empty`,
  `NoneOnChain(s, p, k) ==
  p = Null \\/ (O(s, p).class \\in {"ordinary", "array", "immutableProto"} /\\ OrdinaryGetOwnProperty(O(s, p), k) = Absent /\\ NoneOnChain(s, O(s, p).proto, k))`,
  `SetFailure(s, o, k) ==
  IF ~IsObject(o) \\/ O(s, o).class \\notin {"ordinary", "array"} \\/ MessageKey(s, k) = Empty THEN ThrowTypeError(s)
  ELSE LET own == OrdinaryGetOwnProperty(O(s, o), k)
           display == ObjectDisplay(s, o)
       IN CASE own = Absent /\\ ~O(s, o).ext /\\ NoneOnChain(s, O(s, o).proto, k) ->
                 ThrowMessage(s, "TypeError", N("Cannot add property ") \\o MessageKey(s, k) \\o N(", object is not extensible"))
            [] own # Absent /\\ own.writable = False /\\ display # Empty ->
                 ThrowMessage(s, "TypeError", N("Cannot assign to read only property '") \\o MessageKey(s, k) \\o N("' of object '") \\o display \\o N("'"))
            [] own # Absent /\\ IsAccessorDescriptor(own) /\\ own.set = Undefined /\\ display # Empty ->
                 ThrowMessage(s, "TypeError", N("Cannot set property ") \\o MessageKey(s, k) \\o N(" of ") \\o display \\o N(" which has only a getter"))
            [] OTHER -> ThrowTypeError(s)`,
  `DefineFailure(s, o, k) ==
  IF ~IsObject(o) \\/ O(s, o).class # "ordinary" \\/ MessageKey(s, k) = Empty THEN ThrowTypeError(s)
  ELSE IF OrdinaryGetOwnProperty(O(s, o), k) = Absent
  THEN IF O(s, o).ext THEN ThrowTypeError(s) ELSE ThrowMessage(s, "TypeError", N("Cannot define property ") \\o MessageKey(s, k) \\o N(", object is not extensible"))
  ELSE ThrowMessage(s, "TypeError", N("Cannot redefine property: ") \\o MessageKey(s, k))`,
  // GetIterator of a value that V8 names by its text where it isn't iterable.
  `GetIteratorNamed(s, v, text) ==
  IF IsNullish(v) THEN ThrowMessage(s, "TypeError", text \\o N(" is not iterable"))
  ELSE LET f == GetValueProperty(s, v, SymIterator) IN
  IF IsAbrupt(f) THEN f
  ELSE IF ~IsCallable(f.s, Val(f)) THEN ThrowMessage(f.s, "TypeError", text \\o N(" is not iterable"))
  ELSE LET it == Call(f.s, Val(f), v, <<>>) IN
  IF IsAbrupt(it) THEN it
  ELSE IF ~IsObject(Val(it)) THEN ThrowMessage(it.s, "TypeError", N("Result of the Symbol.iterator method is not an object"))
  ELSE LET next == Get(it.s, Val(it), SV("next")) IN
       IF IsAbrupt(next) THEN next ELSE Ok(next.s, JsIterator(Val(it), Val(next)))`,
  // GetIterator of a call's spread argument, where V8 names no text but for a nullish value.
  `GetIteratorSpread(s, v) ==
  IF IsNullish(v) THEN GetIterator(s, v, "sync")
  ELSE LET f == GetValueProperty(s, v, SymIterator) IN
  IF IsAbrupt(f) THEN f
  ELSE IF ~IsCallable(f.s, Val(f)) THEN ThrowMessage(f.s, "TypeError", N("Spread syntax requires ...iterable[Symbol.iterator] to be a function"))
  ELSE GetIteratorFromMethod(f.s, v, Val(f))`,
  `IsIntegralNumber(v) == v.type = "number" /\\ ~IsClock(v) /\\ NumIsFinite(v.value) /\\ NumIsIntegral(v.value)`,
  `BeforeInitialization(name) == N("Cannot access '") \\o name \\o N("' before initialization")`,
  `InstallStack(s, o) ==
  LET fns == O(s, Intrinsic(s, "ErrorPrototype")).slots
  IN SetO(s, o, PutProp(O(s, o), SV("stack"), AccessorDesc(fns.stackGet, fns.stackSet, FALSE, TRUE)))`,
  `StatementResult(r, last) ==
  IF IsAbrupt(r) THEN Abrupt(r.s, UpdateEmpty(r.c, last))
  ELSE Ok(r.s, IF Val(r) = Empty THEN last ELSE Val(r))`,
  `InitializeReferencedThen(ref, r) == IF IsAbrupt(r) THEN r ELSE InitializeReferencedBinding(r.s, ref, Val(r))`,
  `DefineElementOn(home, r, enumerable) ==
  IF IsAbrupt(r) \\/ Val(r).key.type = "private" THEN r ELSE
  LET e == Val(r)
      d == DefinePropertyOrThrow(r.s, home, e.key,
             CASE e.kind = "method" -> DataDesc(e.value, TRUE, enumerable, TRUE)
               [] e.kind = "getter" -> AccessorDesc(e.get, Absent, enumerable, TRUE)
               [] OTHER -> AccessorDesc(Absent, e.set, enumerable, TRUE))
  IN IF IsAbrupt(d) THEN d ELSE Ok(KeepNameLookup(d.s, home, r.s), e)`,
  `DefineElementsOn(s, home, elements) ==
  CASE elements = <<>> -> Ok(s, Empty)
    [] Len(elements) = 1 -> DefineElementOn(home, Ok(s, elements[1]), FALSE)
    [] OTHER ->
         LET first == DefineElementsOn(s, home, SubSeq(elements, 1, Len(elements) \\div 2)) IN
         IF IsAbrupt(first) THEN first ELSE DefineElementsOn(first.s, home, SubSeq(elements, Len(elements) \\div 2 + 1, Len(elements)))`,
  `ClassParents(s, superclass) ==
  IF superclass = Null THEN Ok(s, [proto |-> Null, ctor |-> Intrinsic(s, "FunctionPrototype")])
  ELSE IF ~IsConstructor(s, superclass) THEN ExtendsValueError(s, superclass)
  ELSE LET p == Get(s, superclass, SV("prototype")) IN
       IF IsAbrupt(p) THEN p
       ELSE IF ~IsObject(Val(p)) /\\ Val(p) # Null THEN ExtendsPrototypeError(p.s, Val(p))
       ELSE Ok(p.s, [proto |-> Val(p), ctor |-> superclass])`,
  `CreateMappedArgumentsObjectOf(s, f, names, args, env) ==
  LET base == MakeObject(Intrinsic(s, "ObjectPrototype"), "arguments", [map |-> <<>>, env |-> env])
      withArgs == AddIndexProps(base, args, 1)
      withLength == PutProp(withArgs, SV("length"), DataDesc(IntV(Len(args)), TRUE, FALSE, TRUE))
      mapped == {i \\in 1..Len(names) : i <= Len(args) /\\ \\A j \\in (i + 1)..Len(names) : names[j] # names[i]}
      map == [k \\in {Str(NumToString(NumFromInt(i - 1))) : i \\in mapped} |->
                names[NumToSmallInt(StrToNum(k.value)) + 1]]
      withMap == [withLength EXCEPT !.slots.map = map]
      withIterator == PutProp(withMap, SymIterator,
                              DataDesc(Intrinsic(s, "ArrayProto_values"), TRUE, FALSE, TRUE))
      withCallee == PutProp(withIterator, SV("callee"), DataDesc(f, TRUE, FALSE, TRUE))
  IN Alloc(s, withCallee)`,
  `AddRealmProperties(s, ps) == OrderRealmKeys(AddRealmPropertiesIn(s, ps, 1, Len(ps)), 1)`,
  `OrderRealmKeys(s, i) ==
  IF i > Len(HostKeyOrders) THEN s
  ELSE LET order == HostKeyOrders[i].keys
           v == Intrinsic(s, HostKeyOrders[i].name)
           keys == O(s, v).keys
       IN OrderRealmKeys(SetO(s, v, [O(s, v) EXCEPT !.keys = SelectSeq(order, LAMBDA k : k \\in Range(keys)) \\o
                                                        SelectSeq(keys, LAMBDA k : k \\notin Range(order))]), i + 1)`,
  `AddRealmPropertiesIn(s, ps, lo, hi) ==
  IF lo > hi THEN s
  ELSE IF lo = hi THEN AddRealmProperty(s, ps[lo])
  ELSE LET mid == (lo + hi) \\div 2 IN AddRealmPropertiesIn(AddRealmPropertiesIn(s, ps, lo, mid), ps, mid + 1, hi)`,
  `HostContextGlobal(s) == LET d == DefineContextStops(s, <<N("console"), N("WebAssembly")>>) IN IF IsAbrupt(d) THEN d ELSE Ok(OrderRealmKeys(d.s, 1), Empty)`,
  `DefineContextStops(s, names) ==
  IF names = <<>> THEN Ok(s, Empty) ELSE
  LET target == OrdinaryObjectCreate(s, Null)
      value == StoppingProxy(target.s, Val(target), Head(names), <<>>)
      d == DefinePropertyOrThrow(value.s, Intrinsic(s, "GlobalObject"), Str(Head(names)), DataDesc(Val(value), TRUE, FALSE, TRUE))
  IN IF IsAbrupt(d) THEN d ELSE DefineContextStops(d.s, Tail(names))`,
  `HeapAppendFrom(h, seq, i) == HeapAppendIn(h, seq, i, Len(seq))`,
  `HeapAppendIn(h, seq, lo, hi) ==
  IF lo > hi THEN h
  ELSE IF lo = hi THEN HeapAppend(h, seq[lo])
  ELSE LET mid == (lo + hi) \\div 2 IN HeapAppendIn(HeapAppendIn(h, seq, lo, mid), seq, mid + 1, hi)`,
  `HoistGlobalFunctions(s, env, fns, declared) ==
  IF fns = <<>> THEN Ok(s, Empty) ELSE
  LET name == Head(fns).name IN
  IF HasLexicalDeclaration(s, env, name) THEN HoistGlobalFunctions(s, env, Tail(fns), declared) ELSE
  LET definable == CanDeclareGlobalVar(s, env, name) IN
  IF IsAbrupt(definable) THEN definable
  ELSE IF Val(definable) = False THEN HoistGlobalFunctions(definable.s, env, Tail(fns), declared) ELSE
  LET created == IF name \\in declared THEN Ok(definable.s, Empty) ELSE CreateGlobalVarBinding(definable.s, env, name, FALSE) IN
  IF IsAbrupt(created) THEN created
  ELSE HoistGlobalFunctions(HoldEnvs([created.s EXCEPT !.hoisted = @ \\cup {<<env, Head(fns).site>>}]),
                            env, Tail(fns), declared \\cup {name})`,
  `PlainInstantiation(s, ctx, names, args, strict) ==
  LET bound == BindArguments(CreateBindings(s, ctx.lex, names, strict, FALSE), ctx.lex, names, args, 1)
      le == NewDeclarativeEnvironment(bound, ctx.lex)
  IN IF strict THEN [s |-> bound, ctx |-> [ctx EXCEPT !.var = ctx.lex]]
     ELSE [s |-> le.s, ctx |-> [ctx EXCEPT !.lex = le.e, !.var = ctx.lex]]`,
  `BindArguments(s, env, names, args, i) ==
  IF i > Len(names) THEN s
  ELSE BindArguments(InitializeBinding(s, env, names[i], Arg(args, i)).s, env, names, args, i + 1)`,
  `IdentifierValue(s, e, name, strict, pos) ==
  IF e = 0 THEN NotDefined(s, name, pos) ELSE
  LET env == E(s, e) IN
  IF IsDeclarativeKind(env.kind) /\\ name \\notin DOMAIN env.b THEN IdentifierValue(s, env.outer, name, strict, pos)
  ELSE LET binding == env.b[name] IN
  IF env.kind \\in {"declarative", "catch", "function"} \\/ (env.kind = "module" /\\ binding.value.type # "import") THEN
    IF binding.init THEN Ok(s, binding.value) ELSE ThrowMessageAt(s, "ReferenceError", BeforeInitialization(name), pos)
  ELSE IF env.kind = "global" /\\ name \\in DOMAIN E(s, env.declRec).b THEN
    LET declared == E(s, env.declRec).b[name] IN
    IF declared.init THEN Ok(s, declared.value) ELSE ThrowMessageAt(s, "ReferenceError", BeforeInitialization(name), pos)
  ELSE LET reference == GetIdentifierReference(s, e, name, strict) IN
  IF ~IsAbrupt(reference) /\\ IsUnresolvableReference(Val(reference)) THEN NotDefined(reference.s, name, pos)
  ELSE GetValueThen(reference)`,
  `ImportEntries(node) == node.imports`,
  `ExportEntries(node) == node.exports`,
  `ModuleRequests(node) == node.requests`,
  `ModuleRequestPhases(node) == node.phases`,
  `HostLoadModuleFrom(s, referrer, request) ==
  LET node == ModuleNode(ModuleAt(s, referrer).node.targets[request.specifier])
      type == IF N("type") \\in DOMAIN request.attributes THEN request.attributes[N("type")] ELSE <<>>
  IN IF (node.kind = "json") # (type = N("json")) \\/ type \\notin {<<>>, N("json")} THEN ThrowTypeError(s)
     ELSE LoadModuleNode(s, node)`,
  `JsonExports(s, node) ==
  IF node.file \\in DOMAIN s.required THEN Get(s, s.required[node.file].module, SV("exports"))
  ELSE IF ~node.isValid THEN ThrowError(s, "SyntaxError")
  ELSE LET v == JSONParse(s, Str(node.text), Undefined) IN
  IF IsAbrupt(v) THEN v ELSE
  LET module == OrdinaryObjectCreate(v.s, Intrinsic(v.s, "ObjectPrototype"))
      made == CreateDataProperty(module.s, Val(module), SV("exports"), Val(v))
  IN Ok([made.s EXCEPT !.required = (node.file :> [module |-> Val(module), loaded |-> TRUE]) @@ @], Val(v))`,
  `LoadModuleNode(s, node) ==
  IF <<s.realmId, node.file>> \\in DOMAIN s.moduleIds THEN Ok(s, s.moduleIds[<<s.realmId, node.file>>])
  ELSE IF node.kind = "rejected" THEN ThrowError(s, "SyntaxError")
  ELSE IF node.kind = "script" THEN Assert(FALSE, "tla-ts can't import the script it runs, which Node loads again as a module")
  ELSE IF node.kind = "json" THEN
    LET exports == JsonExports(s, node) IN
    IF IsAbrupt(exports) THEN exports ELSE
    LET m == Len(exports.s.modules) + 1
        record == ModuleRecord("synthetic", None, Val(exports), <<>>, <<>>, FALSE, <<>>, <<>>, <<>>, <<>>)
    IN Ok([exports.s EXCEPT !.modules = Append(@, record), !.moduleIds = (<<s.realmId, node.file>> :> m) @@ @], m)
  ELSE LET m == Len(s.modules) + 1
           record == IF node.kind = "commonjs"
                     THEN ModuleRecord("synthetic", node, Undefined, <<>>, <<>>, FALSE, <<>>, <<>>, <<>>, <<>>)
                     ELSE SourceTextModule(node)
       IN Ok([s EXCEPT !.modules = Append(@, record), !.moduleIds = (<<s.realmId, node.file>> :> m) @@ @], m)`,
  `SyntheticEvaluateThen(s, m, value) ==
  LET rec == ModuleAt(s, m) IN
  CASE rec.node = None -> Ok(SyntheticEvaluate(s, m), value)
    [] rec.status = "evaluated" -> IF rec.error = Empty THEN Ok(s, value) ELSE ThrowValue(s, rec.error)
    [] OTHER ->
         LET r == RequireFile(s, rec.node.file, 0)
             set == IF IsAbrupt(r) THEN r ELSE SetCommonJsExports(r.s, rec.env, Val(r), rec.node.exportNames)
         IN IF IsAbrupt(set) THEN Abrupt(SetModule(set.s, m, [status |-> "evaluated", error |-> set.c.value]), set.c)
            ELSE Ok(SetModule(set.s, m, [status |-> "evaluated"]), value)`,
  `SetCommonJsExports(s, env, exports, names) ==
  IF names = <<>> THEN Ok(s, Empty) ELSE
  LET name == Head(names) IN
  IF name \\in {N("default"), N("module.exports")}
  THEN SetCommonJsExports(SetMutableBinding(s, env, name, exports, TRUE).s, env, exports, Tail(names))
  ELSE LET o == ToObject(s, exports) IN
       IF IsAbrupt(o) THEN o ELSE
       LET own == HasOwnProperty(o.s, Val(o), Str(name)) IN
       IF IsAbrupt(own) THEN own
       ELSE IF Val(own) = False THEN SetCommonJsExports(own.s, env, exports, Tail(names)) ELSE
       LET v == Get(own.s, Val(o), Str(name))
           bound == IF IsAbrupt(v) THEN SetMutableBinding(v.s, env, name, Undefined, TRUE)
                    ELSE SetMutableBinding(v.s, env, name, Val(v), TRUE)
       IN SetCommonJsExports(bound.s, env, exports, Tail(names))`,
  `BindExportNames(s, env, names) ==
  IF names = <<>> THEN s ELSE
  BindExportNames(InitializeBinding(CreateMutableBinding(s, env, Head(names), FALSE).s, env, Head(names), Undefined).s, env, Tail(names))`,
  `SyntheticExportNames(rec) == IF rec.node = None THEN <<N("default")>> ELSE rec.node.exportNames`,
  `RunModuleNode(s, node) ==
  LET loaded == LoadModuleNode(s, node)
      loading == LoadRequestedModules(loaded.s, Val(loaded))
  IN IF Slots(loading.s, Val(loading)).state = "rejected" THEN ThrowRejection(loading.s, Val(loading)) ELSE
     LET link == ModuleLink(loading.s, Val(loaded)) IN
     IF IsAbrupt(link) THEN link ELSE ModuleEvaluate(link.s, Val(loaded))`,
  `RequireFile(s, id, parent) ==
  IF id \\in DOMAIN s.required THEN
    LET exports == Get(s, s.required[id].module, SV("exports")) IN
    IF IsAbrupt(exports) \\/ s.required[id].loaded THEN exports
    ELSE IF ModuleNode(id).kind = "module" THEN Assert(FALSE, "tla-ts can't require an ES module in a cycle, where Node throws")
    ELSE CircularExports(exports.s, Val(exports))
  ELSE LET node == ModuleNode(id) IN
  IF node.kind = "json" THEN JsonExports(s, node) ELSE
  IF node.kind = "rejected" \\/ (node.kind = "commonjs" /\\ node.code = None) THEN ThrowError(s, "SyntaxError") ELSE
  IF node.kind = "module" THEN
    LET module == OrdinaryObjectCreate(s, Intrinsic(s, "ObjectPrototype"))
        r == RequireEsm([module.s EXCEPT !.required = (id :> [module |-> Val(module), loaded |-> FALSE, parent |-> parent]) @@ @], node)
        made == IF IsAbrupt(r) THEN r ELSE CreateDataProperty(r.s, Val(module), SV("exports"), Val(r))
    IN IF IsAbrupt(made) THEN Abrupt([made.s EXCEPT !.required = [i \\in DOMAIN @ \\ {id} |-> @[i]]], made.c)
       ELSE Ok([made.s EXCEPT !.required[id].loaded = TRUE], Val(r))
  ELSE
  LET exports == OrdinaryObjectCreate(s, Intrinsic(s, "ObjectPrototype"))
      module == OrdinaryObjectCreate(exports.s, Intrinsic(exports.s, "ObjectPrototype"))
      made == CreateDataProperty(module.s, Val(module), SV("exports"), Val(exports))
      require == LET a == Alloc(made.s, BuiltinObject(Intrinsic(made.s, "FunctionPrototype"), <<"Module", "require">>, 1,
                                                       N("require"), TRUE, id, made.s.realmId))
                 IN Ok(a.s, a.v)
      moduleProxy == StoppingProxy(require.s, Val(module), N("module"), <<[trap |-> SV("get"), method |-> "moduleExportsGet"],
                                                              [trap |-> SV("set"), method |-> "moduleExportsSet"]>>)
      requireProxy == StoppingProxy(moduleProxy.s, Val(require), N("require"), <<[trap |-> SV("apply"), method |-> "requireApply"]>>)
      f == CodeFunctionCreate(requireProxy.s, Intrinsic(requireProxy.s, "FunctionPrototype"), node.code, FALSE, s.globalEnv, NoPrivateEnvironment)
      r == Call([f.s EXCEPT !.required = (id :> [module |-> Val(module), loaded |-> FALSE, parent |-> parent]) @@ @], f.v, Val(exports),
                <<Val(exports), Val(requireProxy), Val(moduleProxy), Str(node.filename), Str(node.dirname)>>)
  IN IF IsAbrupt(r) THEN Abrupt([r.s EXCEPT !.required = [i \\in DOMAIN @ \\ {id} |-> @[i]]], r.c)
     ELSE Get([r.s EXCEPT !.required[id].loaded = TRUE], Val(module), SV("exports"))`,
  `RequireEsm(s, node) ==
  LET loaded == LoadModuleNode(s, node) IN
  IF IsAbrupt(loaded) THEN loaded ELSE
  LET m == Val(loaded) IN
  IF ModuleAt(loaded.s, m).status \\in {"evaluating", "evaluating-async"}
  THEN Assert(FALSE, "tla-ts can't require an ES module in a cycle, where Node throws") ELSE
  LET evaluated == EvaluateNow(loaded.s, m) IN
  IF IsAbrupt(evaluated) THEN evaluated ELSE
  LET ns == GetModuleNamespace(evaluated.s, m, FALSE)
      whole == HasOwnProperty(ns.s, Val(ns), SV("module.exports"))
      default == IF IsAbrupt(whole) THEN whole ELSE HasOwnProperty(whole.s, Val(ns), SV("default"))
      esModule == IF IsAbrupt(default) THEN default ELSE HasOwnProperty(default.s, Val(ns), SV("__esModule"))
  IN CASE IsAbrupt(esModule) -> esModule
       [] Val(whole) = True -> Get(esModule.s, Val(ns), SV("module.exports"))
       [] Val(default) = False \\/ Val(esModule) = True -> Ok(esModule.s, Val(ns))
       [] node.facade = 0 -> Assert(FALSE, "tla-ts can't make the facade of an ES module that Node gives a require of it")
       [] OTHER ->
            LET facade == LoadModuleNode(esModule.s, ModuleNode(node.facade))
                done == IF IsAbrupt(facade) THEN facade ELSE EvaluateNow(facade.s, Val(facade))
            IN IF IsAbrupt(done) THEN done ELSE GetModuleNamespace(done.s, Val(facade), FALSE)`,
  `EvaluateNow(s, m) ==
  LET loading == LoadRequestedModules(s, m) IN
  IF Slots(loading.s, Val(loading)).state = "rejected" THEN ThrowRejection(loading.s, Val(loading)) ELSE
  LET link == ModuleLink(loading.s, m) IN
  IF IsAbrupt(link) THEN link
  ELSE IF IsAsyncGraph(link.s, <<m>>, {}) THEN Assert(FALSE, "tla-ts can't require an ES module that awaits at its top level, where Node throws") ELSE
  LET promise == ModuleEvaluate(link.s, m) IN
  IF Slots(promise.s, Val(promise)).state = "rejected" THEN ExplainCommonJSGlobalLikeNotDefinedError(ThrowRejection(promise.s, Val(promise)), m)
  ELSE Ok(promise.s, Empty)`,
  `ExplainEntry(r, file) ==
  IF <<r.s.realmId, file>> \\notin DOMAIN r.s.moduleIds THEN r ELSE
  LET m == r.s.moduleIds[<<r.s.realmId, file>>] IN
  IF ModuleAt(r.s, m).status = "evaluated" /\\ ~IsAsyncGraph(r.s, <<m>>, {}) THEN ExplainCommonJSGlobalLikeNotDefinedError(r, m) ELSE r`,
  `ExplainCommonJSGlobalLikeNotDefinedError(r, m) ==
  IF r.c.type # "throw" THEN r ELSE
  LET explained == ExplainNotDefined(r.s, r.c.value, m) IN
  IF IsAbrupt(explained) THEN Assert(FALSE, "tla-ts can't throw the error that Node's module loader throws where it can't explain a ReferenceError")
  ELSE [r EXCEPT !.s = explained.s]`,
  `ExplainNotDefined(s, e, m) ==
  LET name == IF IsNullish(e) THEN Ok(s, Undefined) ELSE GetValue(s, Reference(e, SV("name"), TRUE, Empty)) IN
  IF IsAbrupt(name) \\/ ~IsString(Val(name)) \\/ Val(name).value # N("ReferenceError") THEN name ELSE
  LET message == GetValue(name.s, Reference(e, SV("message"), TRUE, Empty))
      globals == {g \\in {N("require"), N("module"), N("exports"), N("__filename"), N("__dirname")} :
                    ~IsAbrupt(message) /\\ IsString(Val(message)) /\\ Val(message).value = g \\o N(" is not defined")}
  IN IF IsAbrupt(message) \\/ globals = {} THEN message ELSE
  LET scoped == AppendToMessage(message.s, e, N(" in ES module scope"))
      read == IF IsAbrupt(scoped) THEN scoped ELSE GetValue(scoped.s, Reference(e, SV("message"), TRUE, Empty))
      text == CASE IsAbrupt(read) -> read
                [] IsNullish(Val(read)) -> ThrowTypeError(read.s)
                [] OTHER -> ToStr(read.s, Val(read))
      advised == CASE IsAbrupt(text) -> text
                   [] Len(Val(text).value) >= 8 /\\ SubSeq(Val(text).value, 1, 8) = N("require ") -> AppendToMessage(text.s, e, N(", you can use import instead"))
                   [] OTHER -> text
      json == IF ModuleAt(s, m).node = None THEN Empty ELSE HostModulePackageJson(ModuleAt(s, m).node.file)
  IN IF IsAbrupt(advised) \\/ json = Empty THEN advised
     ELSE AppendToMessage(advised.s, e, N("\\nThis file is being treated as an ES module because it has a '.js' file extension and '") \\o json \\o
                                         N("' contains \\"type\\": \\"module\\". To treat it as a CommonJS script, rename it to use the '.cjs' file extension."))`,
  `AppendToMessage(s, e, units) ==
  LET old == GetValue(s, Reference(e, SV("message"), TRUE, Empty))
      new == IF IsAbrupt(old) THEN old ELSE ApplyStringOrNumericBinaryOperator(old.s, Val(old), "+", Str(units))
  IN IF IsAbrupt(new) THEN new ELSE PutValue(new.s, Reference(e, SV("message"), TRUE, Empty), Val(new))`,
  `IsAsyncGraph(s, modules, seen) ==
  IF modules = <<>> THEN FALSE ELSE
  LET m == Head(modules) rec == ModuleAt(s, m) IN
  IF m \\in seen \\/ rec.kind # "source" THEN IsAsyncGraph(s, Tail(modules), seen \\cup {m})
  ELSE rec.hasTLA \\/ IsAsyncGraph(s, Tail(modules) \\o MapSeq(rec.requests, LAMBDA r : rec.loaded[r]), seen \\cup {m})`,
  `SetupHostImport(s, id) ==
  LET f == CodeFunctionCreate(s, Intrinsic(s, "FunctionPrototype"), ModuleNode(id).code, FALSE, s.globalEnv, NoPrivateEnvironment)
      fns == HostImportFunctions(f.s, <<"hostLoad", "hostDependencies", "hostStatus", "hostError", "hostInstantiate", "hostHasAsyncGraph", "hostEvaluate", "hostEvaluateSync", "hostNamespace", "hostFailure", "hostUntrace", "hostExplain">>, <<>>)
      r == Call(fns.s, f.v, Undefined, fns.v)
  IN IF IsAbrupt(r) THEN r ELSE Ok([r.s EXCEPT !.hostImport = Val(r)], Empty)`,
  `SetupEventTarget(s, id) ==
  LET exports == RequireFile(s, id, 0) IN
  IF IsAbrupt(exports) THEN exports ELSE SetEventTargetGlobals(exports.s, Val(exports), <<SV("EventTarget"), SV("Event"), SV("CustomEvent")>>)`,
  `SetEventTargetGlobals(s, exports, names) ==
  IF names = <<>> THEN Ok(s, Empty) ELSE
  LET value == Get(s, exports, Head(names))
      d == IF IsAbrupt(value) THEN value
           ELSE DefinePropertyOrThrow(value.s, Intrinsic(s, "GlobalObject"), Head(names), DataDesc(Val(value), TRUE, FALSE, TRUE))
  IN IF IsAbrupt(d) THEN d ELSE SetEventTargetGlobals(d.s, exports, Tail(names))`,
  `HostImportFunctions(s, methods, acc) ==
  IF methods = <<>> THEN [s |-> s, v |-> acc] ELSE
  LET f == CreateBuiltinFunction(s, <<"Module", Head(methods)>>, 0, <<>>, Empty) IN
  HostImportFunctions(f.s, Tail(methods), Append(acc, Val(f)))`,
  `HostImportCall(s, file, specifier, options) ==
  LET cap == NewPromiseCapability(s, Intrinsic(s, "Promise"))
      str == ToStr(cap.s, specifier)
      attributes == IF IsAbrupt(str) THEN str ELSE NodeImportAttributes(str.s, options)
  IN IF IsAbrupt(attributes) THEN RejectWith(attributes, Val(cap)) ELSE
  LET host == Call(attributes.s, s.hostImport, Undefined,
                   <<Val(str), IntV(file), IF N("type") \\in DOMAIN Val(attributes) THEN Str(Val(attributes)[N("type")]) ELSE Undefined>>)
      resolved == IF IsAbrupt(host) THEN host ELSE Call(host.s, Val(cap).resolve, Undefined, <<Val(host)>>)
  IN IF IsAbrupt(resolved) THEN resolved ELSE Ok(resolved.s, Val(cap).promise)`,
  `HostImportSourceCall(s, specifier) ==
  LET cap == NewPromiseCapability(s, Intrinsic(s, "Promise"))
      str == ToStr(cap.s, specifier)
  IN IF IsAbrupt(str) THEN RejectWith(str, Val(cap))
     ELSE Assert(FALSE, "tla-ts can't import a module's source, which Node rejects")`,
  `NodeImportAttributes(s, options) ==
  IF options = Undefined THEN Ok(s, NoAttributes)
  ELSE IF ~IsObject(options) THEN ThrowTypeError(s) ELSE
  LET with == Get(s, options, SV("with")) IN
  IF IsAbrupt(with) \\/ Val(with) = Undefined THEN IF IsAbrupt(with) THEN with ELSE Ok(with.s, NoAttributes)
  ELSE IF ~IsObject(Val(with)) THEN ThrowTypeError(with.s) ELSE
  LET entries == EnumerableOwnProperties(with.s, Val(with), "pair")
      pairs == Range(Val(entries))
  IN IF IsAbrupt(entries) THEN entries
     ELSE IF \\E pair \\in pairs : ~IsString(pair[2]) THEN ThrowTypeError(entries.s)
     ELSE IF \\E pair \\in pairs : pair[1].value # N("type") THEN Assert(FALSE, "tla-ts can't import a module with an attribute other than type, which Node rejects later")
     ELSE Ok(entries.s, [key \\in {pair[1].value : pair \\in pairs} |-> (CHOOSE pair \\in pairs : pair[1].value = key)[2].value])`,
  `CircularExports(s, exports) ==
  IF ~IsObject(exports) \\/ O(s, exports).class = "proxy" \\/ O(s, exports).proto # Intrinsic(s, "ObjectPrototype") THEN Ok(s, exports) ELSE
  LET esModule == Get(s, exports, SV("__esModule")) IN
  IF IsAbrupt(esModule) \\/ ToBooleanValue(Val(esModule)) THEN IF IsAbrupt(esModule) THEN esModule ELSE Ok(esModule.s, exports)
  ELSE Assert(FALSE, "tla-ts can't give the exports of a CommonJS module in a cycle the prototype that Node gives them")`,
  `StoppingProxy(s, target, name, allowed) ==
  LET handler == OrdinaryObjectCreate(s, Null)
      stop == CreateBuiltinFunction(handler.s, <<"Module", "hostStop">>, 0, <<>>, name)
  IN ProxyCreate(AllowTraps(DefineTraps(stop.s, Val(handler), Val(stop), CommonJsTraps), Val(handler), allowed),
                 target, Val(handler))`,
  `DomMissing(s, kind) ==
  LET handler == OrdinaryObjectCreate(s, Null)
      traps == AllowTraps(handler.s, Val(handler),
                 <<[trap |-> SV("get"), method |-> "domGet", data |-> kind],
                   [trap |-> SV("set"), method |-> "domSet", data |-> kind],
                   [trap |-> SV("has"), method |-> "domHas", data |-> kind]>>)
  IN ProxyCreate(traps, Intrinsic(s, "ObjectPrototype"), Val(handler))`,
  `DomOwnText(s, v, k) ==
  LET d == OrdinaryGetOwnProperty(O(s, v), k) IN
  IF d # Absent /\\ IsDataDescriptor(d) /\\ IsString(d.value) /\\ ~IsRandomString(d.value) THEN d.value.value ELSE Empty`,
  `DomOwners(s, kind, receiver, key) ==
  LET isNode == kind = SV("node") /\\ IsObject(receiver) /\\ O(s, receiver).class # "proxy"
      namespace == IF isNode THEN DomOwnText(s, receiver, SV("namespaceURI")) ELSE Empty
      local == IF isNode THEN DomOwnText(s, receiver, SV("localName")) ELSE Empty
      name == IF isNode THEN DomOwnText(s, receiver, SV("nodeName")) ELSE Empty
      kinds == CASE kind # SV("node") -> <<kind.value, <<>>>>
                 [] namespace # Empty /\\ local # Empty -> <<namespace \\o <<32>> \\o local, namespace>>
                 [] namespace = Empty /\\ name # Empty -> <<name, <<>>>>
                 [] OTHER -> <<N("#node"), <<>>>>
  IN IF ~IsString(key) THEN {} ELSE HostDomOwners(kinds[1], kinds[2], key)`,
  `DomStop(owners, key) ==
  Assert(FALSE, "tla-ts can't run the browser's " \\o (CHOOSE owner \\in owners : TRUE).name \\o "." \\o UnitsText(key.value) \\o ", which its DOM model leaves out")`,
  `CommonJsTraps ==
  <<SV("getPrototypeOf"), SV("setPrototypeOf"), SV("isExtensible"), SV("preventExtensions"), SV("getOwnPropertyDescriptor"),
    SV("defineProperty"), SV("has"), SV("get"), SV("set"), SV("deleteProperty"), SV("ownKeys"), SV("apply"), SV("construct")>>`,
  `DefineTraps(s, handler, trap, names) ==
  IF names = <<>> THEN s ELSE DefineTraps(CreateDataProperty(s, handler, Head(names), trap).s, handler, trap, Tail(names))`,
  `AllowTraps(s, handler, allowed) ==
  IF allowed = <<>> THEN s ELSE
  LET f == CreateBuiltinFunction(s, <<"Module", Head(allowed).method>>, 0, <<>>, IF "data" \\in DOMAIN Head(allowed) THEN Head(allowed).data ELSE Empty) IN
  AllowTraps(CreateDataProperty(f.s, handler, Head(allowed).trap, Val(f)).s, handler, Tail(allowed))`,
  `DefineHost(s, properties) ==
  LET handler == OrdinaryObjectCreate(s, Null)
      trap == CreateBuiltinFunction(handler.s, <<"Module", "hostTrap">>, 0, <<>>, Empty)
      construct == CreateBuiltinFunction(trap.s, <<"Module", "hostConstruct">>, 0, <<>>, Empty)
      traps == AllowTraps(DefineTraps(construct.s, Val(handler), Val(trap), CommonJsTraps), Val(handler),
                          <<[trap |-> SV("construct"), method |-> "hostConstruct"], [trap |-> SV("get"), method |-> "hostGet"]>>)
  IN DefineHostWith([traps EXCEPT !.hostHandler = Val(handler)], Val(handler), properties)`,
  `DefineHostWith(s, handler, properties) ==
  IF properties = <<>> THEN Ok(s, Empty) ELSE
  LET p == Head(properties)
      stop == LET a == Alloc(s, BuiltinObject(Intrinsic(s, "FunctionPrototype"),
                                              <<"Module", IF p.isQuiet THEN "hostQuietConstructor" ELSE "hostStop">>, 0, <<>>,
                                              p.isConstructor, p.name, s.realmId))
              IN Ok(a.s, a.v)
      target == CASE p.kind = "function" /\\ p.isConstructor -> HostPrototype(stop.s, Val(stop), p.name)
                  [] p.kind \\in {"function", "Buffer"} -> stop
                  [] p.kind = "console" -> ConsoleObject(stop.s)
                  [] p.kind = "process" -> ProcessObject(stop.s)
                  [] p.kind = "performance" -> PerformanceObject(stop.s)
                  [] p.kind = "navigator" -> OrdinaryObjectCreate(stop.s, Intrinsic(s, "ObjectPrototype"))
                  [] p.kind = "global" -> Ok(stop.s, Intrinsic(s, "GlobalObject"))
                  [] OTHER -> LET a == Alloc(stop.s, MakeObject(Null, "ordinary", [hostName |-> p.name])) IN Ok(a.s, a.v)
      value == CASE p.kind = "value" -> Ok(target.s, p.value)
                 [] p.kind \\in {"undefined", "accessor"} -> Ok(target.s, Undefined)
                 [] p.kind = "console" -> StoppingProxy(target.s, Val(target), p.name, <<[trap |-> SV("get"), method |-> "consoleGet"]>>)
                 [] p.kind \\in {"process", "global"} -> Ok(target.s, Val(target))
                 [] p.kind \\in {"queueMicrotask", "setImmediate", "clearImmediate", "atob", "btoa"} -> HostMethod(target.s, p.name, 1, TRUE, p.name, p.kind, Empty)
                 [] p.kind = "MessageChannel" -> MessageChannelConstructor(target.s)
                 [] p.kind = "Headers" -> HeadersConstructor(target.s)
                 [] p.kind = "Response" -> ResponseConstructor(target.s)
                 [] p.kind = "Buffer" -> HostBufferConstructor(target.s, Val(target))
                 [] p.kind = "performance" ->
                      StoppingProxy(target.s, Val(target), p.name, <<[trap |-> SV("get"), method |-> "performanceGet"],
                                                                     [trap |-> SV("set"), method |-> "performanceSet"]>>)
                 [] p.kind = "navigator" ->
                      StoppingProxy(target.s, Val(target), p.name, <<[trap |-> SV("get"), method |-> "navigatorGet"]>>)
                 [] OTHER -> ProxyCreate(target.s, Val(target), handler)
      getter == IF p.kind = "accessor" THEN Ok(value.s, Val(stop))
                ELSE CreateBuiltinFunction(value.s, <<"Module", "hostGlobal">>, 0, <<>>, Val(value))
      d == IF p.kind = "performance" THEN ReplaceableAccessor(value.s, Intrinsic(s, p.owner), p.name, Val(value))
           ELSE IF p.isAccessor
           THEN DefinePropertyOrThrow(getter.s, Intrinsic(s, p.owner), Str(p.name), AccessorDesc(Val(getter), Val(stop), p.enumerable, p.configurable))
           ELSE DefinePropertyOrThrow(value.s, Intrinsic(s, p.owner), Str(p.name), DataDesc(Val(value), p.writable, p.enumerable, p.configurable))
  IN IF IsAbrupt(d) THEN d ELSE DefineHostWith(d.s, handler, Tail(properties))`,
  `ReplaceableAccessor(s, owner, name, value) ==
  LET cell == Alloc(s, MakeObject(Null, "cell", [value |-> value]))
      get == HostMethod(cell.s, N("get ") \\o name, 0, TRUE, name, "replaceableGet", cell.v)
      set == HostMethod(get.s, N("set ") \\o name, 1, TRUE, name, "replaceableSet", cell.v)
  IN DefinePropertyOrThrow(set.s, owner, Str(name), AccessorDesc(Val(get), Val(set), TRUE, TRUE))`,
  `ImportMeta(s, m) ==
  LET o == OrdinaryObjectCreate(s, Null)
      file == ModuleAt(s, m).node.file
      path == HostFilePath(file)
      url == HostFileLocation(file)
      slash == {i \\in DOMAIN path : path[i] = 47 /\\ \\A j \\in DOMAIN path : path[j] = 47 => j <= i}
      directory == IF slash = {} THEN N(".") ELSE LET i == CHOOSE i \\in slash : TRUE IN IF i = 1 THEN N("/") ELSE SubSeq(path, 1, i - 1)
  IN IF path = Empty \\/ url = Empty THEN
       LET stop == CreateBuiltinFunction(o.s, <<"Module", "hostStop">>, 0, <<>>, N("import.meta"))
           d == DefineMetaProperties(stop.s, Val(o), Val(stop), <<N("dirname"), N("filename"), N("main"), N("resolve"), N("url")>>, m = 1)
       IN IF IsAbrupt(d) THEN d ELSE Ok(d.s, Val(o))
     ELSE
       LET resolve == CreateBuiltinFunction(o.s, <<"Module", "hostStop">>, 1, N("resolve"), N("import.meta.resolve"))
           d == DefineDataProperties(resolve.s, Val(o),
                  <<<<N("dirname"), Str(directory)>>, <<N("filename"), Str(path)>>, <<N("main"), Bool(m = 1)>>,
                    <<N("resolve"), Val(resolve)>>, <<N("url"), Str(url)>>>>)
       IN IF IsAbrupt(d) THEN d ELSE Ok(d.s, Val(o))`,
  `DefineDataProperties(s, o, pairs) ==
  IF pairs = <<>> THEN Ok(s, Empty) ELSE
  LET d == DefinePropertyOrThrow(s, o, Str(Head(pairs)[1]), DataDesc(Head(pairs)[2], TRUE, TRUE, TRUE))
  IN IF IsAbrupt(d) THEN d ELSE DefineDataProperties(d.s, o, Tail(pairs))`,
  `DefineMetaProperties(s, o, stop, names, isMain) ==
  IF names = <<>> THEN Ok(s, Empty) ELSE
  LET d == DefinePropertyOrThrow(s, o, Str(Head(names)),
             IF Head(names) = N("main") THEN DataDesc(Bool(isMain), TRUE, TRUE, TRUE) ELSE AccessorDesc(stop, stop, TRUE, TRUE))
  IN IF IsAbrupt(d) THEN d ELSE DefineMetaProperties(d.s, o, stop, Tail(names), isMain)`,
  // Node reads fatal and ignoreBOM of TextDecoder's options, then ignoreBOM and fatal again.
  `QuietConstruct(s, name, args) ==
  IF name \\in {N("TextEncoder"), N("AbortController")} THEN Ok(s, Empty) ELSE
  IF name = N("ReadableStream") THEN IF Arg(args, 1) = Undefined /\\ Arg(args, 2) = Undefined THEN Ok(s, Empty) ELSE HostStop(name) ELSE
  LET label == IF Arg(args, 1) = Undefined THEN Ok(s, Str(N("utf-8"))) ELSE ToStr(s, Arg(args, 1))
      options == Arg(args, 2)
  IN IF IsAbrupt(label) THEN label
     ELSE IF options \\notin {Undefined, Null} /\\ ~IsObject(options) THEN HostStop(name)
     ELSE IF Val(label).value \\notin {N("utf-8"), N("utf8"), N("unicode-1-1-utf-8"), N("unicode11utf8"), N("unicode20utf8"), N("x-unicode20utf8")}
     THEN HostStop(name)
     ELSE IF options \\in {Undefined, Null} THEN Ok(label.s, Empty)
     ELSE ReadOptions(label.s, options, <<SV("fatal"), SV("ignoreBOM"), SV("ignoreBOM"), SV("fatal")>>)`,
  `ReadOptions(s, options, keys) ==
  IF keys = <<>> THEN Ok(s, Empty) ELSE
  LET r == Get(s, options, Head(keys)) IN IF IsAbrupt(r) THEN r ELSE ReadOptions(r.s, options, Tail(keys))`,
  `ExitCodeStop(s) == Assert(FALSE, "the program exits with code " \\o ToString(s.exitCode))`,
  `ProgramEnd(r) == IF ~IsExiting(r.s) THEN r ELSE IF r.s.exitCode # 0 THEN ExitCodeStop(r.s) ELSE Ok(r.s, Undefined)`,
  `HostTargetStop(s, target) ==
  HostStop(IF "hostName" \\in DOMAIN O(s, target).slots THEN O(s, target).slots.hostName ELSE O(s, target).slots.data)`,
  `HostStop(name) == Assert(FALSE, "tla-ts can't run the host's " \\o UnitsText(name) \\o ", which JS.tla leaves out")`,
  `UnitsText(units) ==
  IF units = <<>> THEN "" ELSE (CHOOSE c \\in DOMAIN CharacterUnits : CharacterUnits[c] = Head(units)) \\o UnitsText(Tail(units))`,
  `TextEncode(s, input) ==
  LET str == ToStr(s, input) IN
  IF IsAbrupt(str) THEN str ELSE
  Uint8ArrayOf(str.s, Utf8Bytes(Val(str).value, 1, <<>>))`,
  `Utf8Bytes(u, k, acc) ==
  IF k > Len(u) THEN acc ELSE
  IF u[k] >= 55296 /\\ u[k] <= 56319 /\\ k < Len(u) /\\ u[k + 1] >= 56320 /\\ u[k + 1] <= 57343
  THEN Utf8Bytes(u, k + 2, acc \\o UTF8Encode((u[k] - 55296) * 1024 + u[k + 1] - 56320 + 65536))
  ELSE Utf8Bytes(u, k + 1, acc \\o UTF8Encode(IF u[k] >= 55296 /\\ u[k] <= 57343 THEN 65533 ELSE u[k]))`,
  `IsHostConstructor(s, v, name) ==
  /\\ IsObject(v) /\\ O(s, v).class = "proxy"
  /\\ IsObject(O(s, v).slots.target) /\\ "id" \\in DOMAIN O(s, O(s, v).slots.target).slots
  /\\ O(s, O(s, v).slots.target).slots.id = <<"Module", "hostQuietConstructor">>
  /\\ O(s, O(s, v).slots.target).slots.data = name`,
  `IsHostObject(s, v, name) ==
  /\\ IsObject(v) /\\ O(s, v).class = "proxy" /\\ IsObject(O(s, v).slots.target)
  /\\ O(s, O(s, v).slots.target).slots = [hostName |-> name]`,
  `AbortControllerObject(s, instance, abort) ==
  LET signal == AbortSignalObject(s, False, Undefined)
      withSignal == CreateDataProperty(signal.s, instance, SV("signal"), Val(signal))
      withAbort == CreateDataProperty(withSignal.s, instance, SV("abort"), abort)
  IN StoppingProxy(withAbort.s, instance, N("AbortController"), <<[trap |-> SV("get"), method |-> "abortControllerGet"]>>)`,
  `SignalMethods(s) ==
  IF HiddenGet(s, s.hostHandler, SV("signalMethods")) # Absent THEN s ELSE
  LET methods == OrdinaryObjectCreate(s, Null)
      throwIfAborted == CreateBuiltinFunction(methods.s, <<"Module", "signalThrowIfAborted">>, 0, N("throwIfAborted"), Empty)
      add == CreateBuiltinFunction(throwIfAborted.s, <<"Module", "signalAddListener">>, 2, N("addEventListener"), Empty)
      remove == CreateBuiltinFunction(add.s, <<"Module", "signalRemoveListener">>, 2, N("removeEventListener"), Empty)
      timedOut == CreateBuiltinFunction(remove.s, <<"Module", "signalTimedOut">>, 0, <<>>, Empty)
      filled == HiddenFields(timedOut.s, Val(methods), <<<<SV("throwIfAborted"), Val(throwIfAborted)>>, <<SV("addEventListener"), Val(add)>>,
                                                         <<SV("removeEventListener"), Val(remove)>>, <<SV("timedOut"), Val(timedOut)>>>>)
  IN HiddenSet(filled, s.hostHandler, SV("signalMethods"), Val(methods))`,
  `AbortSignalObject(s, aborted, reason) ==
  LET target == Alloc(SignalMethods(s), MakeObject(Null, "ordinary", [hostName |-> N("AbortSignal")]))
      filled == HiddenFields(target.s, target.v, <<<<SV("aborted"), aborted>>, <<SV("reason"), reason>>, <<SV("events"), Undefined>>,
                                                       <<SV("dependents"), Undefined>>>>)
  IN StoppingProxy(filled, target.v, N("AbortSignal"), <<[trap |-> SV("get"), method |-> "abortSignalGet"], [trap |-> SV("has"), method |-> "abortSignalHas"]>>)`,
  `HiddenGet(s, o, key) == OwnDataValue(O(s, o), key)`,
  `HiddenSet(s, o, key, value) == CreateDataProperty(s, o, key, value).s`,
  `HiddenFields(s, o, pairs) ==
  IF pairs = <<>> THEN s ELSE HiddenFields(HiddenSet(s, o, Head(pairs)[1], Head(pairs)[2]), o, Tail(pairs))`,
  // Node reads once, capture, passive and signal of an object of options, in that order.
  `ListenerOptions(s, options) ==
  CASE IsBoolean(options) -> Ok(s, [once |-> False, capture |-> options])
    [] options \\in {Undefined, Null} -> Ok(s, [once |-> False, capture |-> False])
    [] ~IsObject(options) \\/ O(s, options).class = "proxy" -> HostStop(N("AbortSignal"))
    [] OTHER ->
         LET once == Get(s, options, SV("once")) IN IF IsAbrupt(once) THEN once ELSE
         LET capture == Get(once.s, options, SV("capture")) IN IF IsAbrupt(capture) THEN capture ELSE
         LET passive == Get(capture.s, options, SV("passive")) IN IF IsAbrupt(passive) THEN passive ELSE
         LET signal == Get(passive.s, options, SV("signal")) IN IF IsAbrupt(signal) THEN signal
         ELSE IF Val(signal) # Undefined THEN HostStop(N("AbortSignal"))
         ELSE Ok(signal.s, [once |-> ToBoolean(Val(once)), capture |-> ToBoolean(Val(capture))])`,
  `FindListener(s, node, listener, capture) ==
  LET next == HiddenGet(s, node, SV("next")) IN
  IF next = Undefined THEN [found |-> FALSE, node |-> node]
  ELSE IF HiddenGet(s, next, SV("listener")) = listener /\\ HiddenGet(s, next, SV("capture")) = capture THEN [found |-> TRUE, node |-> next]
  ELSE FindListener(s, next, listener, capture)`,
  `AddListener(s, signal, type, listener, options) ==
  LET known == PortField(s, signal, SV("events"))
      events == IF known = Undefined THEN OrdinaryObjectCreate(s, Null) ELSE Ok(s, known)
      withEvents == SetPortField(events.s, signal, SV("events"), Val(events))
      found == HiddenGet(withEvents, Val(events), type)
      root == IF found \\in {Absent, Undefined} THEN OrdinaryObjectCreate(withEvents, Null) ELSE Ok(withEvents, found)
      rooted == IF found \\in {Absent, Undefined} THEN HiddenSet(HiddenSet(root.s, Val(root), SV("next"), Undefined), Val(events), type, Val(root)) ELSE root.s
      match == FindListener(rooted, Val(root), listener, options.capture)
  IN IF match.found THEN rooted ELSE
     LET node == OrdinaryObjectCreate(rooted, Null)
         filled == HiddenFields(node.s, Val(node), <<<<SV("next"), Undefined>>, <<SV("previous"), match.node>>, <<SV("listener"), listener>>,
                                                     <<SV("capture"), options.capture>>, <<SV("once"), options.once>>, <<SV("removed"), False>>>>)
     IN HiddenSet(filled, match.node, SV("next"), Val(node))`,
  `UnlinkListener(s, node) ==
  LET previous == HiddenGet(s, node, SV("previous"))
      next == HiddenGet(s, node, SV("next"))
      linked == IF next = Undefined THEN HiddenSet(s, previous, SV("next"), next) ELSE HiddenSet(HiddenSet(s, previous, SV("next"), next), next, SV("previous"), previous)
  IN HiddenSet(linked, node, SV("removed"), True)`,
  `RemoveListener(s, signal, type, listener, capture) ==
  LET events == PortField(s, signal, SV("events"))
      root == IF events = Undefined THEN Undefined ELSE HiddenGet(s, events, type)
  IN IF root \\in {Absent, Undefined} THEN s ELSE
     LET match == FindListener(s, root, listener, capture) IN
     IF ~match.found THEN s ELSE
     LET unlinked == UnlinkListener(s, match.node) IN
     IF HiddenGet(unlinked, root, SV("next")) = Undefined THEN HiddenSet(unlinked, events, type, Undefined) ELSE unlinked`,
  `DispatchAbort(s, signal) ==
  LET events == PortField(s, signal, SV("events"))
      root == IF events = Undefined THEN Undefined ELSE HiddenGet(s, events, SV("abort"))
  IN IF root \\in {Absent, Undefined} THEN Ok(s, Undefined)
     ELSE IF HiddenGet(s, root, SV("next")) = Undefined THEN Ok(s, Undefined) ELSE
     LET target == Alloc(s, MakeObject(Null, "ordinary", [hostName |-> N("Event")]))
         event == StoppingProxy(HiddenSet(target.s, target.v, SV("target"), signal), target.v, N("Event"),
                                <<[trap |-> SV("get"), method |-> "abortEventGet"]>>)
     IN DispatchFrom(event.s, signal, Val(event), HiddenGet(event.s, root, SV("next")))`,
  // Node caches a listener's next before it runs the listener, and drops a once listener before it runs.
  `DispatchFrom(s, signal, event, node) ==
  IF node = Undefined THEN Ok(s, Undefined) ELSE
  LET next == HiddenGet(s, node, SV("next")) IN
  IF HiddenGet(s, node, SV("removed")) = True THEN DispatchFrom(s, signal, event, next) ELSE
  LET r == Call(IF HiddenGet(s, node, SV("once")) = True THEN UnlinkListener(s, node) ELSE s, HiddenGet(s, node, SV("listener")), signal, <<event>>)
  IN IF IsAbrupt(r) THEN ListenerThrowStop
     ELSE IF Val(r) \\in {Undefined, Null} THEN DispatchFrom(r.s, signal, event, next) ELSE
     LET then == GetValueProperty(r.s, Val(r), SV("then")) IN
     IF IsAbrupt(then) THEN ListenerThrowStop
     ELSE IF ~IsCallable(then.s, Val(then)) THEN DispatchFrom(then.s, signal, event, next) ELSE
     LET rejected == CreateBuiltinFunction(then.s, <<"Module", "listenerRejected">>, 1, <<>>, Empty)
         chained == Call(rejected.s, Val(then), Val(r), <<Undefined, Val(rejected)>>)
     IN IF IsAbrupt(chained) THEN ListenerThrowStop ELSE DispatchFrom(chained.s, signal, event, next)`,
  `ListenerThrowStop == Assert(FALSE, "tla-ts can't run an error that an abort listener throws, which Node throws again in a later tick")`,
  `AbortReason(s, reason) ==
  IF reason # Undefined THEN Ok(s, reason) ELSE DOMExceptionObject(s, [name |-> SV("AbortError"), message |-> SV("This operation was aborted"), code |-> IntV(20)])`,
  `DOMExceptionObject(s, fields) ==
  LET target == Alloc(s, MakeObject(Null, "ordinary", [hostName |-> N("DOMException")]))
  IN StoppingProxy(target.s, target.v, N("DOMException"), <<[trap |-> SV("get"), method |-> "domExceptionGet", data |-> fields]>>)`,
  `HostBufferConstructor(s, target) ==
  LET toString == HostMethod(s, N("toString"), 3, FALSE, N("Buffer"), "bufferToString", Empty)
      from == HostMethod(toString.s, N("from"), 3, FALSE, N("Buffer"), "bufferFrom", Val(toString))
  IN StoppingProxy(from.s, target, N("Buffer"), <<[trap |-> SV("get"), method |-> "bufferGet", data |-> Val(from)]>>)`,
  `ThrowInvalidCharacter(s, message) ==
  LET e == DOMExceptionObject(s, [name |-> SV("InvalidCharacterError"), message |-> Str(message), code |-> IntV(5)])
  IN ThrowValue(e.s, Val(e))`,
  `Base64Digit(u) ==
  CASE u >= 65 /\\ u <= 90 -> u - 65
    [] u >= 97 /\\ u <= 122 -> u - 71
    [] u >= 48 /\\ u <= 57 -> u + 4
    [] u = 43 -> 62
    [] u = 47 -> 63
    [] OTHER -> -1`,
  `Base64Unit(v) == CASE v < 26 -> v + 65 [] v < 52 -> v + 71 [] v < 62 -> v - 4 [] v = 62 -> 43 [] OTHER -> 47`,
  // Node's atob reports a lone last digit as not correctly encoded ahead of padding that doesn't fit.
  `Atob(s, units) ==
  LET data == SelectSeq(units, LAMBDA u : u \\notin {9, 10, 12, 13, 32})
      padding == CASE Len(data) >= 2 /\\ data[Len(data)] = 61 /\\ data[Len(data) - 1] = 61 -> 2
                   [] Len(data) >= 1 /\\ data[Len(data)] = 61 -> 1
                   [] OTHER -> 0
      digits == [i \\in 1..Len(data) - padding |-> Base64Digit(data[i])]
      n == Len(digits)
      D(i) == digits[i]
  IN IF \\E i \\in 1..n : digits[i] < 0 THEN ThrowInvalidCharacter(s, N("Invalid character"))
     ELSE IF n % 4 = 1 THEN ThrowInvalidCharacter(s, N("The string to be decoded is not correctly encoded."))
     ELSE IF padding > 0 /\\ (n + padding) % 4 # 0 THEN ThrowInvalidCharacter(s, N("Invalid character"))
     ELSE Ok(s, Str([j \\in 1..(n \\div 4) * 3 + (CASE n % 4 = 2 -> 1 [] n % 4 = 3 -> 2 [] OTHER -> 0) |->
                       LET k == 4 * ((j - 1) \\div 3) IN
                       CASE (j - 1) % 3 = 0 -> D(k + 1) * 4 + D(k + 2) \\div 16
                         [] (j - 1) % 3 = 1 -> (D(k + 2) % 16) * 16 + D(k + 3) \\div 4
                         [] OTHER -> (D(k + 3) % 4) * 64 + D(k + 4)]))`,
  `Btoa(s, units) ==
  LET n == Len(units)
      B(i) == IF i <= n THEN units[i] ELSE 0
  IN IF \\E i \\in 1..n : units[i] > 255 THEN ThrowInvalidCharacter(s, N("Invalid character"))
     ELSE Ok(s, Str([j \\in 1..4 * ((n + 2) \\div 3) |->
                       LET k == 3 * ((j - 1) \\div 4) IN
                       CASE (j - 1) % 4 = 0 -> Base64Unit(B(k + 1) \\div 4)
                         [] (j - 1) % 4 = 1 -> Base64Unit((B(k + 1) % 4) * 16 + B(k + 2) \\div 16)
                         [] (j - 1) % 4 = 2 -> IF k + 2 > n THEN 61 ELSE Base64Unit((B(k + 2) % 16) * 4 + B(k + 3) \\div 64)
                         [] OTHER -> IF k + 3 > n THEN 61 ELSE Base64Unit(B(k + 3) % 64)]))`,
  // Node marks every dependent signal aborted before it runs the listeners of any of them.
  `AbortSignalWith(s, signal, reason) ==
  LET marked == SetPortField(SetPortField(s, signal, SV("aborted"), True), signal, SV("reason"), reason)
      dependents == MarkDependents(marked, PortField(marked, signal, SV("dependents")), reason, <<>>)
      d == DispatchAbort(dependents.s, signal)
  IN IF IsAbrupt(d) THEN d ELSE DispatchEach(d.s, dependents.signals)`,
  `MarkDependents(s, node, reason, signals) ==
  IF node \\in {Absent, Undefined} THEN [s |-> s, signals |-> signals] ELSE
  LET dependent == HiddenGet(s, node, SV("value")) IN
  IF PortField(s, dependent, SV("aborted")) = True THEN MarkDependents(s, HiddenGet(s, node, SV("next")), reason, signals)
  ELSE MarkDependents(SetPortField(SetPortField(s, dependent, SV("reason"), reason), dependent, SV("aborted"), True),
                      HiddenGet(s, node, SV("next")), reason, Append(signals, dependent))`,
  `DispatchEach(s, signals) ==
  IF signals = <<>> THEN Ok(s, Undefined) ELSE
  LET d == DispatchAbort(s, Head(signals)) IN IF IsAbrupt(d) THEN d ELSE DispatchEach(d.s, Tail(signals))`,
  `AddLink(s, signal, key, value) ==
  LET head == PortField(s, signal, key) IN
  IF head \\in {Absent, Undefined} THEN LET node == NewLink(s, value) IN SetPortField(node.s, signal, key, Val(node))
  ELSE AppendLink(s, head, value)`,
  `AppendLink(s, node, value) ==
  IF HiddenGet(s, node, SV("value")) = value THEN s
  ELSE IF HiddenGet(s, node, SV("next")) = Undefined THEN LET link == NewLink(s, value) IN HiddenSet(link.s, node, SV("next"), Val(link))
  ELSE AppendLink(s, HiddenGet(s, node, SV("next")), value)`,
  `NewLink(s, value) ==
  LET node == OrdinaryObjectCreate(s, Null) IN Ok(HiddenFields(node.s, Val(node), <<<<SV("value"), value>>, <<SV("next"), Undefined>>>>), Val(node))`,
  // Node reads a sequence of signals as Web IDL does: no iterator close, and next read once.
  `SignalSequence(s, iterator, next, signals) ==
  LET r == Call(s, next, iterator, <<>>) IN
  IF IsAbrupt(r) THEN r ELSE IF ~IsObject(Val(r)) THEN SequenceStop ELSE
  LET done == Get(r.s, Val(r), SV("done")) IN
  IF IsAbrupt(done) THEN done ELSE IF ToBoolean(Val(done)) = True THEN Ok(done.s, signals) ELSE
  LET value == Get(done.s, Val(r), SV("value")) IN
  IF IsAbrupt(value) THEN value ELSE IF ~IsHostObject(value.s, Val(value), N("AbortSignal")) THEN SequenceStop
  ELSE SignalSequence(value.s, iterator, next, Append(signals, Val(value)))`,
  `SequenceStop == Assert(FALSE, "tla-ts can't throw Node's TypeError for an argument of AbortSignal.any that isn't a sequence of AbortSignals")`,
  `AnyFrom(s, result, signals) ==
  IF signals = <<>> THEN FollowSources(s, result, PortField(s, result, SV("sources"))) ELSE
  LET signal == Head(signals)
      sources == HiddenGet(s, O(s, signal).slots.target, SV("sources"))
  IN IF PortField(s, signal, SV("aborted")) = True
     THEN Ok(SetPortField(SetPortField(s, result, SV("aborted"), True), result, SV("reason"), PortField(s, signal, SV("reason"))), result)
     ELSE IF sources = Absent THEN AnyFrom(AddLink(s, result, SV("sources"), signal), result, Tail(signals))
     ELSE AnyFrom(AddSources(s, result, sources), result, Tail(signals))`,
  `AddSources(s, result, node) ==
  IF node = Undefined THEN s ELSE AddSources(AddLink(s, result, SV("sources"), HiddenGet(s, node, SV("value"))), result, HiddenGet(s, node, SV("next")))`,
  `FollowSources(s, result, node) ==
  IF node = Undefined THEN Ok(s, result)
  ELSE FollowSources(AddLink(s, HiddenGet(s, node, SV("value")), SV("dependents"), result), result, HiddenGet(s, node, SV("next")))`,
  `MessageChannelConstructor(s) ==
  LET f == Alloc(s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), <<"Module", "hostStop">>, 0, N("MessageChannel"), TRUE, N("MessageChannel"), s.realmId))
      post == HostMethod(f.s, N("postMessage"), 0, TRUE, N("MessagePort"), "portPostMessage", Empty)
      close == HostMethod(post.s, N("close"), 1, TRUE, N("MessagePort"), "portClose", Empty)
      methods == OrdinaryObjectCreate(close.s, Null)
      withPost == CreateDataProperty(methods.s, Val(methods), SV("postMessage"), Val(post))
      withClose == CreateDataProperty(withPost.s, Val(methods), SV("close"), Val(close))
  IN StoppingProxy(withClose.s, f.v, N("MessageChannel"),
                   <<[trap |-> SV("get"), method |-> "hostMethodGet", data |-> N("MessageChannel")],
                     [trap |-> SV("construct"), method |-> "messageChannelConstruct", data |-> Val(methods)]>>)`,
  `MessageChannelObject(s, methods) ==
  LET t1 == Alloc(s, MakeObject(Null, "ordinary", [hostName |-> N("MessagePort")]))
      t2 == Alloc(t1.s, MakeObject(Null, "ordinary", [hostName |-> N("MessagePort")]))
      traps == <<[trap |-> SV("get"), method |-> "messagePortGet", data |-> methods], [trap |-> SV("set"), method |-> "messagePortSet"]>>
      p1 == StoppingProxy(t2.s, t1.v, N("MessagePort"), traps)
      p2 == StoppingProxy(p1.s, t2.v, N("MessagePort"), traps)
      ports == SetPortFields(SetPortFields(p2.s, t1.v, Val(p2)), t2.v, Val(p1))
      c == Alloc(ports, MakeObject(Null, "ordinary", [hostName |-> N("MessageChannel")]))
      withPort1 == CreateDataProperty(c.s, c.v, SV("port1"), Val(p1))
      withPort2 == CreateDataProperty(withPort1.s, c.v, SV("port2"), Val(p2))
  IN StoppingProxy(withPort2.s, c.v, N("MessageChannel"), <<[trap |-> SV("get"), method |-> "messageChannelGet"]>>)`,
  `SetPortFields(s, target, peer) ==
  LET a == CreateDataProperty(s, target, SV("onmessage"), Null)
      frame == CreateDataProperty(a.s, target, SV("contextFrame"), s.contextFrame)
      b == CreateDataProperty(frame.s, target, SV("peer"), peer)
      c == CreateDataProperty(b.s, target, SV("started"), False)
  IN CreateDataProperty(c.s, target, SV("closed"), False).s`,
  `PortField(s, port, key) == OrdinaryGetOwnProperty(O(s, O(s, port).slots.target), key).value`,
  `SetPortField(s, port, key, value) == CreateDataProperty(s, O(s, port).slots.target, key, value).s`,
  // Whether a MessagePort of the heap listens and its channel is open, which keeps Node running.
  `IsPortListening(s) ==
  \\E i \\in 1..s.objs.size :
    LET o == HeapGet(s.objs, i) IN
    /\\ o.class = "ordinary" /\\ o.slots = [hostName |-> N("MessagePort")]
    /\\ OrdinaryGetOwnProperty(o, SV("started")).value = True /\\ OrdinaryGetOwnProperty(o, SV("closed")).value = False`,
  `IsHostView(s, receiver, target) ==
  IsObject(receiver) /\\ O(s, receiver).class = "proxy" /\\ O(s, receiver).slots.target = target`,
  `IsHostCode(s, o) == O(s, o).class = "builtin" /\\ O(s, o).slots.id[1] = "Module"`,
  `HostFunction(s, name) ==
  LET stop == Alloc(s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), <<"Module", "hostStop">>, 0, <<>>, FALSE, name, s.realmId))
  IN ProxyCreate(stop.s, stop.v, s.hostHandler)`,
  `ProcessObject(s) ==
  LET bigint == HostFunction(s, N("process.hrtime.bigint"))
      hrtimeTarget == Alloc(bigint.s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), <<"Module", "hostStop">>, 0, <<>>, FALSE,
                                                    N("process.hrtime"), s.realmId))
      hrtime == StoppingProxy(hrtimeTarget.s, hrtimeTarget.v, N("process.hrtime"),
                              <<[trap |-> SV("get"), method |-> "hrtimeGet", data |-> Val(bigint)]>>)
      o == OrdinaryObjectCreate(hrtime.s, Intrinsic(s, "ObjectPrototype"))
      proxy == StoppingProxy(o.s, Val(o), N("process"), <<[trap |-> SV("get"), method |-> "processGet"]>>)
      withHrtime == CreateDataProperty(proxy.s, Val(o), SV("hrtime"), Val(hrtime))
      load == HostMethod(withHrtime.s, N("getBuiltinModule"), 1, TRUE, N("getBuiltinModule"), "getBuiltinModule", Val(proxy))
      made == CreateDataProperty(load.s, Val(o), SV("getBuiltinModule"), Val(load))
      exit == HostMethod(made.s, N("exit"), 1, FALSE, N("process.exit"), "processExit", Empty)
      withExit == CreateDataProperty(exit.s, Val(o), SV("exit"), Val(exit))
  IN IF HostProcess("known") THEN ProcessFacts(withExit.s, Val(o), Val(proxy)) ELSE Ok(withExit.s, Val(proxy))`,
  // The process that Node gives a program it runs where the check runs.
  `ProcessFacts(s, o, proxy) ==
  LET argv == CreateArrayFromList(s, <<Str(HostProcess("execPath")), Str(HostProcess("entry"))>>)
      envTarget == OrdinaryObjectCreate(argv.s, Null)
      env == StoppingProxy(envTarget.s, Val(envTarget), N("process.env"),
                           <<[trap |-> SV("get"), method |-> "envGet"], [trap |-> SV("has"), method |-> "envHas"]>>)
      versions == OrdinaryObjectCreate(env.s, Intrinsic(s, "ObjectPrototype"))
      cwd == HostMethod(DefineReadOnly(versions.s, Val(versions), HostProcess("versions")), N("wrappedCwd"), 0, TRUE,
                        N("process.cwd"), "processCwd", Empty)
      stdin == HostStream(cwd.s, N("stdin"))
      stdout == HostStream(stdin.s, N("stdout"))
      stderr == HostStream(stdout.s, N("stderr"))
      d == DefineDataProperties(stderr.s, o,
             <<<<N("argv"), Val(argv)>>, <<N("env"), Val(env)>>, <<N("platform"), Str(HostProcess("platform"))>>,
               <<N("arch"), Str(HostProcess("arch"))>>, <<N("version"), Str(HostProcess("version"))>>,
               <<N("versions"), Val(versions)>>, <<N("cwd"), Val(cwd)>>, <<N("execPath"), Str(HostProcess("execPath"))>>,
               <<N("stdin"), Val(stdin)>>, <<N("stdout"), Val(stdout)>>, <<N("stderr"), Val(stderr)>>, <<N("exitCode"), Undefined>>>>)
  IN IF IsAbrupt(d) THEN d ELSE Ok(d.s, proxy)`,
  `DefineReadOnly(s, o, pairs) ==
  IF pairs = <<>> THEN s ELSE
  DefineReadOnly(DefinePropertyOrThrow(s, o, Str(Head(pairs)[1]), DataDesc(Str(Head(pairs)[2]), FALSE, TRUE, TRUE)).s, o, Tail(pairs))`,
  `HostStream(s, name) ==
  LET target == OrdinaryObjectCreate(s, Null)
  IN StoppingProxy(target.s, Val(target), N("process.") \\o name, <<[trap |-> SV("get"), method |-> "streamGet", data |-> name]>>)`,
  `ProcessKeys ==
  {SV("argv"), SV("env"), SV("platform"), SV("arch"), SV("version"), SV("versions"), SV("cwd"), SV("execPath"),
   SV("stdin"), SV("stdout"), SV("stderr"), SV("exitCode")}`,
  `VaryingProcessKeys ==
  {SV("pid"), SV("ppid"), SV("uptime"), SV("memoryUsage"), SV("cpuUsage"), SV("threadCpuUsage"), SV("resourceUsage"),
   SV("availableMemory"), SV("constrainedMemory")}`,
  `RequireProcess(s) ==
  LET own == OrdinaryGetOwnProperty(O(s, Intrinsic(s, "GlobalObject")), SV("process")) IN
  IF own = Absent \\/ ~IsAccessorDescriptor(own) \\/ ~IsObject(own.get) \\/ O(s, own.get).class # "builtin"
     \\/ O(s, own.get).slots.id # <<"Module", "hostGlobal">>
  THEN HostStop(N("process")) ELSE Ok(s, O(s, own.get).slots.data)`,
  `EnvironmentEntry(key) ==
  LET env == HostProcess("env")
      found == {i \\in DOMAIN env : env[i][1] = key.value}
  IN IF found = {} THEN [isSet |-> FALSE] ELSE [isSet |-> TRUE, value |-> env[CHOOSE i \\in found : TRUE][2]]`,
  `AsyncHooksModule(s) ==
  IF 0 \\in DOMAIN s.required THEN Get(s, s.required[0].module, SV("exports")) ELSE
  LET run == HostMethod(s, N("runInAsyncScope"), 2, FALSE, N("AsyncResource"), "asyncRun", Empty)
      destroy == HostMethod(run.s, N("emitDestroy"), 0, FALSE, N("AsyncResource"), "asyncDestroy", Empty)
      resource == Alloc(destroy.s, BuiltinObject(Intrinsic(destroy.s, "FunctionPrototype"), <<"Module", "asyncResource">>, 1,
                                                 N("AsyncResource"), TRUE, [run |-> Val(run), destroy |-> Val(destroy)], destroy.s.realmId))
      resourceProxy == StoppingProxy(resource.s, resource.v, N("AsyncResource"),
                                     <<[trap |-> SV("get"), method |-> "asyncResourceClassGet"],
                                       [trap |-> SV("construct"), method |-> "asyncResourceConstruct"]>>)
      hooks == OrdinaryObjectCreate(resourceProxy.s, Null)
      withResource == CreateDataProperty(hooks.s, Val(hooks), SV("AsyncResource"), Val(resourceProxy))
      storage == Alloc(withResource.s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), <<"Module", "hostStop">>, 0, <<>>, TRUE,
                                                     N("AsyncLocalStorage"), s.realmId))
      storageProxy == StoppingProxy(storage.s, storage.v, N("AsyncLocalStorage"),
                                    <<[trap |-> SV("construct"), method |-> "asyncLocalStorageConstruct"],
                                      [trap |-> SV("get"), method |-> "asyncLocalStorageClassGet"]>>)
      withStorage == CreateDataProperty(storageProxy.s, Val(hooks), SV("AsyncLocalStorage"), Val(storageProxy))
      hooksProxy == StoppingProxy(withStorage.s, Val(hooks), N("async_hooks"), <<[trap |-> SV("get"), method |-> "asyncHooksGet"]>>)
  IN HoldModule(hooksProxy.s, 0, Val(hooksProxy))`,
  `HeadersConstructor(s) ==
  LET f == Alloc(s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), <<"Module", "hostStop">>, 0, N("Headers"), TRUE, N("Headers"), s.realmId))
  IN StoppingProxy(f.s, f.v, N("Headers"), <<[trap |-> SV("get"), method |-> "hostMethodGet", data |-> N("Headers")],
                                           [trap |-> SV("construct"), method |-> "headersConstruct"]>>)`,
  `HeadersMethods(s) ==
  IF HiddenGet(s, s.hostHandler, SV("headersMethods")) # Absent THEN s ELSE
  LET methods == OrdinaryObjectCreate(s, Null)
      append == CreateBuiltinFunction(methods.s, <<"Module", "headersAppend">>, 2, N("append"), Empty)
      delete == CreateBuiltinFunction(append.s, <<"Module", "headersDelete">>, 1, N("delete"), Empty)
      get == CreateBuiltinFunction(delete.s, <<"Module", "headersGetValue">>, 1, N("get"), Empty)
      has == CreateBuiltinFunction(get.s, <<"Module", "headersHas">>, 1, N("has"), Empty)
      set == CreateBuiltinFunction(has.s, <<"Module", "headersSet">>, 2, N("set"), Empty)
      getSetCookie == CreateBuiltinFunction(set.s, <<"Module", "headersGetSetCookie">>, 0, N("getSetCookie"), Empty)
      keys == CreateBuiltinFunction(getSetCookie.s, <<"Module", "headersKeys">>, 0, N("keys"), Empty)
      values == CreateBuiltinFunction(keys.s, <<"Module", "headersValues">>, 0, N("values"), Empty)
      entries == CreateBuiltinFunction(values.s, <<"Module", "headersEntries">>, 0, N("entries"), Empty)
      forEach == CreateBuiltinFunction(entries.s, <<"Module", "headersForEach">>, 1, N("forEach"), Empty)
      next == CreateBuiltinFunction(forEach.s, <<"Module", "headersNext">>, 0, N("next"), Empty)
      filled == HiddenFields(next.s, Val(methods), <<<<SV("append"), Val(append)>>, <<SV("delete"), Val(delete)>>, <<SV("get"), Val(get)>>,
                                                     <<SV("has"), Val(has)>>, <<SV("set"), Val(set)>>, <<SV("getSetCookie"), Val(getSetCookie)>>,
                                                     <<SV("keys"), Val(keys)>>, <<SV("values"), Val(values)>>, <<SV("entries"), Val(entries)>>,
                                                     <<SV("forEach"), Val(forEach)>>, <<SV("next"), Val(next)>>>>)
  IN HiddenSet(filled, s.hostHandler, SV("headersMethods"), Val(methods))`,
  `HeadersMethod(s, key) == HiddenGet(s, HiddenGet(s, s.hostHandler, SV("headersMethods")), key)`,
  `IsHeaders(s, v) == IsHostObject(s, v, N("Headers"))`,
  `HeadersObject(s, pairs, cookies) ==
  LET target == Alloc(HeadersMethods(s), MakeObject(Null, "ordinary", [hostName |-> N("Headers")]))
      held == HeadersWith(target.s, target.v, pairs, cookies)
  IN StoppingProxy(held, target.v, N("Headers"), <<[trap |-> SV("get"), method |-> "headersGet"]>>)`,
  `HeadersWith(s, target, pairs, cookies) ==
  LET p == CreateArrayFromList(s, pairs)
      c == CreateArrayFromList(p.s, cookies)
  IN HiddenFields(c.s, target, <<<<SV("pairs"), Val(p)>>, <<SV("cookies"), Val(c)>>>>)`,
  `HeadersPairs(s, h) == Val(CreateListFromArrayLike(s, HiddenGet(s, O(s, h).slots.target, SV("pairs")), "all"))`,
  `HeadersCookies(s, h) == Val(CreateListFromArrayLike(s, HiddenGet(s, O(s, h).slots.target, SV("cookies")), "all"))`,
  `HeaderIndex(pairs, name) == {i \\in DOMAIN pairs : i % 2 = 1 /\\ pairs[i] = name}`,
  `HeadersAdd(s, h, name, value, isAppend) ==
  LET pairs == HeadersPairs(s, h)
      cookies == HeadersCookies(s, h)
      found == HeaderIndex(pairs, Str(name))
      i == CHOOSE i \\in found : TRUE
      before == Cardinality({j \\in DOMAIN pairs : j % 2 = 1 /\\ CodeUnitLess(pairs[j].value, name)})
      joined == pairs[i + 1].value \\o (IF name = N("cookie") THEN N("; ") ELSE N(", ")) \\o value
      next == CASE found = {} -> SubSeq(pairs, 1, 2 * before) \\o <<Str(name), Str(value)>> \\o SubSeq(pairs, 2 * before + 1, Len(pairs))
                [] isAppend -> [pairs EXCEPT ![i + 1] = Str(joined)]
                [] OTHER -> [pairs EXCEPT ![i + 1] = Str(value)]
  IN HeadersWith(s, O(s, h).slots.target, next,
                 CASE name # N("set-cookie") -> cookies [] isAppend -> Append(cookies, Str(value)) [] OTHER -> <<Str(value)>>)`,
  `HeadersRemove(s, h, name) ==
  LET pairs == HeadersPairs(s, h)
      found == HeaderIndex(pairs, Str(name))
      i == CHOOSE i \\in found : TRUE
  IN IF found = {} THEN s
     ELSE HeadersWith(s, O(s, h).slots.target, SubSeq(pairs, 1, i - 1) \\o SubSeq(pairs, i + 2, Len(pairs)),
                      IF name = N("set-cookie") THEN <<>> ELSE HeadersCookies(s, h))`,
  `HeadersEntries(s, h) ==
  LET pairs == HeadersPairs(s, h)
      cookies == HeadersCookies(s, h)
      plain == [i \\in 1..Len(pairs) \\div 2 |-> <<pairs[2 * i - 1], pairs[2 * i]>>]
      found == {i \\in DOMAIN plain : plain[i][1] = SV("set-cookie")}
      k == CHOOSE i \\in found : TRUE
  IN IF found = {} \\/ Len(cookies) <= 1 THEN plain
     ELSE SubSeq(plain, 1, k - 1) \\o [j \\in DOMAIN cookies |-> <<SV("set-cookie"), cookies[j]>>] \\o SubSeq(plain, k + 1, Len(plain))`,
  `IsHeaderName(units) ==
  /\\ units # <<>>
  /\\ \\A i \\in DOMAIN units : \\/ units[i] \\in 48..57 \\/ units[i] \\in 65..90 \\/ units[i] \\in 97..122
                             \\/ units[i] \\in {33, 35, 36, 37, 38, 39, 42, 43, 45, 46, 94, 95, 96, 124, 126}`,
  `HeaderLowercase(units) == [i \\in DOMAIN units |-> IF units[i] \\in 65..90 THEN units[i] + 32 ELSE units[i]]`,
  `HeaderValueNormalize(units) ==
  LET kept == {i \\in DOMAIN units : units[i] \\notin {9, 10, 13, 32}}
  IN IF kept = {} THEN <<>> ELSE SubSeq(units, CHOOSE i \\in kept : \\A j \\in kept : i <= j, CHOOSE i \\in kept : \\A j \\in kept : i >= j)`,
  `HeaderInvalid(s, prefix, units, type) ==
  ThrowMessage(s, "TypeError", prefix \\o N(": \\"") \\o units \\o N("\\" is an invalid header ") \\o type \\o N("."))`,
  `HeadersArity(s, prefix, min, length) ==
  ThrowMessage(s, "TypeError", prefix \\o N(": ") \\o IntUnits(min) \\o (IF min = 1 THEN N(" argument") ELSE N(" arguments")) \\o N(" required, but")
                               \\o (IF length = 0 THEN <<>> ELSE N(" only")) \\o N(" ") \\o IntUnits(length) \\o N(" found."))`,
  `ByteString(s, v, prefix, argument) ==
  IF IsSymbol(v) THEN ThrowMessage(s, "TypeError", prefix \\o N(": ") \\o argument \\o N(" is a symbol, which cannot be converted to a ByteString."))
  ELSE LET str == ToStr(s, v) IN
  IF IsAbrupt(str) THEN str ELSE
  LET units == Val(str).value
      wide == {i \\in DOMAIN units : units[i] > 255}
      i == CHOOSE i \\in wide : \\A j \\in wide : i <= j
  IN IF wide = {} THEN str
     ELSE ThrowMessage(str.s, "TypeError", N("Cannot convert argument to a ByteString because the character at index ") \\o IntUnits(i - 1)
                                          \\o N(" has a value of ") \\o IntUnits(units[i]) \\o N(" which is greater than 255."))`,
  `HeadersAppend(s, h, name, value, prefix, isAppend) ==
  LET normal == HeaderValueNormalize(value) IN
  IF ~IsHeaderName(name) THEN HeaderInvalid(s, prefix, name, N("name"))
  ELSE IF \\E i \\in DOMAIN normal : normal[i] \\in {0, 10, 13} THEN HeaderInvalid(s, prefix, normal, N("value"))
  ELSE Ok(HeadersAdd(s, h, HeaderLowercase(name), normal, isAppend), Undefined)`,
  `HeadersRecord(s, init, keys, pairs, prefix, argument) ==
  IF keys = <<>> THEN Ok(s, pairs) ELSE
  LET key == Head(keys) IN
  IF IsSymbol(key) THEN HostStop(N("Headers"))
  ELSE IF key = SV("__proto__") THEN Assert(FALSE, "tla-ts can't run Node's Headers on a header named __proto__, which it drops")
  ELSE LET name == ByteString(s, key, prefix, <<>>)
           value == IF IsAbrupt(name) THEN name ELSE Get(name.s, init, key)
           text == IF IsAbrupt(value) THEN value ELSE ByteString(value.s, Val(value), prefix, argument \\o N("[\\"") \\o key.value \\o N("\\"]"))
       IN IF IsAbrupt(text) THEN text ELSE HeadersRecord(text.s, init, Tail(keys), pairs \\o <<<<key.value, Val(text).value>>>>, prefix, argument)`,
  `HeadersInit(s, init, prefix, argument) ==
  IF ~IsObject(init)
  THEN ThrowMessage(s, "TypeError", N("Headers constructor: Argument 1 could not be converted to one of: sequence<sequence<ByteString>>, record<ByteString, ByteString>."))
  ELSE LET iterator == Get(s, init, SymIterator) IN
  IF IsAbrupt(iterator) THEN iterator
  ELSE IF IsHeaders(iterator.s, init) /\\ Val(iterator) = HeadersMethod(iterator.s, SV("entries")) THEN Ok(iterator.s, [from |-> init])
  ELSE IF IsCallable(iterator.s, Val(iterator)) \\/ O(iterator.s, init).class = "proxy" THEN HostStop(N("Headers")) ELSE
  LET keys == OwnPropertyKeys(iterator.s, init)
      pairs == IF IsAbrupt(keys) THEN keys ELSE HeadersRecord(keys.s, init, Val(keys), <<>>, prefix, argument)
  IN IF IsAbrupt(pairs) THEN pairs ELSE Ok(pairs.s, [pairs |-> Val(pairs)])`,
  `HeadersInitFill(s, h, init) ==
  IF "from" \\in DOMAIN init
  THEN Ok(HeadersWith(s, O(s, h).slots.target, HeadersPairs(s, init.from), HeadersCookies(s, init.from)), h)
  ELSE HeadersFill(s, h, init.pairs)`,
  `HeadersFill(s, h, pairs) ==
  IF pairs = <<>> THEN Ok(s, h) ELSE
  LET r == HeadersAppend(s, h, Head(pairs)[1], Head(pairs)[2], N("Headers.append"), TRUE) IN
  IF IsAbrupt(r) THEN r ELSE HeadersFill(r.s, h, Tail(pairs))`,
  `HeadersIterator(s, h, kind) ==
  LET target == Alloc(s, MakeObject(Null, "ordinary", [hostName |-> N("Headers Iterator")]))
      held == HiddenFields(target.s, target.v, <<<<SV("headers"), h>>, <<SV("kind"), Str(kind)>>, <<SV("index"), IntV(0)>>>>)
  IN StoppingProxy(held, target.v, N("Headers Iterator"), <<[trap |-> SV("get"), method |-> "headersIteratorGet"]>>)`,
  `IsIntrinsicSort(s) ==
  LET d == OrdinaryGetOwnProperty(O(s, Intrinsic(s, "ArrayPrototype")), SV("sort"))
  IN d # Absent /\\ IsDataDescriptor(d) /\\ IsObject(d.value) /\\ O(s, d.value).class = "builtin" /\\ O(s, d.value).slots.id = <<"Array", "sort">>`,
  `HeadersEach(s, it, fn, thisArg, h) ==
  LET step == IteratorStepValue(s, it) IN
  IF IsAbrupt(step) THEN step ELSE IF Val(step).done THEN Ok(step.s, Undefined)
  ELSE IF ~IsObject(Val(step).value) THEN HostStop(N("Headers"))
  ELSE LET pair == Val(step).value
           key == Get(step.s, pair, SV("0"))
           value == IF IsAbrupt(key) THEN key ELSE Get(key.s, pair, SV("1"))
           call == IF IsAbrupt(value) THEN value ELSE Get(value.s, fn, SV("call"))
           r == CASE IsAbrupt(call) -> call
                  [] ~IsCallable(call.s, Val(call)) -> HostStop(N("Headers"))
                  [] OTHER -> Call(call.s, Val(call), fn, <<thisArg, Val(value), Val(key), h>>)
       IN IF IsAbrupt(r) THEN IteratorClose(r.s, Val(step).iterator, r.c) ELSE HeadersEach(r.s, Val(step).iterator, fn, thisArg, h)`,
  `ResponseConstructor(s) ==
  LET f == Alloc(s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), <<"Module", "hostStop">>, 0, N("Response"), TRUE, N("Response"), s.realmId))
  IN StoppingProxy(f.s, f.v, N("Response"), <<[trap |-> SV("get"), method |-> "hostMethodGet", data |-> N("Response")],
                                            [trap |-> SV("construct"), method |-> "responseConstruct"]>>)`,
  `ResponseMethods(s) ==
  IF HiddenGet(s, s.hostHandler, SV("responseMethods")) # Absent THEN s ELSE
  LET methods == OrdinaryObjectCreate(s, Null)
      text == CreateBuiltinFunction(methods.s, <<"Module", "responseText">>, 0, N("text"), Empty)
      json == CreateBuiltinFunction(text.s, <<"Module", "responseJson">>, 0, N("json"), Empty)
      target == Alloc(json.s, MakeObject(Null, "ordinary", [hostName |-> N("Response.prototype")]))
      prototype == StoppingProxy(target.s, target.v, N("Response"),
                                 <<[trap |-> SV("getPrototypeOf"), method |-> "hostGlobal", data |-> Intrinsic(s, "ObjectPrototype")]>>)
      filled == HiddenFields(prototype.s, Val(methods), <<<<SV("text"), Val(text)>>, <<SV("json"), Val(json)>>, <<SV("prototype"), Val(prototype)>>>>)
  IN HiddenSet(filled, s.hostHandler, SV("responseMethods"), Val(methods))`,
  `ResponseInitGet(s, init, key) == IF IsNullish(init) THEN Ok(s, Undefined) ELSE Get(s, init, key)`,
  `ResponseFromInit(s, body, init) ==
  LET headers == ResponseInitGet(s, init, SV("headers"))
      converted == CASE IsAbrupt(headers) -> headers
                     [] Val(headers) = Undefined -> Ok(headers.s, [pairs |-> <<>>])
                     [] OTHER -> HeadersInit(headers.s, Val(headers), N("undefined"), N("undefined.headers"))
      status == IF IsAbrupt(converted) THEN converted ELSE ResponseInitGet(converted.s, init, SV("status"))
  IN IF IsAbrupt(status) THEN status
     ELSE IF Val(status) # Undefined /\\ ~(IsNumber(Val(status)) /\\ Val(status).value.k = "int" /\\ Val(status).value.i \\in 0..65535)
     THEN Assert(FALSE, "tla-ts can't convert a Response status other than an integer from 0 to 65535")
     ELSE LET statusText == ResponseInitGet(status.s, init, SV("statusText"))
              reason == CASE IsAbrupt(statusText) -> statusText
                          [] Val(statusText) = Undefined -> Ok(statusText.s, EmptyStr)
                          [] OTHER -> ByteString(statusText.s, Val(statusText), N("undefined"), N("undefined.statusText"))
          IN IF IsAbrupt(reason) THEN reason
             ELSE ResponseCreate(reason.s, body, IF Val(status) = Undefined THEN 200 ELSE Val(status).value.i, Val(reason).value, Val(converted))`,
  `ResponseCreate(s, body, status, reason, headers) ==
  LET h == HeadersObject(s, <<>>, <<>>)
      filled == HeadersInitFill(h.s, Val(h), headers)
      typed == IF body = Null \\/ HeaderIndex(HeadersPairs(filled.s, Val(h)), SV("content-type")) # {} THEN filled.s
               ELSE HeadersAdd(filled.s, Val(h), N("content-type"), N("text/plain;charset=UTF-8"), TRUE)
      target == Alloc(ResponseMethods(typed), MakeObject(Null, "ordinary", [hostName |-> N("Response")]))
      held == HiddenFields(target.s, target.v, <<<<SV("status"), IntV(status)>>, <<SV("statusText"), Str(reason)>>, <<SV("headers"), Val(h)>>,
                                                  <<SV("body"), body>>, <<SV("used"), False>>, <<SV("started"), False>>, <<SV("pending"), Undefined>>>>)
      start == CreateBuiltinFunction(held, <<"Module", "responseStart">>, 0, <<>>, target.v)
      queued == IF body = Null THEN held ELSE EnqueueJob(start.s, [kind |-> "microtask", callback |-> Val(start), contextFrame |-> s.contextFrame])
  IN CASE status < 200 \\/ status > 599 -> ThrowMessage(s, "RangeError", N("init[\\"status\\"] must be in the range of 200 to 599, inclusive."))
       [] \\E i \\in DOMAIN reason : ~(reason[i] = 9 \\/ reason[i] \\in 32..126 \\/ reason[i] \\in 128..255) -> ThrowMessage(s, "TypeError", N("Invalid statusText"))
       [] IsAbrupt(filled) -> filled
       [] body # Null /\\ status \\in {101, 204, 205, 304} ->
            ThrowMessage(filled.s, "TypeError", N("Response constructor: Invalid response status code ") \\o IntUnits(status))
       [] OTHER -> StoppingProxy(queued, target.v, N("Response"),
                                 <<[trap |-> SV("get"), method |-> "responseGet"],
                                   [trap |-> SV("getPrototypeOf"), method |-> "hostGlobal",
                                    data |-> HiddenGet(queued, HiddenGet(queued, queued.hostHandler, SV("responseMethods")), SV("prototype"))]>>)`,
  `ResponseDecode(units) ==
  LET once == IF units # <<>> /\\ units[1] = 65279 THEN Tail(units) ELSE units
  IN IF once # <<>> /\\ once[1] = 65279 THEN Tail(once) ELSE once`,
  `ResponseSettle(s, units, isJson, resolve, reject) ==
  LET text == Str(ResponseDecode(units))
      json == Get(s, Intrinsic(s, "GlobalObject"), SV("JSON"))
      parse == IF IsAbrupt(json) \\/ ~IsObject(Val(json)) THEN json ELSE Get(json.s, Val(json), SV("parse"))
      value == CASE ~isJson -> Ok(s, text)
                 [] IsAbrupt(parse) -> parse
                 [] ~IsObject(Val(json)) \\/ ~IsCallable(parse.s, Val(parse)) -> Assert(FALSE, "tla-ts can't run Node's Response.json without a JSON.parse function")
                 [] OTHER -> Call(parse.s, Val(parse), Val(json), <<text>>)
  IN IF IsAbrupt(value) THEN Call(value.s, reject, Undefined, <<value.c.value>>) ELSE Call(value.s, resolve, Undefined, <<Val(value)>>)`,
  `StorageMethods(s) ==
  IF HiddenGet(s, s.hostHandler, SV("storageMethods")) # Absent THEN s ELSE
  LET methods == OrdinaryObjectCreate(s, Null)
      run == CreateBuiltinFunction(methods.s, <<"Module", "storageRun">>, 2, N("run"), Empty)
      getStore == CreateBuiltinFunction(run.s, <<"Module", "storageGetStore">>, 0, N("getStore"), Empty)
      enterWith == CreateBuiltinFunction(getStore.s, <<"Module", "storageEnterWith">>, 1, N("enterWith"), Empty)
      exit == CreateBuiltinFunction(enterWith.s, <<"Module", "storageExit">>, 1, N("exit"), Empty)
      disable == CreateBuiltinFunction(exit.s, <<"Module", "storageDisable">>, 0, N("disable"), Empty)
      bind == CreateBuiltinFunction(disable.s, <<"Module", "storageBind">>, 1, N("bind"), Empty)
      snapshot == CreateBuiltinFunction(bind.s, <<"Module", "storageSnapshot">>, 0, N("snapshot"), Empty)
      filled == HiddenFields(snapshot.s, Val(methods), <<<<SV("run"), Val(run)>>, <<SV("getStore"), Val(getStore)>>,
                                                         <<SV("enterWith"), Val(enterWith)>>, <<SV("exit"), Val(exit)>>,
                                                         <<SV("disable"), Val(disable)>>, <<SV("bind"), Val(bind)>>,
                                                         <<SV("snapshot"), Val(snapshot)>>>>)
  IN HiddenSet(filled, s.hostHandler, SV("storageMethods"), Val(methods))`,
  `StorageMethod(s, key) == HiddenGet(s, HiddenGet(s, s.hostHandler, SV("storageMethods")), key)`,
  `IsStorage(s, v) == IsHostObject(s, v, N("AsyncLocalStorage"))`,
  `FrameEntries(s, frame) == IF frame = Undefined THEN <<>> ELSE Val(CreateListFromArrayLike(s, HiddenGet(s, frame, SV("entries")), "all"))`,
  `FrameIndex(entries, storage) == {i \\in DOMAIN entries : i % 2 = 1 /\\ entries[i] = storage}`,
  `StoreOf(s, storage) ==
  LET entries == FrameEntries(s, s.contextFrame)
      found == FrameIndex(entries, storage)
  IN IF found = {} THEN HiddenGet(s, O(s, storage).slots.target, SV("defaultValue")) ELSE entries[(CHOOSE i \\in found : TRUE) + 1]`,
  `EnterWith(s, storage, data) ==
  LET entries == FrameEntries(s, s.contextFrame)
      found == FrameIndex(entries, storage)
      list == CreateArrayFromList(s, IF found = {} THEN entries \\o <<storage, data>> ELSE [entries EXCEPT ![(CHOOSE i \\in found : TRUE) + 1] = data])
      frame == OrdinaryObjectCreate(list.s, Null)
  IN [HiddenSet(frame.s, Val(frame), SV("entries"), Val(list)) EXCEPT !.contextFrame = Val(frame)]`,
  // Node's disable deletes the storage from the frame itself, which every job and task that holds the frame shares.
  `DisableStorage(s, storage) ==
  LET entries == FrameEntries(s, s.contextFrame)
      kept == SelectSeq([i \\in DOMAIN entries |-> i], LAMBDA i : entries[i - ((i + 1) % 2)] # storage)
      list == CreateArrayFromList(s, [i \\in DOMAIN kept |-> entries[kept[i]]])
  IN IF FrameIndex(entries, storage) = {} THEN s ELSE HiddenSet(list.s, s.contextFrame, SV("entries"), Val(list))`,
  `StorageRun(s, storage, data, fn, args) ==
  LET prior == StoreOf(s, storage) IN
  IF ~IsCallable(s, fn) THEN Assert(FALSE, "tla-ts can't throw V8's TypeError for a callback of AsyncLocalStorage's run that isn't a function")
  ELSE IF SameValue(prior, data) THEN Call(s, fn, Null, args) ELSE
  LET r == Call(EnterWith(s, storage, data), fn, Null, args) IN
  IF IsExiting(r.s) THEN r ELSE [r EXCEPT !.s = EnterWith(r.s, storage, prior)]`,
  `InContextFrame(s, frame, f, this, args) ==
  LET r == Call([s EXCEPT !.contextFrame = frame], f, this, args) IN [r EXCEPT !.s.contextFrame = s.contextFrame]`,
  `StorageBound(s, fn, length, name) ==
  LET f == Alloc(s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), <<"Module", "hostStop">>, length, N("bound"), TRUE, name, s.realmId))
      held == HiddenFields(f.s, f.v, <<<<SV("fn"), fn>>, <<SV("contextFrame"), s.contextFrame>>>>)
  IN StoppingProxy(held, f.v, name, <<[trap |-> SV("get"), method |-> "storageBoundGet", data |-> name], [trap |-> SV("apply"), method |-> "storageBound"]>>)`,
  `BuiltinModule(s, k, name, allowed, isFunction) ==
  IF k \\in DOMAIN s.required THEN Get(s, s.required[k].module, SV("exports")) ELSE
  LET target == IF isFunction
                THEN LET a == Alloc(s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), <<"Module", "hostStop">>, 0, <<>>, TRUE, name, s.realmId))
                     IN Ok(a.s, a.v)
                ELSE OrdinaryObjectCreate(s, Null)
      proxy == StoppingProxy(target.s, Val(target), name, allowed)
  IN HoldModule(proxy.s, k, Val(proxy))`,
  `UtilModule(s) == BuiltinModule(s, -1, N("util"), <<[trap |-> SV("get"), method |-> "utilGet"]>>, FALSE)`,
  `HoldModule(s, k, exports) ==
  LET module == OrdinaryObjectCreate(s, Intrinsic(s, "ObjectPrototype"))
      made == CreateDataProperty(module.s, Val(module), SV("exports"), exports)
  IN Ok([made.s EXCEPT !.required = (k :> [module |-> Val(module), loaded |-> TRUE]) @@ @], exports)`,
  `PerformanceObject(s) ==
  LET o == OrdinaryObjectCreate(s, Intrinsic(s, "ObjectPrototype"))
      now == HostMethod(o.s, N("now"), 0, FALSE, N("performance.now"), "performanceNow", Val(o))
  IN Ok(CreateDataProperty(now.s, Val(o), SV("now"), Val(now)).s, Val(o))`,
  `HostPrototype(s, f, name) ==
  LET o == OrdinaryObjectCreate(s, Intrinsic(s, "ObjectPrototype"))
      methods == IF name # N("AbortController") THEN o.s ELSE
                 LET abort == CreateBuiltinFunction(o.s, <<"Module", "controllerAbort">>, 0, N("abort"), Empty)
                 IN CreateDataProperty(abort.s, Val(o), SV("abort"), Val(abort)).s
      prototype == StoppingProxy(methods, Val(o), name, <<>>)
      d == DefinePropertyOrThrow(prototype.s, f, SV("prototype"), DataDesc(Val(prototype), FALSE, FALSE, FALSE))
  IN HostStatics(d.s, f, name)`,
  `HostStatics(s, f, name) ==
  IF name # N("AbortSignal") THEN Ok(s, f) ELSE
  LET abort == CreateBuiltinFunction(s, <<"Module", "signalAbort">>, 0, N("abort"), Empty)
      timeout == CreateBuiltinFunction(abort.s, <<"Module", "signalTimeout">>, 1, N("timeout"), Empty)
      any == CreateBuiltinFunction(timeout.s, <<"Module", "signalAny">>, 1, N("any"), Empty)
      d == DefineHostStatics(any.s, f, <<<<SV("abort"), Val(abort)>>, <<SV("timeout"), Val(timeout)>>, <<SV("any"), Val(any)>>>>)
  IN IF IsAbrupt(d) THEN d ELSE Ok(d.s, f)`,
  `DefineHostStatics(s, f, pairs) ==
  IF pairs = <<>> THEN Ok(s, Empty) ELSE
  LET d == DefinePropertyOrThrow(s, f, Head(pairs)[1], DataDesc(Head(pairs)[2], TRUE, FALSE, TRUE))
  IN IF IsAbrupt(d) THEN d ELSE DefineHostStatics(d.s, f, Tail(pairs))`,
  `HostMethod(s, name, length, isConstructor, stopName, method, data) ==
  LET f == Alloc(s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), <<"Module", "hostStop">>, length, name, isConstructor, stopName, s.realmId))
  IN StoppingProxy(f.s, f.v, stopName, <<[trap |-> SV("get"), method |-> "hostMethodGet", data |-> stopName],
                                           [trap |-> SV("apply"), method |-> method, data |-> data]>>)`,
  `ConsoleObject(s) ==
  LET o == OrdinaryObjectCreate(s, Intrinsic(s, "ObjectPrototype"))
      run == HostMethod(o.s, N("run"), 0, TRUE, N("console task's run"), "taskRun", Empty)
      createTask == CreateBuiltinFunction(run.s, <<"Module", "createTask">>, 0, N("createTask"), Val(run))
      made == CreateDataProperty(createTask.s, Val(o), SV("createTask"), Val(createTask))
  IN Ok(ConsoleMethods(made.s, Val(o), <<N("log"), N("info"), N("debug"), N("warn"), N("error"), N("timeStamp"),
                                         N("group"), N("groupCollapsed"), N("groupEnd")>>), Val(o))`,
  `ConsoleMethods(s, o, names) ==
  IF names = <<>> THEN s ELSE
  LET f == CreateBuiltinFunction(s, <<"Module", "consoleWrite">>, 0, Head(names), Empty) IN
  ConsoleMethods(CreateDataProperty(f.s, o, Str(Head(names)), Val(f)).s, o, Tail(names))`,
  `Require(s, referrer, id) ==
  IF id \\in {SV("node:async_hooks"), SV("async_hooks")} THEN AsyncHooksModule(s)
  ELSE IF id \\in {SV("node:util"), SV("util")} THEN UtilModule(s)
  ELSE IF id \\in {SV("node:crypto"), SV("crypto")} THEN BuiltinModule(s, -2, N("crypto"), <<>>, FALSE)
  ELSE IF id \\in {SV("node:stream"), SV("stream")} /\\ id.value \\notin DOMAIN ModuleNode(referrer).targets
  THEN BuiltinModule(s, -3, N("stream"), <<>>, TRUE)
  ELSE IF id \\in {SV("node:process"), SV("process")} THEN RequireProcess(s)
  ELSE IF ~IsString(id) THEN Assert(FALSE, "tla-ts can't require a module other than a file that a string names")
  ELSE IF id.value \\in ModuleNode(referrer).missing THEN RequireNotFound(s, referrer, id.value)
  ELSE IF id.value \\notin DOMAIN ModuleNode(referrer).targets
  THEN Assert(FALSE, "tla-ts can't load the module " \\o UnitsText(id.value))
  ELSE RequireFile(s, ModuleNode(referrer).targets[id.value], referrer)`,
  `RequireNotFound(s, referrer, request) ==
  LET stackFiles == RequireStack(s, referrer)
      a == Alloc(s, MakeObject(Obj(s.realm["ErrorPrototype"]), "error", [data |-> Empty]))
      m == CreateMethodProperty(InstallStack(a.s, a.v), a.v, SV("message"),
             Str(N("Cannot find module '") \\o request \\o <<39, 10>> \\o N("Require stack:") \\o RequireStackText(stackFiles)))
      coded == CreateDataProperty(m.s, a.v, SV("code"), SV("MODULE_NOT_FOUND"))
      listed == CreateArrayFromList(coded.s, MapSeq(stackFiles, LAMBDA u : Str(u)))
      withStack == CreateDataProperty(listed.s, a.v, SV("requireStack"), Val(listed))
      wrapper == IF s.callers = Null \\/ s.callers.next = Null THEN Null ELSE s.callers.next.next
      topLevel == IF wrapper = Null \\/ s.task.kind # "main" THEN FALSE ELSE
        LET f == O(s, wrapper.f) IN f.class = "function" /\\ f.slots.body = ModuleNode(referrer).code
  IN IF ~topLevel \\/ StackTraceLimit(s) # 10 THEN ThrowValue(withStack.s, a.v)
     ELSE Abrupt(withStack.s, Completion("throw", a.v,
       [kind |-> "requireNotFound", site |-> <<>>, referrer |-> referrer, paths |-> stackFiles, request |-> request]))`,
  `RequireStack(s, id) ==
  IF id = 0 \\/ id \\notin DOMAIN s.required THEN <<>>
  ELSE <<ModuleNode(id).filename>> \\o RequireStack(s, s.required[id].parent)`,
  `RequireStackText(files) == IF files = <<>> THEN <<>> ELSE <<10>> \\o N("- ") \\o Head(files) \\o RequireStackText(Tail(files))`,
  `Unsupported(s, what) ==
  Assert(FALSE, IF Len(what) <= 13 THEN "tla-ts can't run a part of ECMAScript that JS.tla leaves out"
                ELSE "tla-ts can't model " \\o UnitsText(SubSeq(what, 14, Len(what))))`,
];

const STACK_DEFINITIONS = [
  `CallArgumentsAt(site, f, this, r) ==
  IF IsAbrupt(r) THEN r
  ELSE IF ~IsCallable(r.s, f) THEN ThrowTypeError(r.s)
  ELSE CallObjectAt(r.s, f, this, Val(r), site)`,
  // A call or a new whose callee V8 names by its text where it isn't callable or a constructor.
  `CallNamedAt(site, f, this, r, text) ==
  IF IsAbrupt(r) THEN r
  ELSE IF ~IsCallable(r.s, f) THEN ThrowMessageAt(r.s, "TypeError", text \\o N(" is not a function"), site)
  ELSE CallObjectAt(r.s, f, this, Val(r), site)`,
  `NewNamedAt(site, constructor, r, text) ==
  IF IsAbrupt(r) THEN r
  ELSE IF ~IsConstructor(r.s, constructor) THEN ThrowMessageAt(r.s, "TypeError", text \\o N(" is not a constructor"), site)
  ELSE ConstructObjectAt(r.s, constructor, Val(r), constructor, site)`,
  `NewArgumentsAt(site, constructor, r) ==
  IF IsAbrupt(r) THEN r
  ELSE IF ~IsConstructor(r.s, constructor) THEN ThrowTypeError(r.s)
  ELSE ConstructObjectAt(r.s, constructor, Val(r), constructor, site)`,
  `SuperCallAt(site, thisEnv, func, newTarget, args) ==
  IF IsAbrupt(args) THEN args
  ELSE IF ~IsConstructor(args.s, func) THEN NotSuperConstructorError(args.s, func, E(args.s, thisEnv).fn)
  ELSE LET result == ConstructObjectAt(args.s, func, Val(args), newTarget, site) IN
     IF IsAbrupt(result) THEN result ELSE
     LET b == BindThisValue(result.s, thisEnv, Val(result)) IN
     IF IsAbrupt(b) THEN b ELSE
     LET i == InitializeInstanceElements(b.s, Val(result), E(b.s, thisEnv).fn) IN
     IF IsAbrupt(i) THEN i ELSE Ok(i.s, Val(result))`,
  `CallObjectAt(s, f, this, args, site) ==
  LET o == O(s, f) IN
  CASE IsExiting(s) -> Exited(s)
     [] o.class = "builtin" -> InCallerRealm(s, CallBuiltin(EnterRealm(PushFrame(s, f, this, args, FALSE, site), o.slots.realm), f, o.slots.id, this, args, Undefined))
     [] o.class = "bound" -> CallObjectAt(s, o.slots.target, o.slots.this, o.slots.args \\o args, site)
     [] o.class = "function" -> InCallerRealm(s, OrdinaryCall(EnterRealm(PushFrame(s, f, this, args, FALSE, site), o.slots.realm), f, this, args))
     [] o.class = "proxy" /\\ site # <<>> ->
          LET r == CallObject(s, f, this, args) IN
          IF r.c.type # "throw" \\/ r.c.target = Empty \\/ r.c.target.kind # "requireNotFound"
             \\/ r.c.target.site # <<>> \\/ r.c.target.referrer # PositionFile(site) \\/ o.slots.target = Null THEN r ELSE
          LET target == O(s, o.slots.target) IN
          IF target.class # "builtin" \\/ target.slots.id # <<"Module", "require">> THEN r ELSE
          LET failure == [r.c.target EXCEPT !.site = site]
              error == r.c.value
              stamped == SetO(r.s, error, [O(r.s, error) EXCEPT !.slots = [requireFailure |-> failure] @@ @])
          IN Abrupt(stamped, [r.c EXCEPT !.target = failure])
     [] OTHER -> CallObject(s, f, this, args)`,
  `ConstructObjectAt(s, f, args, newTarget, site) ==
  LET o == O(s, f) IN
  CASE IsExiting(s) -> Exited(s)
    [] o.class = "builtin" -> InCallerRealm(s, CallBuiltin(EnterRealm(PushFrame(s, f, newTarget, args, TRUE, site), o.slots.realm), f, o.slots.id, Undefined, args, newTarget))
    [] o.class = "bound" ->
         ConstructObjectAt(s, o.slots.target, o.slots.args \\o args, IF SameValue(f, newTarget) THEN o.slots.target ELSE newTarget, site)
    [] o.class = "function" -> InCallerRealm(s, OrdinaryConstruct(PushFrame(s, f, newTarget, args, TRUE, site), f, args, newTarget))
    [] OTHER -> ConstructObject(s, f, args, newTarget)`,
  `AgentCallNamedAt(site, f, this, r, text) == AgentCallThen(r.s, f, CallNamedAt(site, f, this, r, text))`,
  `AgentCallArgumentsAt(site, f, this, r) == AgentCallThen(r.s, f, CallArgumentsAt(site, f, this, r))`,
  `AgentCallThen(s, f, r) ==
  LET caller == <<[realmId |-> s.realmId, callers |-> s.callers]>> IN
  IF ~IsSuspended(r) THEN r
  ELSE IF O(s, AgentCallTarget(s, f)).class = "builtin" THEN Pass(r, "AgentCaller", caller)
  ELSE Pass(Pass(r, "AgentBody", <<s.envs.size>>), "AgentCaller", caller)`,
  `AgentDirectEval(r, ctx, strict) ==
  LET e == DirectEval(r, ctx, strict) IN
  IF IsSuspended(e) THEN Assert(FALSE, "tla-ts can't suspend test262's agent in eval code") ELSE e`,
  `AgentCallTarget(s, f) == IF O(s, f).class = "bound" THEN AgentCallTarget(s, O(s, f).slots.target) ELSE f`,
  `AgentBody(size, r) ==
  LET b == IF r.c.type = "return" THEN Ok(r.s, r.c.value) ELSE IF IsAbrupt(r) THEN r ELSE Ok(r.s, Undefined)
      t == TailCallFrom(b, 0)
  IN IF IsSuspended(t) THEN Assert(FALSE, "tla-ts can't suspend test262's agent in a tail call") ELSE FreeEnvs(size, t)`,
  `AgentResumeFrames(frames, r) ==
  IF frames = <<>> \\/ IsSuspended(r) THEN
    IF IsSuspended(r) THEN [r EXCEPT !.c.frames = @ \\o frames] ELSE r
  ELSE AgentResumeFrames(Tail(frames), CASE Head(frames).step = "AgentCaller" -> InCallerRealm(Head(frames).args[1], r)
                                         [] Head(frames).step = "AgentBody" -> AgentBody(Head(frames).args[1], r)
                                         [] OTHER -> ResumeFrame(Head(frames), r))`,
  `AgentSuspend(s, m, args) ==
  IF s.task.kind # "main" \\/ ~IsAgentCallChain(s, s.callers.next)
  THEN Assert(FALSE, "tla-ts can't suspend test262's agent other than in calls of its own functions")
  ELSE Suspend(HoldEnvs(s), "agent", [method |-> m, args |-> args, realmId |-> s.realmId, callers |-> s.callers])`,
  `AgentAtomicsBuiltin(s, f, m, this, args, nt) ==
  IF m \\in {"isLockFree", "pause"} \\/ ~s.agentsStarted THEN AtomicsOperation(s, m, args) ELSE AgentSuspend(s, "atomics", <<m, args>>)`,
  `AgentBlockWaiter(s, buffer, byteIndex, isInfinite, deadline) ==
  IF s.agentsStarted THEN Ok(s, [type |-> "agentBlocked", buffer |-> AgentWaiterBuffer(s, buffer), byteIndex |-> byteIndex, canTimeOut |-> ~isInfinite])
  ELSE IF isInfinite THEN Unsupported(s, N("Unsupported: Atomics.wait with no agent to notify it"))
  ELSE Ok(PassTime(s, deadline), SV("timed-out"))`,
  `IsSharedBlock(s, b) == "owner" \\in DOMAIN O(s, b).slots`,
  `AgentWaiterBuffer(s, b) == IF IsSharedBlock(s, b) THEN [block |-> O(s, b).slots.owner] ELSE b`,
  `AgentBlock(s, b) == IF IsSharedBlock(s, b) THEN s.blocks[O(s, b).slots.owner] ELSE O(s, b).slots.data`,
  `AgentSetBlock(s, b, block) ==
  IF IsSharedBlock(s, b) THEN [s EXCEPT !.blocks[O(s, b).slots.owner] = block] ELSE SetO(s, b, [O(s, b) EXCEPT !.slots.data = block])`,
  `IsAgentCallChain(s, frame) ==
  frame = Null \\/
    ("site" \\in DOMAIN frame /\\ frame.site # <<>> /\\ ~frame.isNew /\\ O(s, frame.f).class = "function"
     /\\ O(s, frame.f).slots.kind = "normal" /\\ IsAgentCallChain(s, frame.next))`,
  `PushFrame(s, f, this, args, isNew, site) ==
  [s EXCEPT !.callers = [f |-> f, args |-> args, this |-> this, isNew |-> isNew, site |-> site, next |-> s.callers]]`,
  `DataOnChain(s, o, k) ==
  IF o = Null THEN Absent
  ELSE IF O(s, o).class = "proxy" THEN Undefined
  ELSE LET d == OrdinaryGetOwnProperty(O(s, o), k) IN
       IF d = Absent THEN DataOnChain(s, O(s, o).proto, k)
       ELSE IF IsDataDescriptor(d) THEN d.value ELSE Undefined`,
  `StackTraceLimit(s) ==
  LET v == DataOnChain(s, Intrinsic(s, "Error"), Str(N("stackTraceLimit"))) IN
  IF v = Absent THEN HostDefaultStackTraceLimit(1) ELSE
  IF ~IsNumber(v) THEN -1 ELSE
  LET n == NumToIntegerOrInfinity(v.value) IN
  IF ~NumLess(n, NumFromInt(2147483647)) THEN 2147483647
  ELSE IF NumLess(n, NumFromInt(0)) THEN 0
  ELSE NumToInt(n)`,
  // The error constructors, whose frame V8 skips at the top of an error's stack.
  `IsErrorConstructor(s, f) ==
  O(s, f).class = "builtin" /\\
  (O(s, f).slots.id \\in {<<"Error", "constructor">>, <<"AggregateError", "constructor">>} \\/ O(s, f).slots.id[1] = "NativeError")`,
  `CaptureStack(s, o, newTarget) ==
  IF s.callers = Null \\/ ~IsErrorConstructor(s, s.callers.f) THEN s ELSE
  LET target == IF IsObject(newTarget) /\\ O(s, newTarget).class \\in {"function", "builtin"} THEN newTarget ELSE Empty
      trace == [callers |-> s.callers, target |-> target, limit |-> StackTraceLimit(s), task |-> s.task, realm |-> s.realmId]
  IN SetO(s, o, [O(s, o) EXCEPT !.slots = (IF SameValue(newTarget, s.callers.f) THEN [trace |-> trace, madeBy |-> newTarget] ELSE [trace |-> trace]) @@ @])`,
  `ThrowMessageAt(s, kind, units, pos) ==
  IF pos = <<>> THEN ThrowMessage(s, kind, units) ELSE
  LET trace == [callers |-> s.callers, target |-> Empty, limit |-> StackTraceLimit(s), task |-> s.task, realm |-> s.realmId, at |-> pos]
      a == Alloc(s, MakeObject(Obj(s.realm[kind \\o "Prototype"]), "error", [data |-> Empty, engine |-> kind, trace |-> trace]))
      m == CreateMethodProperty(InstallStack(a.s, a.v), a.v, SV("message"), Str(units))
  IN ThrowValue(m.s, a.v)`,
  `FormatStack(s, error, t) ==
  LET header == StackHeader(s, error, t) IN IF IsAbrupt(header) THEN header ELSE
  Ok(header.s, Str(Val(header).value \\o JoinFrames(WalkFrames(header.s, t, t.callers, TraceTop(t), TraceFrames(t, TRUE)).lines)))`,
  `TraceTop(t) == IF "at" \\in DOMAIN t THEN t.at ELSE <<>>`,
  `TraceFrames(t, isText) == [skipping |-> "at" \\notin DOMAIN t, count |-> 0, isText |-> isText, lines |-> <<>>, positions |-> <<>>]`,
  `StackHeader(s, error, t) ==
  IF t.realm # 1 \\/ s.realmId # 1 THEN Assert(FALSE, "tla-ts can't read the stack of an error of another realm as Node writes it") ELSE
  LET e == Get(s, Intrinsic(s, "GlobalObject"), SV("Error")) IN IF IsAbrupt(e) THEN e ELSE
  LET p == CASE IsNullish(Val(e)) -> Ok(e.s, Undefined)
              [] IsObject(Val(e)) -> Get(e.s, Val(e), SV("prepareStackTrace"))
              [] OTHER -> Assert(FALSE, "tla-ts can't read prepareStackTrace of a global Error that isn't an object") IN
  IF IsAbrupt(p) THEN p ELSE
  LET q == Get(p.s, Intrinsic(p.s, "Error"), SV("prepareStackTrace")) IN IF IsAbrupt(q) THEN q ELSE
  IF IsCallable(q.s, Val(p)) \\/ IsCallable(q.s, Val(q)) THEN Assert(FALSE, "tla-ts can't run a program's Error.prepareStackTrace") ELSE
  IF ProxyOnChain(q.s, error) THEN Assert(FALSE, "tla-ts can't ask a proxy whether an error is one of Node's") ELSE
  ErrorBuiltin(q.s, Undefined, "toString", error, <<>>, Undefined)`,
  `ProxyOnChain(s, o) == o # Null /\\ (O(s, o).class = "proxy" \\/ ProxyOnChain(s, O(s, o).proto))`,
  `JoinFrames(lines) == IF lines = <<>> THEN <<>> ELSE <<10>> \\o N("    at ") \\o Head(lines) \\o JoinFrames(Tail(lines))`,
  `HiddenBuiltins == {<<"Function", "call">>, <<"Function", "apply">>, <<"Reflect", "apply">>, <<"Reflect", "construct">>}`,
  `ShownBuiltins ==
  {<<"Error", "constructor">>, <<"AggregateError", "constructor">>} \\cup {<<"NativeError", e>> : e \\in Range(NativeErrors)} \\cup
  {<<"Array", m>> : m \\in {"map", "forEach", "filter", "some", "every", "find", "findIndex", "findLast", "findLastIndex",
                            "flatMap", "reduce", "reduceRight", "sort", "toSorted", "join", "from"}} \\cup
  {<<"String", "replace">>, <<"String", "replaceAll">>, <<"String", "constructor">>, <<"Number", "constructor">>,
   <<"JSON", "parse">>, <<"JSON", "stringify">>, <<"Promise", "constructor">>, <<"Promise", "resolve">>,
   <<"Map", "forEach">>, <<"Set", "forEach">>, <<"Map", "groupBy">>,
   <<"Object", "assign">>, <<"Object", "keys">>, <<"Object", "fromEntries">>, <<"Object", "groupBy">>}`,
  // The methods of a generator that run its body, whose frame V8 shows above theirs.
  `GeneratorResumes == {<<"Generator", "next">>, <<"Generator", "return">>, <<"Generator", "throw">>}`,
  `WalkFrames(s, t, e, pos, r) ==
  IF r.count >= t.limit THEN r
  ELSE IF e = Null THEN BottomFrames(s, t, pos, r)
  ELSE LET o == O(s, e.f)
           frame == [kind |-> o.class, f |-> e.f, this |-> e.this, isNew |-> e.isNew, pos |-> pos]
       IN CASE o.class = "function" -> WalkFrames(s, t, e.next, e.site, VisitFrame(s, t, frame, r))
            [] o.class = "builtin" /\\ o.slots.id \\in HiddenBuiltins -> WalkFrames(s, t, e.next, e.site, r)
            [] o.class = "builtin" /\\ o.slots.id \\in GeneratorResumes ->
                 WalkFrames(s, t, e.next, e.site, VisitFrame(s, t, frame, VisitFrame(s, t, GeneratorFrame(s, e.this, pos), r)))
            [] o.class = "builtin" /\\ o.slots.id \\in ShownBuiltins -> WalkFrames(s, t, e.next, e.site, VisitFrame(s, t, frame, r))
            [] o.class = "builtin" /\\ o.slots.id = <<"Class", "default">> ->
                 IF SameValue(e.this, e.f) THEN WalkFrames(s, t, e.next, e.site, VisitFrame(s, t, [frame EXCEPT !.kind = "default"], r))
                 ELSE WalkFrames(s, t, e.next, e.site, r)
            [] r.skipping /\\ t.target # Empty /\\ ~SameValue(e.f, t.target) -> WalkFrames(s, t, e.next, e.site, r)
            \\* An await's resumption, of which V8 shows the resumed code's frame, at its position.
            [] ~r.isText /\\ o.class = "builtin" /\\ o.slots.id \\in {<<"Await", "fulfilled">>, <<"Await", "rejected">>} ->
                 WalkFrames(s, t, e.next, e.site, VisitFrame(s, t, [kind |-> "top", pos |-> pos], r))
            [] OTHER -> Assert(FALSE, "tla-ts can't tell whether Node shows this frame of a stack")`,
  `GeneratorFrame(s, gen, pos) ==
  LET ctx == O(s, gen).slots.ctx IN
  [kind |-> "function", f |-> ctx.fn, this |-> E(s, GetThisEnvironment(s, ctx.lex)).this, isNew |-> FALSE, pos |-> pos]`,
  `VisitFrame(s, t, frame, r) ==
  IF r.count >= t.limit THEN r
  ELSE IF r.skipping THEN
    IF t.target = Empty \\/ (frame.kind \\in {"function", "builtin", "default"} /\\ SameValue(frame.f, t.target)) THEN [r EXCEPT !.skipping = FALSE] ELSE r
  ELSE [r EXCEPT !.count = @ + 1, !.lines = IF r.isText THEN Append(@, FrameText(s, frame)) ELSE @,
                 !.positions = Append(@, IF frame.kind = "host" THEN <<>> ELSE frame.pos)]`,
  `BottomFrames(s, t, pos, r) ==
  CASE t.task.kind = "main" ->
         LET top == VisitFrame(s, t, [kind |-> "top", pos |-> pos], r) IN
         IF top.count >= t.limit THEN top
         ELSE IF HostEntryFrames(1) = Empty THEN Assert(FALSE, "tla-ts can't tell the frames that Node runs this program from")
         ELSE VisitHostFrames(s, t, HostEntryFrames(1), top)
    [] t.task.kind = "reaction" /\\ pos = <<>> ->
         IF t.task.promise # Empty /\\ O(s, t.task.promise).slots.state = "pending" /\\
            Len(O(s, t.task.promise).slots.fulfillReactions) = 1 /\\
            O(s, t.task.promise).slots.fulfillReactions[1].handler # Empty /\\
            O(s, O(s, t.task.promise).slots.fulfillReactions[1].handler).class = "builtin"
         THEN Assert(FALSE, "tla-ts can't write the async frames of a stack as Node does")
         ELSE r
    [] ~r.isText /\\ pos # <<>> -> VisitFrame(s, t, [kind |-> "top", pos |-> pos], r)
    [] OTHER -> Assert(FALSE, "tla-ts can't tell the frames below this job's as Node writes them")`,
  `VisitHostFrames(s, t, lines, r) ==
  IF lines = <<>> THEN r ELSE VisitHostFrames(s, t, Tail(lines), VisitFrame(s, t, [kind |-> "host", text |-> Head(lines)], r))`,
  `FrameText(s, frame) ==
  CASE frame.kind = "host" -> frame.text
    [] frame.kind = "top" -> Location(frame.pos)
    [] frame.kind = "builtin" -> CallText(s, frame, N("<anonymous>"))
    [] frame.kind = "default" -> CallText(s, frame, Location(O(s, frame.f).slots.data))
    [] OTHER -> CallText(s, frame, Location(frame.pos))`,
  // Where a frame is, as Node gives its file and V8 its line and column.
  `Location(pos) ==
  IF pos = <<>> THEN Assert(FALSE, "tla-ts can't tell the position V8 gives this frame") ELSE
  IF HostFileLocation(PositionFile(pos)) = Empty THEN Assert(FALSE, "tla-ts can't tell the location Node gives this file") ELSE
  HostFileLocation(PositionFile(pos)) \\o <<58>> \\o NumToString(NumFromInt(pos[3])) \\o <<58>> \\o NumToString(NumFromInt(pos[4]))`,
  `PositionFile(pos) == pos[1] * 65536 + pos[2]`,
  `CallText(s, frame, location) ==
  LET name == FunctionName(s, frame.f) IN
  IF ~frame.isNew /\\ ~IsToplevel(s, frame.this) THEN MethodCallText(s, frame, name) \\o N(" (") \\o location \\o N(")")
  ELSE IF frame.isNew THEN N("new ") \\o (IF name = <<>> THEN N("<anonymous>") ELSE name) \\o N(" (") \\o location \\o N(")")
  ELSE IF name # <<>> THEN name \\o N(" (") \\o location \\o N(")")
  ELSE location`,
  `IsToplevel(s, v) == IsNullish(v) \\/ SameValue(v, Intrinsic(s, "GlobalObject"))`,
  `MethodCallText(s, frame, name) ==
  IF name # <<>> THEN
    (IF IsIdentifierUnits(name) /\\ TypeName(s, frame.this) # <<>> /\\ TypeName(s, frame.this) # name
     THEN TypeName(s, frame.this) \\o <<46>> ELSE <<>>) \\o name \\o
    (IF MethodName(s, frame.f, frame.this) # <<>> /\\ ~EndsWithMethodName(name, MethodName(s, frame.f, frame.this))
     THEN N(" [as ") \\o MethodName(s, frame.f, frame.this) \\o N("]") ELSE <<>>)
  ELSE (IF TypeName(s, frame.this) # <<>> THEN TypeName(s, frame.this) \\o <<46>> ELSE <<>>) \\o
       (IF MethodName(s, frame.f, frame.this) # <<>> THEN MethodName(s, frame.f, frame.this) ELSE N("<anonymous>"))`,
  `EndsWithMethodName(subject, pattern) ==
  \\/ subject = pattern
  \\/ /\\ Len(subject) > Len(pattern)
     /\\ SubSeq(subject, Len(subject) - Len(pattern) + 1, Len(subject)) = pattern
     /\\ subject[Len(subject) - Len(pattern)] \\in {32, 46}`,
  `IsIdentifierUnits(u) ==
  u # <<>> /\\ IdentifierUnit(u[1], TRUE) /\\ \\A i \\in 2..Len(u) : IdentifierUnit(u[i], FALSE)`,
  `IdentifierUnit(c, isStart) ==
  \\/ (c >= 65 /\\ c <= 90) \\/ (c >= 97 /\\ c <= 122) \\/ c = 36 \\/ c = 95
  \\/ (~isStart /\\ c >= 48 /\\ c <= 57)
  \\/ (c >= 128 /\\ RxIsIdentifierChar(c, isStart))`,
  `FunctionName(s, f) ==
  LET o == O(s, f)
      d == OrdinaryGetOwnProperty(o, SV("name"))
      isString == d # Absent /\\ IsDataDescriptor(d) /\\ IsString(d.value)
  IN CASE o.class = "builtin" -> IF isString THEN d.value.value ELSE o.slots.initialName
       [] o.class = "function" /\\ "naming" \\in DOMAIN o.slots.body ->
            IF o.slots.body.naming.naming \\in {"instanceInit", "staticInit"} THEN o.slots.body.naming.sfi
            ELSE IF isString /\\ (d.value.value # <<>> \\/ o.slots.body.naming.naming # "anonymous") THEN d.value.value
            ELSE DebugName(s, f)
       [] OTHER -> Assert(FALSE, "tla-ts can't tell the name V8 gives this function")`,
  // V8 reads the "name" property instead of the inferred name once the function's map leaves its fast path (JSFunction::GetDebugName).
  `DebugName(s, f) ==
  LET o == O(s, f)
      read == DataOnChain(s, f, SV("name"))
      isRead == read # Absent /\\ IsString(read)
      lookup == IF "nameLookup" \\in DOMAIN o.slots THEN o.slots.nameLookup
                ELSE IF Len(SelectSeq(o.keys, IsAddedFunctionKey)) >= 16 THEN "unknown" ELSE "fast"
  IN IF lookup = "slow" THEN (IF isRead THEN read.value ELSE LiteralName(o.slots.body.naming))
     ELSE IF lookup = "fast" \\/ (isRead /\\ read.value = LiteralName(o.slots.body.naming)) THEN LiteralName(o.slots.body.naming)
     ELSE Assert(FALSE, "tla-ts can't tell whether V8 still names this function by the name it infers")`,
  `IsAddedFunctionKey(k) == k \\notin {SV("length"), SV("name"), SV("prototype"), SV("arguments"), SV("caller")}`,
  // V8 can make a prototype's map fast again on any later property access, so only "slow" is settled.
  `MarkNameLookup(s, f, lookup) ==
  IF ~IsObject(f) \\/ O(s, f).class # "function" THEN s ELSE
  LET current == IF "nameLookup" \\in DOMAIN O(s, f).slots THEN O(s, f).slots.nameLookup ELSE "fast" IN
  IF current = "prototype" \\/ (lookup = "unknown" /\\ current = "slow") THEN s
  ELSE SetO(s, f, [O(s, f) EXCEPT !.slots = [nameLookup |-> lookup] @@ @])`,
  // V8 keeps the fast path through a class's methods (ClassBoilerplate) and Object.freeze or Object.seal (integrity level transitions).
  `KeepNameLookup(s, f, before) ==
  IF O(s, f).class # "function" THEN s
  ELSE IF "nameLookup" \\in DOMAIN O(before, f).slots THEN SetO(s, f, [O(s, f) EXCEPT !.slots.nameLookup = O(before, f).slots.nameLookup])
  ELSE IF "nameLookup" \\in DOMAIN O(s, f).slots THEN SetO(s, f, [O(s, f) EXCEPT !.slots = [field \\in DOMAIN @ \\ {"nameLookup"} |-> @[field]]])
  ELSE s`,
  // A "name", "length" or "prototype" that V8 keeps as an AccessorInfo runs its setter unless the define changes nothing (JSReceiver::ValidateAndApplyPropertyDescriptor).
  `FunctionDefined(s, f, k, d, current) ==
  IF current = Absent \\/ (d.value = Absent /\\ ~IsAttributeChange(d, current)) THEN s
  ELSE IF k \\in {SV("name"), SV("length")} THEN MarkNameLookup(s, f, "slow")
  ELSE IF k = SV("prototype") /\\ IsDataDescriptor(current) THEN
    MarkNameLookup(IF IsAttributeChange(d, current) THEN MarkNameLookup(s, f, "unknown") ELSE s,
                   IF d.value = Absent THEN current.value ELSE d.value, "prototype")
  ELSE IF IsAccessorDescriptor(current) \\/ IsAccessorDescriptor(d) THEN MarkNameLookup(s, f, "unknown")
  ELSE s`,
  `IsAttributeChange(d, current) ==
  \\/ d.enumerable # Absent /\\ d.enumerable # current.enumerable
  \\/ d.configurable # Absent /\\ d.configurable # current.configurable
  \\/ d.writable # Absent /\\ d.writable # current.writable
  \\/ d.get # Absent /\\ (current.get = Absent \\/ ~SameValue(d.get, current.get))
  \\/ d.set # Absent /\\ (current.set = Absent \\/ ~SameValue(d.set, current.set))`,
  // The name of a function's literal, or the name V8 infers for it (SharedFunctionInfo::DebugName).
  `LiteralName(naming) ==
  IF naming.sfi # <<>> THEN naming.sfi
  ELSE IF naming.inferred = Empty THEN Assert(FALSE, "tla-ts can't tell the name V8 infers for this function")
  ELSE naming.inferred`,
  `SfiNameOf(s, f) ==
  CASE O(s, f).class = "builtin" -> O(s, f).slots.initialName
    [] O(s, f).class = "function" /\\ "naming" \\in DOMAIN O(s, f).slots.body -> LiteralName(O(s, f).slots.body.naming)
    [] OTHER -> Assert(FALSE, "tla-ts can't tell the name V8 gives this function")`,
  `TypeName(s, v) ==
  CASE IsNumber(v) -> N("Number")
    [] IsString(v) -> N("String")
    [] IsBoolean(v) -> N("Boolean")
    [] IsSymbol(v) -> N("Symbol")
    [] IsBigInt(v) -> N("BigInt")
    [] O(s, v).class = "proxy" -> N("Proxy")
    [] O(s, v).class \\in {"function", "builtin"} /\\ FunctionName(s, v) # <<>> -> FunctionName(s, v)
    [] OTHER -> ConstructorName(s, v)`,
  `NaturalNames ==
  [map |-> N("Map"), set |-> N("Set"), weakMap |-> N("WeakMap"), weakSet |-> N("WeakSet"), weakRef |-> N("WeakRef"),
   promise |-> N("Promise"), date |-> N("Date"), regexp |-> N("RegExp"), boolean |-> N("Boolean"),
   number |-> N("Number"), dataView |-> N("DataView"), array |-> N("Array"), function |-> N("Function"),
   builtin |-> N("Function"), bound |-> N("Function")]`,
  ``,
  `ConstructorName(s, o) ==
  LET a == ChainConstructorName(s, o, o)
      b == MapConstructorName(s, o)
  IN IF b = <<>> \\/ b = a THEN a ELSE Assert(FALSE, "tla-ts can't tell the constructor name V8 gives this object")`,
  `MapConstructorName(s, o) ==
  LET obj == O(s, o) IN
  CASE "madeBy" \\in DOMAIN obj.slots -> IF SfiNameOf(s, obj.slots.madeBy) = N("Object") THEN <<>> ELSE SfiNameOf(s, obj.slots.madeBy)
    [] obj.class \\in {"ordinary", "error"} -> <<>>
    [] obj.class = "generator" -> IF SfiNameOf(s, obj.slots.ctx.fn) = N("Object") THEN <<>> ELSE SfiNameOf(s, obj.slots.ctx.fn)
    [] obj.class \\in DOMAIN NaturalNames -> NaturalNames[obj.class]
    [] OTHER -> Assert(FALSE, "tla-ts can't tell the constructor name V8 gives this object")`,
  `ChainConstructorName(s, receiver, cur) ==
  IF cur = Null \\/ O(s, cur).class = "proxy" THEN ClassName(s, receiver) ELSE
  LET tag == OwnDataValue(O(s, cur), SymToStringTag)
      c == IF SameValue(cur, receiver) THEN Absent ELSE OwnDataValue(O(s, cur), SV("constructor"))
  IN IF tag # Absent /\\ IsString(tag) THEN tag.value
     ELSE IF c # Absent /\\ IsObject(c) /\\ O(s, c).class \\in {"function", "builtin"} /\\ SfiNameOf(s, c) \\notin {<<>>, N("Object")}
     THEN SfiNameOf(s, c)
     ELSE ChainConstructorName(s, receiver, O(s, cur).proto)`,
  `OwnDataValue(obj, k) ==
  LET d == OrdinaryGetOwnProperty(obj, k) IN IF d = Absent \\/ ~IsDataDescriptor(d) THEN Absent ELSE d.value`,
  `ClassName(s, o) ==
  CASE O(s, o).class = "ordinary" -> N("Object")
    [] O(s, o).class = "error" -> N("Error")
    [] O(s, o).class \\in DOMAIN NaturalNames -> NaturalNames[O(s, o).class]
    [] OTHER -> Assert(FALSE, "tla-ts can't tell the class name V8 gives this object")`,
  `MethodName(s, f, v) ==
  IF O(s, f).class = "function" /\\ "naming" \\in DOMAIN O(s, f).slots.body /\\
     O(s, f).slots.body.naming.naming \\in {"instanceInit", "staticInit"} THEN <<>> ELSE
  LET start == ReceiverStart(s, v)
      literal == IF O(s, f).class = "builtin" THEN O(s, f).slots.initialName
                 ELSE IF "naming" \\in DOMAIN O(s, f).slots.body THEN O(s, f).slots.body.naming.sfi
                 ELSE Assert(FALSE, "tla-ts can't tell the name V8 gives this function")
      isPrefixed == Len(literal) > 4 /\\ SubSeq(literal, 1, 4) \\in {N("get "), N("set ")}
  IN IF isPrefixed THEN LookupMethodName(s, start, start, f, SubSeq(literal, 5, Len(literal)))
     ELSE IF literal # <<>> THEN LookupMethodName(s, start, start, f, literal)
     ELSE IF O(s, f).class = "builtin" THEN InferMethodName(s, start, f, [n |-> 0, key |-> <<>>])
     ELSE IF O(s, f).slots.body.naming.inferred # Empty THEN LookupMethodName(s, start, start, f, AfterLastDot(O(s, f).slots.body.naming.inferred))
     ELSE LET inferred == InferMethodName(s, start, f, [n |-> 0, key |-> <<>>]) IN
          IF KeysHolding(s, start, f) \\subseteq {inferred} THEN inferred
          ELSE Assert(FALSE, "tla-ts can't tell the name V8 infers for this function")`,
  `ReceiverStart(s, v) ==
  CASE IsNumber(v) -> Intrinsic(s, "NumberPrototype")
    [] IsString(v) -> Intrinsic(s, "StringPrototype")
    [] IsBoolean(v) -> Intrinsic(s, "BooleanPrototype")
    [] IsSymbol(v) -> Intrinsic(s, "SymbolPrototype")
    [] IsBigInt(v) -> Intrinsic(s, "BigIntPrototype")
    [] OTHER -> v`,
  `AfterLastDot(u) == IF \\E i \\in DOMAIN u : u[i] = 46 THEN SubSeq(u, (CHOOSE i \\in DOMAIN u : u[i] = 46 /\\ \\A j \\in DOMAIN u : u[j] = 46 => j <= i) + 1, Len(u)) ELSE u`,
  `HoldsFunction(d, f) == IF IsDataDescriptor(d) THEN SameValue(d.value, f) ELSE d.get = f \\/ d.set = f`,
  `LookupMethodName(s, start, o, f, name) ==
  IF name = <<>> \\/ o = Null \\/ O(s, o).class = "proxy" THEN InferMethodName(s, start, f, [n |-> 0, key |-> <<>>])
  ELSE LET d == OrdinaryGetOwnProperty(O(s, o), Str(name)) IN
       IF d = Absent THEN LookupMethodName(s, start, O(s, o).proto, f, name)
       ELSE IF HoldsFunction(d, f) THEN name ELSE InferMethodName(s, start, f, [n |-> 0, key |-> <<>>])`,
  `InferMethodName(s, o, f, acc) ==
  IF o = Null \\/ O(s, o).class = "proxy" THEN (IF acc.n = 1 THEN acc.key ELSE <<>>)
  ELSE InferMethodName(s, O(s, o).proto, f, InferKeys(O(s, o), SelectSeq(O(s, o).keys, IsString), f, acc))`,
  `InferKeys(obj, keys, f, acc) ==
  IF keys = <<>> THEN acc
  ELSE LET d == OrdinaryGetOwnProperty(obj, Head(keys))
           matches == d # Absent /\\ d.enumerable = True /\\ HoldsFunction(d, f)
       IN InferKeys(obj, Tail(keys), f,
                    IF ~matches THEN acc
                    ELSE IF acc.n = 0 THEN [n |-> 1, key |-> Head(keys).value]
                    ELSE IF acc.key = Head(keys).value THEN acc ELSE [n |-> 2, key |-> <<>>])`,
  `KeysHolding(s, o, f) ==
  IF o = Null \\/ O(s, o).class = "proxy" THEN {}
  ELSE {k.value : k \\in {k \\in Range(OwnKeysOf(O(s, o))) : IsString(k) /\\ HoldsFunction(OrdinaryGetOwnProperty(O(s, o), k), f)}} \\cup
       KeysHolding(s, O(s, o).proto, f)`,
];

export const RUNTIME_DEFINITIONS: GeneratedDefinition[] = [
  ...DEFINITIONS,
  ...STACK_DEFINITIONS,
  ...REGEXP_DEFINITIONS,
  ...JSON_ERROR_DEFINITIONS,
  `RxSetPrefix(env, m, e, limit) == RxSetRun(env, m, e, 0, limit)`,
  `StringUnits(t) == [i \\in 1..Len(t) |-> CharacterUnits[SubSeq(t, i, i)]]`,
  `HexUnits(text) ==
  LET units == StringUnits(text) IN
  [i \\in 1..(Len(text) \\div 4) |->
     LET start == 4 * i - 3 IN ParseHexOctet(units, start) * 256 + ParseHexOctet(units, start + 2)]`,
  `CodeUnitsOfRuns(starts, ends) ==
  [k \\in 1..ends[Len(ends)] |->
     LET i == RunOfUnit(ends, k, 1, Len(ends))
         offset == k - 1 - (IF i = 1 THEN 0 ELSE ends[i - 1])
     IN IF starts[i] < 65536 THEN starts[i] + offset
        ELSE LET c == starts[i] + (offset \\div 2) - 65536 IN
             IF (offset % 2) = 0 THEN 55296 + (c \\div 1024) ELSE 56320 + (c % 1024)]`,
  `RunOfUnit(ends, k, lo, hi) ==
  IF lo = hi THEN lo
  ELSE LET mid == (lo + hi) \\div 2 IN
       IF ends[mid] >= k THEN RunOfUnit(ends, k, lo, mid) ELSE RunOfUnit(ends, k, mid + 1, hi)`,
  `RxRequiresAnchor(m, anchor) ==
  CASE m.t = anchor -> ~m.multiline
    [] m.t = "seq" -> Len(m.ms) > 0 /\\ RxRequiresAnchor(m.ms[1], anchor)
    [] m.t = "alt" -> \\A i \\in DOMAIN m.ms : RxRequiresAnchor(m.ms[i], anchor)
    [] m.t = "group" -> RxRequiresAnchor(m.m, anchor)
    [] m.t = "rep" -> m.min > 0 /\\ RxRequiresAnchor(m.m, anchor)
    [] m.t = "look" -> m.positive /\\ RxRequiresAnchor(m.m, anchor)
    [] OTHER -> FALSE`,
  `RxNeedsBoundary(k, dir) ==
  CASE k.t = "group" -> RxNeedsBoundary(k.next, dir)
    [] k.t = "seq" -> RxRequiresAnchor(k.ms[k.i], IF dir THEN "eol" ELSE "bol")
    [] OTHER -> FALSE`,
  `CharacterUnits ==
  LET characters == <<${[...CHARACTERS.values()].map((character) => `"${character}"`).join(", ")}>>
      units == <<${[...CHARACTERS.keys()].join(", ")}>>
  IN [c \\in {characters[i] : i \\in 1..Len(characters)} |-> units[CHOOSE i \\in 1..Len(characters) : characters[i] = c]]`,
].map(getGeneratedDefinition);

export const INTERPRETER = new Set([
  "Evaluate",
  "EvaluateValue",
  "EvaluateStatement",
  "EvaluateStatementList",
  "EvaluateBlock",
  "EvaluateDisposing",
  "NamedEvaluation",
  "EvaluateNamed",
  "FunctionDeclarationInstantiation",
  "InstantiateFunctionObject",
  "InstantiateFunctionExpression",
  "InstantiateArrowFunctionExpression",
  "ClassDefinitionEvaluation",
  "BindingInitialization",
  "IteratorBindingInitializationList",
  "DestructuringAssignmentEvaluation",
  "GlobalDeclarationInstantiation",
  "ScriptEvaluation",
  "PerformEval",
  "CreateDynamicFunction",
  "EvaluateGeneratorBody",
  "EvaluateAsyncFunctionBody",
  "EvaluateAsyncGeneratorBody",
  "EvaluateFieldInitializer",
]);

const LOCAL_TIME_STOP = `Assert(FALSE, "tla-ts can't tell the host's local time, whose time zone isn't UTC")`;
const HOST_TIME_READERS = [
  ["ToBooleanValue", "<<v>>"],
  ["PrimitiveToNumber", "<<v>>"],
  ["PrimitiveToUnits", "<<v>>"],
  ["SameValue", "<<x, y>>"],
  ["SameValueZero", "<<x, y>>"],
  ["IsStrictlyEqual", "<<x, y>>"],
  ["IsLooselyEqual", "<<x, y>>"],
  ["IsLessThanPrimitive", "<<px, py>>"],
  ["ApplyStringOrNumericBinaryOperator", "<<lval, rval>>"],
  ["NumericBinary", "<<lval, rval>>"],
  ["RelationalRightThen", "<<lv, Val(r)>>"],
  ["ThisNumberValue", "<<v>>"],
  ["CanonicalizeKeyedCollectionKey", "<<key>>"],
  ["JSONStringify", "<<space>>"],
  ["IncludesMethod", "<<search, skipped>>"],
  ["NumberBuiltin", "args"],
  ["ArrayConstructor", "args"],
  ["TypedArrayCreateFromConstructor", "argList"],
  ["CreateHelper", "args"],
  ["BigIntBuiltin", "args"],
];

const HOST_PATCHES = [
  ...REGEXP_PATCHES,
  { name: "ParseDate", from: "ParseDate(u) ==", to: "ParseSpecDate(u) ==" },
  {
    name: "SetPrototypeOf",
    from: "ELSE Ok(SetO(s, v, [o EXCEPT !.proto = proto]), True)",
    to: `ELSE Ok(MarkNameLookup(SetO(s, v, [o EXCEPT !.proto = proto]), proto, "prototype"), True)`,
  },
  {
    name: "ObjectBuiltin",
    from: "ELSE LET o == OrdinaryObjectCreate(s, a1) IN",
    to: `ELSE LET o == OrdinaryObjectCreate(MarkNameLookup(s, a1, "prototype"), a1) IN`,
  },
  {
    name: "OrdinaryDefineOwnProperty",
    from: "IN Ok(SetO(s, v, r.o), Bool(r.ok))",
    to: `IN Ok(IF o.class = "function" /\\ r.ok THEN FunctionDefined(SetO(s, v, r.o), v, k, d, OrdinaryGetOwnProperty(o, k)) ELSE SetO(s, v, r.o), Bool(r.ok))`,
  },
  {
    name: "OrdinaryDelete",
    from: "ELSE IF Val(r).configurable = True THEN Ok(SetO(r.s, v, DropProp(O(r.s, v), k)), True)",
    to: `ELSE IF Val(r).configurable = True THEN
    LET dropped == SetO(r.s, v, DropProp(O(r.s, v), k)) IN
    Ok(IF O(r.s, v).class = "function" /\\ PropBucket(k) = NamedBucket THEN MarkNameLookup(dropped, v, "slow") ELSE dropped, True)`,
  },
  {
    name: "DefineMethodProperty",
    from: "IF IsAbrupt(d) THEN d ELSE Ok(d.s, Empty)",
    to: "IF IsAbrupt(d) THEN d ELSE Ok(KeepNameLookup(d.s, obj, s), Empty)",
  },
  {
    name: "MethodDefinitionThen",
    from: "IN IF IsAbrupt(d) THEN d ELSE Ok(d.s, Empty)",
    to: "IN IF IsAbrupt(d) THEN d ELSE Ok(KeepNameLookup(d.s, obj, s1), Empty)",
  },
  {
    name: "DefineElementThen",
    from: "IN IF IsAbrupt(d) THEN d ELSE Ok(d.s, e)",
    to: "IN IF IsAbrupt(d) THEN d ELSE Ok(KeepNameLookup(d.s, home, r.s), e)",
  },
  {
    name: "SetIntegrityLevel",
    from: "IF IsAbrupt(r) THEN r ELSE Ok(r.s, True)",
    to: "IF IsAbrupt(r) THEN r ELSE Ok(KeepNameLookup(r.s, v, s), True)",
  },
  {
    name: "LocalTime",
    from: "LocalTime(t) == t",
    to: `LocalTime(t) == IF HostRealmFact("isUtc") THEN t ELSE ${LOCAL_TIME_STOP}`,
  },
  {
    name: "UTC",
    from: "UTC(t) == IF NumIsFinite(t) THEN t ELSE NaN",
    to: `UTC(t) == IF ~HostRealmFact("isUtc") THEN ${LOCAL_TIME_STOP} ELSE IF NumIsFinite(t) THEN t ELSE NaN`,
  },
  {
    name: "TimeZoneString",
    from: `N("+0000")`,
    to: `N("+0000") \\o HostRealmFact("zoneName")`,
  },
  {
    name: "TemporalNowBuiltin",
    from: `CASE m = "timeZoneId" -> Ok(s, Str(UTCTimeZone.id))`,
    to: `CASE m = "timeZoneId" -> IF HostRealmFact("isUtc") THEN Ok(s, Str(UTCTimeZone.id)) ELSE ${LOCAL_TIME_STOP}`,
  },
  {
    name: "MathBuiltin",
    from: `[] m = "random" -> MathRandom(s)`,
    to: `[] m = "random" -> RandomCall(s)`,
  },
  {
    name: "DateConstructor",
    from: `IF nt = Undefined THEN Ok(Tick(s), Str(ToDateString(SystemTime(s))))
  ELSE
    LET tv ==
          CASE Len(args) = 0 -> Ok(Tick(s), Num(SystemTime(s)))`,
    to: `IF nt = Undefined THEN ${CLOCK_STOP}
  ELSE
    LET tv ==
          CASE Len(args) = 0 -> ClockRead(s, "date")
            [] Len(args) = 1 /\\ ClockIn(args) -> ClockDate(s, args[1])`,
  },
  {
    name: "ThisTimeValue",
    from: `THEN Ok(s, O(s, v).slots.data)`,
    to: `THEN IF IsClock(O(s, v).slots.data) THEN ${CLOCK_STOP} ELSE Ok(s, O(s, v).slots.data)`,
  },
  {
    name: "DateBuiltin",
    from: `[] m = "now" -> Ok(Tick(s), Num(SystemTime(s)))`,
    to: `[] m = "now" -> ClockRead(s, "date")`,
  },
  {
    name: "SystemUTCEpochNanoseconds",
    from: "TIMul(TI(s.clock), TI(1000000))",
    to: CLOCK_STOP,
  },
  {
    name: "SerializeJSONProperty",
    from: "[] IsNumber(v) -> Ok(t,",
    to: `[] IsNumber(v) /\\ "host" \\in DOMAIN v -> HostValueStop(<<v>>)
       [] IsNumber(v) -> Ok(t,`,
  },
  {
    name: "WeakRefBuiltin",
    from: `ELSE Ok(s, O(s, this).slots.weakRefTarget)`,
    to: `ELSE IF s.task.kind # "main" THEN Assert(FALSE, "tla-ts can't tell whether the host collected a WeakRef's target after the job that kept it")
                  ELSE Ok(s, O(s, this).slots.weakRefTarget)`,
  },
  {
    name: "FinalizationRegistryBuiltin",
    from: `ELSE Ok(SetO(s, this, [O(s, this) EXCEPT !.slots.cells =
                   Append(@, [target |-> a1, heldValue |-> Arg(args, 2),
                              unregisterToken |-> IF token = Undefined THEN Empty ELSE token])]), Undefined)`,
    to: `ELSE IF O(s, O(s, this).slots.cleanupCallback).class # "function"
                 \\/ ~IsEmptyFunctionCode(O(s, O(s, this).slots.cleanupCallback).slots.body.id)
              THEN Assert(FALSE, "tla-ts can't tell when the host collects a registered target, which runs the registry's callback")
              ELSE Ok(SetO(s, this, [O(s, this) EXCEPT !.slots.cells =
                   Append(@, [target |-> a1, heldValue |-> Arg(args, 2),
                              unregisterToken |-> IF token = Undefined THEN Empty ELSE token])]), Undefined)`,
  },
  {
    name: "FinalizationRegistryBuiltin",
    from: `ELSE LET cells == O(s, this).slots.cells`,
    to: `ELSE IF s.task.kind # "main" /\\ O(s, this).slots.cells # <<>>
         THEN Assert(FALSE, "tla-ts can't tell whether the host collected a registered target before a later job unregisters it")
         ELSE LET cells == O(s, this).slots.cells`,
  },
  {
    name: "NotifyWaiters",
    from: `  IN [s |-> ResolveWaiters([s EXCEPT !.waiters = SelectSeq(@, LAMBDA w : w \\notin Range(woken))], woken, SV("ok")),`,
    to: `      pending == SelectSeq(s.tasks, LAMBDA task : task.kind = "waiters")
      removed == [s EXCEPT !.waiters = SelectSeq(@, LAMBDA w : w \\notin Range(woken))]
  IN [s |-> CASE woken = <<>> -> removed
              [] pending = <<>> -> [removed EXCEPT !.tasks = Append(@, [kind |-> "waiters", waiters |-> woken])]
              [] OTHER -> [removed EXCEPT !.tasks = [i \\in DOMAIN @ |-> IF @[i].kind = "waiters" THEN [@[i] EXCEPT !.waiters = @ \\o woken] ELSE @[i]]],`,
  },
  {
    name: "TimeOutWaiter",
    from: `  IN ResolveWaiters(`,
    to: `  IN IF s.tasks # <<>> \\/ O(s, w.capability.promise).slots.fulfillReactions # <<>>
     THEN Assert(FALSE, "tla-ts can't tell whether the host times out this wait, which it may leave as it exits")
     ELSE ResolveWaiters(`,
  },
  {
    name: "RxRepeatSet",
    from: "RxSetRun(env, m, x.e, 0, limit)",
    to: "RxSetPrefix(env, m, x.e, limit)",
  },
  {
    name: "UpdateLegacyRegExpStatics",
    from: "ELSE SetO(s, C, [O(s, C) EXCEPT !.slots.data =",
    to: "ELSE [s EXCEPT !.objs = HeapSet(@, C.id, [O(s, C) EXCEPT !.slots.data =",
  },
  {
    name: "UpdateLegacyRegExpStatics",
    from: "parens |-> [i \\in 1..9 |-> Capture(i)]]])",
    to: "parens |-> [i \\in 1..9 |-> Capture(i)]]])]",
  },
  // V8 backs up to the lead surrogate when lastIndex lands on the trail in Unicode mode.
  {
    name: "RxExecFrom",
    from: "[index |-> lastIndex, r |-> r]",
    to: "[index |-> GetStringIndex(units, input, fullUnicode, first), r |-> r]",
  },
  // V8 keeps RegExp's legacy static properties for any receiver and after a subclass's match.
  {
    name: "RegExpBuiltin",
    from: `IF ~SameValue(this, Intrinsic(s, "RegExp")) \\/ value = Empty THEN ThrowTypeError(s) ELSE Ok(s, Str(value))`,
    to: `IF ~SameValue(this, Intrinsic(s, "RegExp")) \\/ value = Empty THEN Assert(FALSE, "tla-ts can't read a legacy static property of RegExp where V8 keeps a value that JS.tla leaves out") ELSE Ok(s, Str(value))`,
  },
  {
    name: "RegExpBuiltin",
    from: `[] m = "legacySetInput" ->
         IF ~SameValue(this, Intrinsic(s, "RegExp")) THEN ThrowTypeError(s) ELSE`,
    to: `[] m = "legacySetInput" ->
         IF ~SameValue(this, Intrinsic(s, "RegExp")) THEN Assert(FALSE, "tla-ts can't set RegExp.input on another receiver, as V8 does") ELSE`,
  },
  {
    name: "RxExecFrom",
    from: "[] sticky -> None",
    to: '[] sticky \\/ RxRequiresAnchor(o.matcher, "bol") -> None',
  },
  {
    name: "RxRepeatSet",
    from: `IN IF run < min THEN MatchFailure
     ELSE IF greedy THEN RxContinueDown(env, k, x, m.dir, min, run) ELSE RxContinueUp(env, k, x, m.dir, min, run)`,
    to: `IN CASE run < min -> MatchFailure
       [] run > min /\\ RxNeedsBoundary(k, m.dir) ->
            IF run = available THEN RxContinue(env, k, RxAdvanced(x, m.dir, run)) ELSE MatchFailure
       [] greedy -> RxContinueDown(env, k, x, m.dir, min, run)
       [] OTHER -> RxContinueUp(env, k, x, m.dir, min, run)`,
  },
  {
    name: "StringProperties",
    from: `SV("toLocaleLowerCase"), "String", "toLowerCase", 0),\n     M("StringPrototype", SV("toLocaleUpperCase"), "String", "toUpperCase", 0)`,
    to: `SV("toLocaleLowerCase"), "String", "toLocaleLowerCase", 0),\n     M("StringPrototype", SV("toLocaleUpperCase"), "String", "toLocaleUpperCase", 0)`,
  },
  {
    name: "StringMethod",
    from: `    [] m = "toLowerCase" ->`,
    to: `    [] m \\in {"toLocaleLowerCase", "toLocaleUpperCase"} ->
         LET isTailored == HostRealmFact("tailorsCase") IN
         IF Arg(args, 1) # Undefined THEN IntlTransformCase(s, m, units, Arg(args, 1), isTailored)
         ELSE IF isTailored THEN Unsupported(s, <<>>)
         ELSE Ok(s, Str(IF m = "toLocaleLowerCase" THEN ToLowercase(units) ELSE ToUppercase(units)))
    [] m = "toLowerCase" ->`,
  },
  {
    name: "GlobalBuiltin",
    from: `    [] m = "gc" ->`,
    to: `    [] m = "setTimeout" ->
         IF ~IsCallable(s, Arg(args, 1)) THEN Unsupported(s, <<>>)
         ELSE IF ~(Arg(args, 2) = Undefined \\/ (IsNumber(Arg(args, 2)) /\\ ~IsClock(Arg(args, 2)) /\\ ~NumIsNaN(Arg(args, 2).value)
                                                /\\ ~NumLess(Arg(args, 2).value, NumFromInt(0)) /\\ ~NumLess(NumFromInt(1), Arg(args, 2).value)))
         THEN Assert(FALSE, "tla-ts can't run a timer of a delay, which Node's clock times")
         ELSE IF s.hostHandler = Empty
         THEN Ok([s EXCEPT !.tasks = Append(@, [kind |-> "timer", callback |-> Arg(args, 1), this |-> Undefined, args |-> Rest(args, 3), contextFrame |-> s.contextFrame])], Undefined)
         ELSE LET target == Alloc(s, MakeObject(Null, "ordinary", [hostName |-> N("Timeout")]))
                  timeout == ProxyCreate(target.s, target.v, s.hostHandler)
              IN Ok([timeout.s EXCEPT !.tasks = Append(@, [kind |-> "timer", callback |-> Arg(args, 1), this |-> Val(timeout), args |-> Rest(args, 3),
                                                            contextFrame |-> s.contextFrame])],
                    Val(timeout))
    [] m = "gc" ->`,
  },
  {
    name: "AddRealmProperty",
    from: `    [] p.t = "g" ->`,
    to: `    [] p.t = "g" /\\ p.o = "ErrorPrototype" /\\ p.k = SV("stack") ->
         LET g == Alloc(s, BuiltinObject(Intrinsic(s, "FunctionPrototype"), p.get, 0, <<>>, FALSE, Empty, s.realmId))
             st == Alloc(g.s, BuiltinObject(Intrinsic(g.s, "FunctionPrototype"), p.set, 1, <<>>, FALSE, Empty, g.s.realmId))
         IN SetO(st.s, owner, [O(st.s, owner) EXCEPT !.slots = [stackGet |-> g.v, stackSet |-> st.v]])
    [] p.t = "g" ->`,
  },
  {
    name: "ErrorBuiltin",
    from: `    [] m = "getStack" ->
         IF ~IsObject(this) THEN ThrowTypeError(s) ELSE Ok(s, IF O(s, this).class = "error" THEN EmptyStr ELSE Undefined)
    [] m = "setStack" ->
         IF ~IsObject(this) \\/ ~IsString(Arg(args, 1)) THEN ThrowTypeError(s)
         ELSE LET r == SetterThatIgnoresPrototypeProperties(s, this, Intrinsic(s, "ErrorPrototype"), SV("stack"), Arg(args, 1)) IN
              IF IsAbrupt(r) THEN r ELSE Ok(r.s, Undefined)`,
    to: `    [] m = "getStack" ->
         IF ~IsObject(this) \\/ O(s, this).class # "error" THEN Ok(s, Undefined)
         ELSE IF "stack" \\in DOMAIN O(s, this).slots THEN Ok(s, O(s, this).slots.stack)
         ELSE IF "trace" \\notin DOMAIN O(s, this).slots THEN Assert(FALSE, "tla-ts can't read an error's stack as Node writes it")
         ELSE IF "dropped" \\in DOMAIN O(s, this).slots.trace THEN Assert(FALSE, "tla-ts can't read the stack of an error that a model's earlier step made")
         ELSE IF O(s, this).slots.trace.limit < 0 THEN Ok(s, Undefined)
         ELSE LET text == FormatStack(s, this, O(s, this).slots.trace) IN
              IF IsAbrupt(text) THEN text ELSE Ok(SetO(text.s, this, [O(text.s, this) EXCEPT !.slots = [stack |-> Val(text)] @@ @]), Val(text))
    [] m = "setStack" ->
         IF ~IsObject(this) \\/ O(s, this).class # "error" THEN Ok(s, Undefined)
         ELSE Ok(SetO(s, this, [O(s, this) EXCEPT !.slots = [stack |-> Arg(args, 1)] @@ @]), Undefined)`,
  },
  {
    name: "ErrorConstructor",
    from: `LET msg == IF message = Undefined THEN Ok(o.s, Empty) ELSE ToStr(o.s, message) IN
  IF IsAbrupt(msg) THEN msg ELSE
  LET m == IF Val(msg) = Empty THEN Ok(msg.s, Empty) ELSE CreateMethodProperty(msg.s, Val(o), SV("message"), Val(msg)) IN
  LET c == InstallErrorCause(m.s, Val(o), options) IN
  IF IsAbrupt(c) THEN c ELSE Ok(c.s, Val(o))`,
    to: `LET withStack == InstallStack(o.s, Val(o))
      msg == IF message = Undefined THEN Ok(withStack, Empty) ELSE ToStr(withStack, message) IN
  IF IsAbrupt(msg) THEN msg ELSE
  LET m == IF Val(msg) = Empty THEN Ok(msg.s, Empty) ELSE CreateMethodProperty(msg.s, Val(o), SV("message"), Val(msg)) IN
  LET c == InstallErrorCause(m.s, Val(o), options) IN
  IF IsAbrupt(c) THEN c ELSE Ok(CaptureStack(c.s, Val(o), newTarget), Val(o))`,
  },
  {
    name: "CallObject",
    from: `  CASE IsExiting(s) -> Exited(s)
    [] o.class = "builtin" -> InCallerRealm(s, CallBuiltin(EnterRealm(PushCaller(s, f, args), o.slots.realm), f, o.slots.id, this, args, Undefined))
    [] o.class = "bound" -> Call(s, o.slots.target, o.slots.this, o.slots.args \\o args)
    [] o.class = "proxy" -> ProxyCall(s, f, this, args)
    [] o.class = "wrapped" -> InCallerRealm(s, OrdinaryWrappedFunctionCall(EnterRealm(s, o.slots.realm), f, this, args))
    [] OTHER -> InCallerRealm(s, OrdinaryCall(EnterRealm(PushCaller(s, f, args), o.slots.realm), f, this, args))`,
    to: `  CASE IsExiting(s) -> Exited(s)
    [] o.class = "builtin" -> InCallerRealm(s, CallBuiltin(EnterRealm(PushFrame(s, f, this, args, FALSE, <<>>), o.slots.realm), f, o.slots.id, this, args, Undefined))
    [] o.class = "bound" -> Call(s, o.slots.target, o.slots.this, o.slots.args \\o args)
    [] o.class = "proxy" -> ProxyCall(s, f, this, args)
    [] o.class = "wrapped" -> InCallerRealm(s, OrdinaryWrappedFunctionCall(EnterRealm(s, o.slots.realm), f, this, args))
    [] OTHER -> InCallerRealm(s, OrdinaryCall(EnterRealm(PushFrame(s, f, this, args, FALSE, <<>>), o.slots.realm), f, this, args))`,
  },
  {
    name: "ConstructObject",
    from: `  CASE IsExiting(s) -> Exited(s)
    [] o.class = "builtin" -> InCallerRealm(s, CallBuiltin(EnterRealm(PushCaller(s, f, args), o.slots.realm), f, o.slots.id, Undefined, args, newTarget))
    [] o.class = "bound" ->
         Construct(s, o.slots.target, o.slots.args \\o args,
                   IF SameValue(f, newTarget) THEN o.slots.target ELSE newTarget)
    [] o.class = "proxy" -> ProxyConstruct(s, f, args, newTarget)
    [] OTHER -> InCallerRealm(s, OrdinaryConstruct(PushCaller(s, f, args), f, args, newTarget))`,
    to: `  CASE IsExiting(s) -> Exited(s)
    [] o.class = "builtin" -> InCallerRealm(s, CallBuiltin(EnterRealm(PushFrame(s, f, newTarget, args, TRUE, <<>>), o.slots.realm), f, o.slots.id, Undefined, args, newTarget))
    [] o.class = "bound" ->
         Construct(s, o.slots.target, o.slots.args \\o args,
                   IF SameValue(f, newTarget) THEN o.slots.target ELSE newTarget)
    [] o.class = "proxy" -> ProxyConstruct(s, f, args, newTarget)
    [] OTHER -> InCallerRealm(s, OrdinaryConstruct(PushFrame(s, f, newTarget, args, TRUE, <<>>), f, args, newTarget))`,
  },
  {
    name: "DefaultConstructorCall",
    from: `ELSE OrdinaryCreateFromConstructor(s, newTarget, "ObjectPrototype", "ordinary", [none |-> TRUE])`,
    to: `ELSE OrdinaryCreateFromConstructor(s, newTarget, "ObjectPrototype", "ordinary", IF SameValue(f, newTarget) THEN [none |-> TRUE, madeBy |-> f] ELSE [none |-> TRUE])`,
  },
  {
    name: "OrdinaryConstruct",
    from: `OrdinaryCreateFromConstructor(s, newTarget, "ObjectPrototype", "ordinary", [none |-> TRUE])`,
    to: `OrdinaryCreateFromConstructor(s, newTarget, "ObjectPrototype", "ordinary", IF SameValue(f, newTarget) THEN [none |-> TRUE, madeBy |-> f] ELSE [none |-> TRUE])`,
  },
  {
    name: "RunJob",
    from: `  IF job.kind = "thenable" THEN`,
    to: `  IF job.kind = "microtask" THEN Call([s EXCEPT !.task = [kind |-> "microtask"]], job.callback, Undefined, <<>>)
  ELSE IF job.kind = "thenable" THEN`,
  },
  {
    name: "AddPromiseReactions",
    from: `handler |-> IF IsCallable(s, handler) THEN handler ELSE Empty]`,
    to: `handler |-> IF IsCallable(s, handler) THEN handler ELSE Empty, contextFrame |-> s.contextFrame]`,
  },
  {
    name: "ResolvePromiseWith",
    from: `[kind |-> "thenable", promise |-> promise, thenable |-> resolution, then |-> Val(then)]`,
    to: `[kind |-> "thenable", promise |-> promise, thenable |-> resolution, then |-> Val(then), contextFrame |-> then.s.contextFrame]`,
  },
  {
    name: "RunJob",
    from: `        r == Call(fns.s, job.then, job.thenable, <<fns.resolve, fns.reject>>)
    IN IF IsAbrupt(r) THEN Call(r.s, fns.reject, Undefined, <<r.c.value>>) ELSE r
  ELSE
    LET reaction == job.reaction
        result == CASE reaction.handler # Empty -> Call(s, reaction.handler, Undefined, <<job.argument>>)`,
    to: `        r == Call([fns.s EXCEPT !.task = [kind |-> "thenable"]], job.then, job.thenable, <<fns.resolve, fns.reject>>)
    IN IF IsAbrupt(r) THEN Call(r.s, fns.reject, Undefined, <<r.c.value>>) ELSE r
  ELSE
    LET reaction == job.reaction
        task == [kind |-> "reaction", promise |-> IF reaction.capability = Empty THEN Empty ELSE reaction.capability.promise]
        result == CASE reaction.handler # Empty -> Call([s EXCEPT !.task = task], reaction.handler, Undefined, <<job.argument>>)`,
  },
  {
    name: "RunJobs",
    from: `IF IsAbrupt(r) THEN r ELSE RunJobs(r.s)`,
    to: `IF IsAbrupt(r) THEN r ELSE RunJobs([r.s EXCEPT !.task = s.task, !.contextFrame = s.contextFrame])`,
  },
  {
    name: "RunJobs",
    from: `RunJob([s EXCEPT !.jobs = Tail(@)], Head(s.jobs))`,
    to: `RunJob([s EXCEPT !.jobs = Tail(@), !.contextFrame = IF Head(s.jobs).kind = "reaction" THEN Head(s.jobs).reaction.contextFrame ELSE Head(s.jobs).contextFrame], Head(s.jobs))`,
  },
  {
    name: "ThrowError",
    from: `LET a == Alloc(s, MakeObject(Obj(s.realm[kind \\o "Prototype"]), "error", [data |-> Empty])) IN
  ThrowValue(a.s, a.v)`,
    to: `LET a == Alloc(s, MakeObject(Obj(s.realm[kind \\o "Prototype"]), "error", [data |-> Empty, hostMessage |-> TRUE, engine |-> kind])) IN
  ThrowValue(InstallStack(a.s, a.v), a.v)`,
  },
  {
    name: "GetOwnProperty",
    from: `    [] OTHER -> Ok(s, OrdinaryGetOwnProperty(o, k))`,
    to: `    [] o.class = "error" /\\ k = SV("message") /\\ "hostMessage" \\in DOMAIN o.slots ->
         Assert(FALSE, "tla-ts can't read the message that Node writes for an error it throws")
    [] OTHER -> Ok(s, OrdinaryGetOwnProperty(o, k))`,
  },
  {
    name: "OwnPropertyKeys",
    from: `    [] OTHER -> Ok(s, OwnKeysOf(o))`,
    to: `    [] o.class = "error" /\\ "hostMessage" \\in DOMAIN o.slots ->
         Assert(FALSE, "tla-ts can't read the message that Node writes for an error it throws")
    [] OTHER -> Ok(s, OwnKeysOf(o))`,
  },
  {
    name: "CombinatorElementDone",
    from: `d == DefinePropertyOrThrow(error.s, error.v, SV("errors"), DataDesc(Val(values), TRUE, FALSE, TRUE))`,
    to: `d == DefinePropertyOrThrow(InstallStack(error.s, error.v), error.v, SV("errors"), DataDesc(Val(values), TRUE, FALSE, TRUE))`,
  },
  {
    name: "ResumeFrame",
    from: "ResumeFrame(frame, r) ==\n  CASE ",
    to: 'ResumeFrame(frame, r) ==\n  CASE frame.step = "Code" -> ResumeCode(frame.args, r)\n    [] ',
  },
  {
    name: "LoadRequests",
    from: "HostLoadModule(s, request)",
    to: "HostLoadModuleFrom(s, m, request)",
  },
  {
    name: "InitializeEnvironment",
    from: `LET vars == CreateVarBindings(imported.s, env.e, Dedupe(ConcatMap(VarScopedDeclarations(rec.node), BoundNames)), env.e, FALSE, {})
      lexicals == LexicallyScopedDeclarations(rec.node)
  IN Ok(InitializeModuleFunctions(CreateLexicalBindings(vars, env.e, lexicals), ModuleContext(env.e), env.e,
                                  SelectSeq(lexicals, LAMBDA d : d.type \\in FunctionDeclarationTypes)),
        Empty)`,
    to: "ModuleDeclarations(imported.s, ModuleContext(env.e), rec.node)",
  },
  {
    name: "ExecuteModule",
    from: "EvaluateDisposing(s, ModuleContext(ModuleAt(s, m).env), ModuleItems(ModuleAt(s, m).node))",
    to: "RunBody(s, ModuleContext(ModuleAt(s, m).env), ModuleAt(s, m).node.body)",
  },
  {
    name: "ExecuteAsyncModule",
    from: "EvaluateDisposing(then.s, ModuleContext(ModuleAt(s, m).env), ModuleItems(ModuleAt(s, m).node))",
    to: "RunBody(then.s, ModuleContext(ModuleAt(s, m).env), ModuleAt(s, m).node.body)",
  },
  // V8 throws the error of such a root's first evaluation, and gives a rejected promise after.
  {
    name: "ModuleEvaluate",
    from: `LET cap == NewPromiseCapability(SyntheticEvaluate(s, m0), Intrinsic(s, "Promise"))
           resolved == Call(cap.s, Val(cap).resolve, Undefined, <<Undefined>>)
       IN Ok(resolved.s, Val(cap).promise)`,
    to: `LET evaluated == SyntheticEvaluateThen(s, m0, Empty)
           cap == NewPromiseCapability(evaluated.s, Intrinsic(evaluated.s, "Promise"))
           settled == IF IsAbrupt(evaluated) THEN Call(cap.s, Val(cap).reject, Undefined, <<evaluated.c.value>>)
                      ELSE Call(cap.s, Val(cap).resolve, Undefined, <<Undefined>>)
       IN IF IsAbrupt(evaluated) /\\ rec0.status # "evaluated" THEN evaluated ELSE Ok(settled.s, Val(cap).promise)`,
  },
  {
    name: "SyntheticLink",
    from: `SyntheticLink(s, m) ==
  LET env == NewModuleEnvironment(s, s.globalEnv, m)
      created == CreateMutableBinding(env.s, env.e, N("default"), FALSE)
  IN SetModule(InitializeBinding(created.s, env.e, N("default"), Undefined).s, m, [env |-> env.e])`,
    to: `SyntheticLink(s, m) ==
  IF ModuleAt(s, m).env # 0 THEN s ELSE
  LET env == NewModuleEnvironment(s, s.globalEnv, m)
  IN SetModule(BindExportNames(env.s, env.e, SyntheticExportNames(ModuleAt(s, m))), m, [env |-> env.e])`,
  },
  {
    name: "GetExportedNames",
    from: `CASE rec.kind = "synthetic" -> [names |-> <<N("default")>>, set |-> starSet]`,
    to: `CASE rec.kind = "synthetic" -> [names |-> SyntheticExportNames(rec), set |-> starSet]`,
  },
  {
    name: "ResolveExport",
    from: `[result |-> IF name = N("default") THEN Resolved(m, name, FALSE, FALSE) ELSE NoResolution, set |-> resolveSet]`,
    to: `[result |-> IF name \\in Range(SyntheticExportNames(rec)) THEN Resolved(m, name, FALSE, FALSE) ELSE NoResolution, set |-> resolveSet]`,
  },
  {
    name: "InnerModuleEvaluation",
    from: `CASE rec.kind = "synthetic" -> Ok(SyntheticEvaluate(s, m), [stack |-> stack, index |-> index])`,
    to: `CASE rec.kind = "synthetic" -> SyntheticEvaluateThen(s, m, [stack |-> stack, index |-> index])`,
  },
  // import.meta of a module, with the properties that Node gives it (HostGetImportMetaProperties).
  {
    name: "EvaluateImportMeta",
    from: "LET meta == OrdinaryObjectCreate(s, Null) IN",
    to: "LET meta == ImportMeta(s, m) IN",
  },
  {
    name: "ModuleBuiltin",
    from: `    [] m = "importEvaluated" -> ResolveImport(s, data)`,
    to: `    [] m = "importEvaluated" -> ResolveImport(s, data)
    [] m = "require" -> Require(s, data, Arg(args, 1))
    [] m = "moduleExportsGet" ->
         IF Arg(args, 2) # SV("exports") THEN Assert(FALSE, "tla-ts can't use a CommonJS module's module other than for module.exports")
         ELSE Get(s, Arg(args, 1), SV("exports"))
    [] m = "moduleExportsSet" ->
         IF Arg(args, 2) # SV("exports") THEN Assert(FALSE, "tla-ts can't use a CommonJS module's module other than for module.exports")
         ELSE ResultThen(True, Set(s, Arg(args, 1), SV("exports"), Arg(args, 3), TRUE))
    [] m = "requireApply" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all") IN
         IF IsAbrupt(list) THEN list ELSE Call(list.s, Arg(args, 1), Arg(args, 2), Val(list))
    [] m = "hostGlobal" -> Ok(s, data)
    [] m = "domGet" ->
         LET owners == DomOwners(s, data, Arg(args, 3), Arg(args, 2)) IN
         IF owners # {} THEN DomStop(owners, Arg(args, 2)) ELSE GetV(s, Arg(args, 1), Arg(args, 2), Arg(args, 3))
    [] m = "domSet" ->
         LET owners == DomOwners(s, data, Arg(args, 4), Arg(args, 2)) IN
         IF owners # {} THEN DomStop(owners, Arg(args, 2)) ELSE SetV(s, Arg(args, 1), Arg(args, 2), Arg(args, 3), Arg(args, 4))
    [] m = "domHas" ->
         LET owners == DomOwners(s, data, Undefined, Arg(args, 2)) IN
         IF owners = {} THEN HasProperty(s, Arg(args, 1), Arg(args, 2))
         ELSE IF data # SV("node") /\\ \\A owner \\in owners : ~owner.isOptional THEN Ok(s, True)
         ELSE DomStop(owners, Arg(args, 2))
    [] m = "performanceGet" ->
         IF Arg(args, 2) # SV("now") THEN HostStop(N("performance")) ELSE Get(s, Arg(args, 1), Arg(args, 2))
    [] m = "performanceSet" ->
         IF Arg(args, 2) # SV("now") \\/ ~IsObject(Arg(args, 4)) \\/ O(s, Arg(args, 4)).class # "proxy" \\/ O(s, Arg(args, 4)).slots.target # Arg(args, 1)
         THEN HostStop(N("performance"))
         ELSE ResultThen(True, CreateDataProperty(s, Arg(args, 1), SV("now"), Arg(args, 3)))
    [] m = "navigatorGet" ->
         CASE Arg(args, 2) = SV("userAgent") /\\ HostNavigator("known") -> Ok(s, Str(HostNavigator("userAgent")))
           [] Arg(args, 2) = SV("platform") /\\ HostNavigator("known") -> Ok(s, Str(HostNavigator("platform")))
           [] Arg(args, 2) = SV("language") /\\ HostNavigator("known") -> Ok(s, Str(HostNavigator("language")))
           [] Arg(args, 2) \\in {SV("userAgent"), SV("platform"), SV("language"), SV("constructor"), SV("hardwareConcurrency"),
                               SV("languages"), SV("locks")} ->
                HostStop(N("navigator.") \\o Arg(args, 2).value)
           [] OTHER -> GetV(s, Arg(args, 1), Arg(args, 2), Arg(args, 3))
    [] m = "queueMicrotask" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all") IN
         IF IsAbrupt(list) THEN list
         ELSE IF ~IsCallable(list.s, Arg(Val(list), 1)) THEN HostStop(N("queueMicrotask"))
         ELSE Ok(EnqueueJob(list.s, [kind |-> "microtask", callback |-> Arg(Val(list), 1), contextFrame |-> list.s.contextFrame]), Undefined)
    [] m \\in {"atob", "btoa"} ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all") IN
         IF IsAbrupt(list) THEN list
         ELSE IF Val(list) = <<>> THEN Assert(FALSE, "tla-ts can't run Node's ERR_MISSING_ARGS, which it doesn't model yet") ELSE
         LET str == ToStr(list.s, Arg(Val(list), 1)) IN
         IF IsAbrupt(str) THEN str ELSE IF m = "atob" THEN Atob(str.s, Val(str).value) ELSE Btoa(str.s, Val(str).value)
    [] m = "setImmediate" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all") IN
         IF IsAbrupt(list) THEN list
         ELSE IF ~IsCallable(list.s, Arg(Val(list), 1)) THEN HostStop(N("setImmediate")) ELSE
         LET target == Alloc(list.s, MakeObject(Null, "ordinary", [hostName |-> N("Immediate")]))
             immediate == ProxyCreate(target.s, target.v, s.hostHandler)
         IN Ok([immediate.s EXCEPT !.tasks = Append(@, [kind |-> "immediate", callback |-> Arg(Val(list), 1), this |-> Val(immediate),
                                                        args |-> Rest(Val(list), 2), contextFrame |-> s.contextFrame])], Val(immediate))
    [] m = "clearImmediate" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all")
             immediate == Arg(Val(list), 1)
         IN IF IsAbrupt(list) THEN list
            ELSE IF ~ToBooleanValue(immediate) THEN Ok(list.s, Undefined)
            ELSE IF ~IsHostObject(list.s, immediate, N("Immediate")) THEN HostStop(N("clearImmediate"))
            ELSE Ok([list.s EXCEPT !.tasks = SelectSeq(@, LAMBDA task : task.this # immediate)], Undefined)
    [] m = "replaceableGet" -> Ok(s, O(s, data).slots.value)
    [] m = "replaceableSet" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all") IN
         IF IsAbrupt(list) THEN list ELSE Ok(SetO(list.s, data, [O(list.s, data) EXCEPT !.slots.value = Arg(Val(list), 1)]), Undefined)
    [] m = "hostMethodGet" -> IF Arg(args, 2) \\notin {SV("name"), SV("length")} THEN HostStop(data) ELSE Get(s, Arg(args, 1), Arg(args, 2))
    [] m = "performanceNow" ->
         IF ~IsObject(Arg(args, 2)) \\/ O(s, Arg(args, 2)).class # "proxy" \\/ O(s, Arg(args, 2)).slots.target # data
         THEN HostStop(N("performance.now")) ELSE ClockRead(s, "perf")
    [] m = "consoleGet" ->
         IF Arg(args, 2) \\notin {SV("log"), SV("info"), SV("debug"), SV("warn"), SV("error"), SV("timeStamp"),
                                  SV("group"), SV("groupCollapsed"), SV("groupEnd"), SV("createTask")}
         THEN Assert(FALSE, "tla-ts can't use the host's console other than to write primitives and createTask")
         ELSE Get(s, Arg(args, 1), Arg(args, 2))
    [] m = "headersConstruct" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 2), "all")
             init == Arg(Val(list), 1)
             h == HeadersObject(list.s, <<>>, <<>>)
         IN IF IsAbrupt(list) THEN list
            ELSE IF ~IsHostView(list.s, Arg(args, 3), Arg(args, 1)) THEN HostStop(N("Headers"))
            ELSE IF init = Undefined THEN h
            ELSE LET converted == HeadersInit(h.s, init, N("Headers constructor"), N("init"))
                 IN IF IsAbrupt(converted) THEN converted ELSE HeadersInitFill(converted.s, Val(h), Val(converted))
    [] m = "headersGet" ->
         CASE ~IsHostView(s, Arg(args, 3), Arg(args, 1)) -> HostStop(N("Headers"))
           [] Arg(args, 2) \\in {SV("append"), SV("delete"), SV("get"), SV("has"), SV("set"), SV("getSetCookie"), SV("keys"), SV("values"), SV("entries"), SV("forEach")} ->
                Ok(s, HeadersMethod(s, Arg(args, 2)))
           [] Arg(args, 2) = SymIterator -> Ok(s, HeadersMethod(s, SV("entries")))
           [] Arg(args, 2) = SymToStringTag -> Ok(s, SV("Headers"))
           [] IsSymbol(Arg(args, 2)) \\/ Arg(args, 2) = SV("constructor") -> HostStop(N("Headers"))
           [] OTHER -> GetV(s, Intrinsic(s, "ObjectPrototype"), Arg(args, 2), Arg(args, 3))
    [] m = "headersIteratorGet" ->
         CASE ~IsHostView(s, Arg(args, 3), Arg(args, 1)) -> HostStop(N("Headers Iterator"))
           [] Arg(args, 2) = SV("next") -> Ok(s, HeadersMethod(s, SV("next")))
           [] Arg(args, 2) = SymToStringTag -> Ok(s, SV("Headers Iterator"))
           [] OTHER -> GetV(s, Intrinsic(s, "IteratorPrototype"), Arg(args, 2), Arg(args, 3))
    [] m \\in {"headersAppend", "headersDelete", "headersGetValue", "headersHas", "headersSet", "headersGetSetCookie", "headersKeys", "headersValues",
              "headersEntries", "headersForEach"} /\\ ~IsHeaders(s, this) -> HostStop(N("Headers"))
    [] m \\in {"headersAppend", "headersSet"} ->
         LET prefix == IF m = "headersAppend" THEN N("Headers.append") ELSE N("Headers.set")
             name == ByteString(s, Arg(args, 1), prefix, N("name"))
             value == IF IsAbrupt(name) THEN name ELSE ByteString(name.s, Arg(args, 2), prefix, N("value"))
         IN IF Len(args) < 2 THEN HeadersArity(s, prefix, 2, Len(args))
            ELSE IF IsAbrupt(value) THEN value
            ELSE HeadersAppend(value.s, this, Val(name).value, Val(value).value, prefix, m = "headersAppend")
    [] m \\in {"headersDelete", "headersGetValue", "headersHas"} ->
         LET prefix == CASE m = "headersDelete" -> N("Headers.delete") [] m = "headersGetValue" -> N("Headers.get") [] OTHER -> N("Headers.has")
             name == ByteString(s, Arg(args, 1), prefix, N("name"))
             lower == HeaderLowercase(Val(name).value)
             pairs == HeadersPairs(name.s, this)
             found == HeaderIndex(pairs, Str(lower))
         IN CASE Len(args) < 1 -> HeadersArity(s, prefix, 1, 0)
              [] IsAbrupt(name) -> name
              [] ~IsHeaderName(Val(name).value) -> HeaderInvalid(name.s, prefix, Val(name).value, N("name"))
              [] m = "headersDelete" -> Ok(HeadersRemove(name.s, this, lower), Undefined)
              [] m = "headersHas" -> Ok(name.s, Bool(found # {}))
              [] found = {} -> Ok(name.s, Null)
              [] OTHER -> Ok(name.s, pairs[(CHOOSE i \\in found : TRUE) + 1])
    [] m = "headersGetSetCookie" ->
         LET cookies == HeadersCookies(s, this)
             list == CreateArrayFromList(s, cookies)
             it == GetIterator(list.s, Val(list), "sync")
             values == IF IsAbrupt(it) THEN it ELSE IteratorToList(it.s, Val(it), <<>>)
         IN IF cookies = <<>> THEN CreateArrayFromList(s, <<>>)
            ELSE IF IsAbrupt(values) THEN values ELSE CreateArrayFromList(values.s, Val(values))
    [] m \\in {"headersKeys", "headersValues", "headersEntries"} ->
         HeadersIterator(s, this, CASE m = "headersKeys" -> N("key") [] m = "headersValues" -> N("value") [] OTHER -> N("key+value"))
    [] m = "headersForEach" ->
         LET global == OrdinaryGetOwnProperty(O(s, Intrinsic(s, "GlobalObject")), SV("globalThis"))
             it == HeadersIterator(s, this, N("key+value"))
             record == GetIterator(it.s, Val(it), "sync")
         IN CASE Arg(args, 2) = Undefined /\\ (global = Absent \\/ ~IsDataDescriptor(global)) -> HostStop(N("Headers"))
              [] Len(args) < 1 -> HeadersArity(s, N("Headers.forEach"), 1, 0)
              [] ~IsCallable(s, Arg(args, 1)) -> ThrowMessage(s, "TypeError", N("Failed to execute 'forEach' on 'Headers': parameter 1 is not of type 'Function'."))
              [] IsAbrupt(record) -> record
              [] OTHER -> HeadersEach(record.s, Val(record), Arg(args, 1), IF Arg(args, 2) = Undefined THEN global.value ELSE Arg(args, 2), this)
    [] m = "headersNext" ->
         LET target == O(s, this).slots.target
             h == HiddenGet(s, target, SV("headers"))
             kind == HiddenGet(s, target, SV("kind"))
             index == HiddenGet(s, target, SV("index")).value.i
             entries == HeadersEntries(s, h)
             moved == HiddenSet(s, target, SV("index"), IntV(index + 1))
             value == CASE kind = SV("key") -> Ok(moved, entries[index + 1][1])
                         [] kind = SV("value") -> Ok(moved, entries[index + 1][2])
                         [] OTHER -> CreateArrayFromList(moved, entries[index + 1])
         IN CASE ~IsHostObject(s, this, N("Headers Iterator")) -> HostStop(N("Headers Iterator"))
              [] Len(HeadersPairs(s, h)) > 64 /\\ ~IsIntrinsicSort(s) -> Assert(FALSE, "tla-ts can't sort Node's Headers with a replaced Array.prototype.sort")
              [] index >= Len(entries) -> CreateIterResultObject(s, Undefined, TRUE)
              [] OTHER -> CreateIterResultObject(value.s, Val(value), FALSE)
    [] m = "responseConstruct" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 2), "all")
             body == Arg(Val(list), 1)
             init == Arg(Val(list), 2)
         IN IF IsAbrupt(list) THEN list
            ELSE IF ~IsHostView(list.s, Arg(args, 3), Arg(args, 1)) \\/ ~(IsNullish(body) \\/ IsString(body)) \\/ ~(IsNullish(init) \\/ IsObject(init))
            THEN HostStop(N("Response"))
            ELSE ResponseFromInit(list.s, IF IsString(body) THEN Str(ToWellFormed(body.value, 0, <<>>)) ELSE Null, init)
    [] m = "responseGet" ->
         LET target == Arg(args, 1)
             key == Arg(args, 2)
             status == HiddenGet(s, target, SV("status")).value.i
         IN CASE ~IsHostView(s, Arg(args, 3), target) -> HostStop(N("Response"))
              [] key \\in {SV("status"), SV("statusText"), SV("headers")} -> Ok(s, HiddenGet(s, target, key))
              [] key = SV("bodyUsed") -> Ok(s, HiddenGet(s, target, SV("used")))
              [] key = SV("ok") -> Ok(s, Bool(status >= 200 /\\ status <= 299))
              [] key = SV("type") -> Ok(s, SV("default"))
              [] key = SV("url") -> Ok(s, EmptyStr)
              [] key = SV("redirected") -> Ok(s, False)
              [] key = SV("body") /\\ HiddenGet(s, target, SV("body")) = Null -> Ok(s, Null)
              [] key \\in {SV("text"), SV("json")} -> Ok(s, HiddenGet(s, HiddenGet(s, s.hostHandler, SV("responseMethods")), key))
              [] key = SymToStringTag -> Ok(s, SV("Response"))
              [] key # SymToPrimitive /\\ (IsSymbol(key) \\/ key \\in {SV("constructor"), SV("body"), SV("clone"), SV("arrayBuffer"), SV("blob"), SV("bytes"), SV("formData"),
                                           SV("textStream")}) ->
                   HostStop(N("Response"))
              [] OTHER -> GetV(s, Intrinsic(s, "ObjectPrototype"), key, Arg(args, 3))
    [] m \\in {"responseText", "responseJson"} ->
         LET target == O(s, this).slots.target
             body == HiddenGet(s, target, SV("body"))
             cap == NewPromiseCapability(s, Intrinsic(s, "Promise"))
             read == CreateBuiltinFunction(cap.s, <<"Module", "responseRead">>, 0, <<>>,
                                           [target |-> target, resolve |-> Val(cap).resolve, reject |-> Val(cap).reject, isJson |-> m = "responseJson", hop |-> 1, contextFrame |-> s.contextFrame])
             used == HiddenSet(read.s, target, SV("used"), True)
             settled == ResponseSettle(cap.s, <<>>, m = "responseJson", Val(cap).resolve, Val(cap).reject)
         IN CASE ~IsHostObject(s, this, N("Response")) -> HostStop(N("Response"))
              [] IsAbrupt(cap) -> cap
              [] body = Null -> IF IsAbrupt(settled) THEN settled ELSE Ok(settled.s, Val(cap).promise)
              [] HiddenGet(s, target, SV("used")) = True ->
                   RejectWith(ThrowMessage(cap.s, "TypeError", N("Body is unusable: Body has already been read")), Val(cap))
              [] HiddenGet(s, target, SV("started")) = True -> Ok(EnqueueJob(used, [kind |-> "microtask", callback |-> Val(read), contextFrame |-> s.contextFrame]), Val(cap).promise)
              [] OTHER -> Ok(HiddenSet(used, target, SV("pending"), Val(read)), Val(cap).promise)
    [] m = "responseStart" ->
         LET pending == HiddenGet(s, data, SV("pending"))
             started == HiddenSet(s, data, SV("started"), True)
         IN Ok(IF pending = Undefined THEN started ELSE EnqueueJob(started, [kind |-> "microtask", callback |-> pending, contextFrame |-> O(s, pending).slots.data.contextFrame]), Undefined)
    [] m = "responseRead" ->
         LET next == CreateBuiltinFunction(s, <<"Module", "responseRead">>, 0, <<>>, [data EXCEPT !.hop = 2])
             settled == ResponseSettle(s, HiddenGet(s, data.target, SV("body")).value, data.isJson, data.resolve, data.reject)
         IN CASE data.hop = 1 -> Ok(EnqueueJob(next.s, [kind |-> "microtask", callback |-> Val(next), contextFrame |-> data.contextFrame]), Undefined)
              [] IsAbrupt(settled) -> settled
              [] OTHER -> Ok(settled.s, Undefined)
    [] m = "messageChannelConstruct" ->
         IF ~IsHostView(s, Arg(args, 3), Arg(args, 1)) THEN HostStop(N("MessageChannel")) ELSE MessageChannelObject(s, data)
    [] m = "messageChannelGet" ->
         IF Arg(args, 2) \\notin {SV("port1"), SV("port2")} THEN HostStop(N("MessageChannel")) ELSE Get(s, Arg(args, 1), Arg(args, 2))
    [] m = "messagePortGet" ->
         CASE Arg(args, 2) = SV("onmessage") /\\ IsHostView(s, Arg(args, 3), Arg(args, 1)) -> Get(s, Arg(args, 1), SV("onmessage"))
           [] Arg(args, 2) \\in {SV("postMessage"), SV("close")} -> Get(s, data, Arg(args, 2))
           [] OTHER -> HostStop(N("MessagePort"))
    [] m = "messagePortSet" ->
         IF Arg(args, 2) # SV("onmessage") \\/ ~IsHostView(s, Arg(args, 4), Arg(args, 1)) \\/ ~IsCallable(s, Arg(args, 3))
         THEN HostStop(N("MessagePort"))
         ELSE Ok(SetPortField(SetPortField(s, Arg(args, 4), SV("onmessage"), Arg(args, 3)), Arg(args, 4), SV("started"), True), True)
    [] m = "portPostMessage" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all")
             port == Arg(args, 2)
         IN IF IsAbrupt(list) THEN list
            ELSE IF ~IsHostObject(list.s, port, N("MessagePort")) \\/ Len(Val(list)) # 1 \\/ IsObject(Arg(Val(list), 1))
                    \\/ Arg(Val(list), 1).type = "symbol" \\/ PortField(list.s, port, SV("closed")) = True
            THEN HostStop(N("MessagePort"))
            ELSE Ok([list.s EXCEPT !.tasks = Append(@, [kind |-> "message", port |-> PortField(list.s, port, SV("peer")), data |-> Arg(Val(list), 1)])],
                    Undefined)
    [] m = "portClose" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all")
             port == Arg(args, 2)
         IN IF IsAbrupt(list) THEN list
            ELSE IF ~IsHostObject(list.s, port, N("MessagePort")) \\/ Val(list) # <<>>
                    \\/ \\E i \\in DOMAIN list.s.tasks : list.s.tasks[i].kind = "message" /\\ list.s.tasks[i].port \\in {port, PortField(list.s, port, SV("peer"))}
            THEN HostStop(N("MessagePort"))
            ELSE Ok(SetPortField(SetPortField(list.s, port, SV("closed"), True), PortField(list.s, port, SV("peer")), SV("closed"), True), Undefined)
    [] m = "messageEventGet" ->
         IF Arg(args, 2) # SV("data") \\/ ~IsHostView(s, Arg(args, 3), Arg(args, 1)) THEN HostStop(N("MessageEvent")) ELSE Ok(s, data)
    [] m = "abortControllerGet" ->
         IF Arg(args, 2) \\notin {SV("signal"), SV("abort")} \\/ ~IsHostView(s, Arg(args, 3), Arg(args, 1))
         THEN HostStop(N("AbortController")) ELSE Ok(s, OwnDataValue(O(s, Arg(args, 1)), Arg(args, 2)))
    [] m = "abortSignalGet" ->
         CASE ~IsHostView(s, Arg(args, 3), Arg(args, 1)) -> HostStop(N("AbortSignal"))
           [] Arg(args, 2) = SV("aborted") \\/ Arg(args, 2) = SV("reason") -> Ok(s, OwnDataValue(O(s, Arg(args, 1)), Arg(args, 2)))
           [] Arg(args, 2) \\in {SV("throwIfAborted"), SV("addEventListener"), SV("removeEventListener")} ->
                Ok(s, HiddenGet(s, HiddenGet(s, s.hostHandler, SV("signalMethods")), Arg(args, 2)))
           [] OTHER -> HostStop(N("AbortSignal"))
    [] m = "abortSignalHas" -> IF Arg(args, 2) # SV("aborted") THEN HostStop(N("AbortSignal")) ELSE Ok(s, True)
    [] m = "domExceptionGet" ->
         CASE ~IsHostView(s, Arg(args, 3), Arg(args, 1)) -> HostStop(N("DOMException"))
           [] Arg(args, 2) = SV("name") -> Ok(s, data.name)
           [] Arg(args, 2) = SV("message") -> Ok(s, data.message)
           [] Arg(args, 2) = SV("code") -> Ok(s, data.code)
           [] OTHER -> HostStop(N("DOMException"))
    [] m = "controllerAbort" ->
         IF ~IsHostObject(s, this, N("AbortController")) THEN HostStop(N("AbortController")) ELSE
         LET signal == OwnDataValue(O(s, O(s, this).slots.target), SV("signal"))
         IN IF PortField(s, signal, SV("aborted")) = True THEN Ok(s, Undefined) ELSE
            LET reason == AbortReason(s, Arg(args, 1)) IN AbortSignalWith(reason.s, signal, Val(reason))
    [] m = "signalThrowIfAborted" ->
         IF ~IsHostObject(s, this, N("AbortSignal")) THEN HostStop(N("AbortSignal"))
         ELSE IF PortField(s, this, SV("aborted")) = True THEN ThrowValue(s, PortField(s, this, SV("reason"))) ELSE Ok(s, Undefined)
    [] m = "signalAddListener" ->
         IF ~IsHostObject(s, this, N("AbortSignal")) \\/ Len(args) < 2 THEN HostStop(N("AbortSignal")) ELSE
         LET options == ListenerOptions(s, Arg(args, 3)) IN
         IF IsAbrupt(options) THEN options
         ELSE IF ~IsCallable(options.s, Arg(args, 2)) \\/ IsSymbol(Arg(args, 1)) THEN HostStop(N("AbortSignal")) ELSE
         LET type == ToStr(options.s, Arg(args, 1)) IN
         IF IsAbrupt(type) THEN type ELSE Ok(AddListener(type.s, this, Val(type), Arg(args, 2), Val(options)), Undefined)
    [] m = "signalRemoveListener" ->
         IF ~IsHostObject(s, this, N("AbortSignal")) \\/ Len(args) < 2 THEN HostStop(N("AbortSignal"))
         ELSE IF Arg(args, 2) \\in {Undefined, Null} THEN Ok(s, Undefined)
         ELSE IF ~IsCallable(s, Arg(args, 2)) \\/ IsSymbol(Arg(args, 1)) THEN HostStop(N("AbortSignal")) ELSE
         LET type == ToStr(s, Arg(args, 1))
             options == Arg(args, 3)
         IN IF IsAbrupt(type) THEN type
            ELSE IF IsBoolean(options) THEN Ok(RemoveListener(type.s, this, Val(type), Arg(args, 2), options), Undefined)
            ELSE IF options \\in {Undefined, Null} THEN Ok(RemoveListener(type.s, this, Val(type), Arg(args, 2), False), Undefined) ELSE
            LET capture == GetValueProperty(type.s, options, SV("capture")) IN
            IF IsAbrupt(capture) THEN capture
            ELSE Ok(RemoveListener(capture.s, this, Val(type), Arg(args, 2), Bool(Val(capture) = True)), Undefined)
    [] m = "listenerRejected" ->
         Assert(FALSE, "tla-ts can't run the rejection of what an abort listener returns, which Node throws again in a later tick")
    [] m = "abortEventGet" ->
         CASE ~IsHostView(s, Arg(args, 3), Arg(args, 1)) -> HostStop(N("Event"))
           [] Arg(args, 2) = SV("type") -> Ok(s, SV("abort"))
           [] Arg(args, 2) = SV("target") -> Ok(s, HiddenGet(s, Arg(args, 1), SV("target")))
           [] OTHER -> HostStop(N("Event"))
    [] m = "signalTimeout" ->
         LET delay == Arg(args, 1) IN
         IF ~IsIntegralNumber(delay) \\/ NumLess(delay.value, PosZero) \\/ ~NumLess(delay.value, NumFromBigNat(FALSE, BNPow2(32), 0))
         THEN Assert(FALSE, "tla-ts can't throw Node's error for a delay of AbortSignal.timeout that isn't a whole number from 0 to 4294967295")
         ELSE IF ~NumLess(delay.value, NumFromBigNat(FALSE, BNPow2(31), 0))
         THEN Assert(FALSE, "tla-ts can't print the TimeoutOverflowWarning that Node prints for a delay of AbortSignal.timeout over 2147483647") ELSE
         LET signal == AbortSignalObject(s, False, Undefined)
             timedOut == HiddenGet(signal.s, HiddenGet(signal.s, signal.s.hostHandler, SV("signalMethods")), SV("timedOut"))
         IN Ok([signal.s EXCEPT !.tasks = Append(@, [kind |-> "unrefTimer", callback |-> timedOut, this |-> Val(signal), args |-> <<>>,
                                                     isFresh |-> TRUE, isLate |-> NumLess(NumFromInt(1), delay.value),
                                                     contextFrame |-> s.contextFrame])], Val(signal))
    [] m = "signalTimedOut" ->
         LET reason == DOMExceptionObject(s, [name |-> SV("TimeoutError"), message |-> SV("The operation was aborted due to timeout"), code |-> IntV(23)])
         IN AbortSignalWith(reason.s, this, Val(reason))
    [] m = "signalAny" ->
         LET signals == Arg(args, 1) IN
         IF ~IsObject(signals) THEN SequenceStop ELSE
         LET method == Get(s, signals, SymIterator) IN
         IF IsAbrupt(method) THEN method ELSE IF ~IsCallable(method.s, Val(method)) THEN SequenceStop ELSE
         LET iterator == Call(method.s, Val(method), signals, <<>>) IN
         IF IsAbrupt(iterator) THEN iterator ELSE IF ~IsObject(Val(iterator)) THEN SequenceStop ELSE
         LET next == Get(iterator.s, Val(iterator), SV("next")) IN
         IF IsAbrupt(next) THEN next ELSE IF ~IsCallable(next.s, Val(next)) THEN SequenceStop ELSE
         LET list == SignalSequence(next.s, Val(iterator), Val(next), <<>>) IN
         IF IsAbrupt(list) THEN list ELSE
         LET result == AbortSignalObject(list.s, False, Undefined)
             composite == SetPortField(result.s, Val(result), SV("sources"), Undefined)
         IN IF Val(list) = <<>> THEN Ok(composite, Val(result)) ELSE AnyFrom(composite, Val(result), Val(list))
    [] m = "signalAbort" ->
         LET reason == AbortReason(s, Arg(args, 1)) IN AbortSignalObject(reason.s, True, Val(reason))
    [] m = "bufferGet" -> IF Arg(args, 2) # SV("from") THEN HostStop(N("Buffer")) ELSE Ok(s, data)
    [] m = "bufferFrom" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all") IN
         IF IsAbrupt(list) THEN list
         ELSE IF ~IsString(Arg(Val(list), 1)) \\/ Arg(Val(list), 2) # SV("binary") THEN HostStop(N("Buffer")) ELSE
         LET units == Arg(Val(list), 1).value
             instance == Alloc(list.s, MakeObject(Null, "ordinary", [hostName |-> N("Buffer"), bytes |-> [i \\in DOMAIN units |-> units[i] % 256]]))
         IN StoppingProxy(instance.s, instance.v, N("Buffer"), <<[trap |-> SV("get"), method |-> "bufferInstanceGet", data |-> data]>>)
    [] m = "bufferInstanceGet" -> IF Arg(args, 2) # SV("toString") THEN HostStop(N("Buffer")) ELSE Ok(s, data)
    [] m = "bufferToString" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all")
             buffer == Arg(args, 2)
         IN IF IsAbrupt(list) THEN list
            ELSE IF ~IsObject(buffer) \\/ O(s, buffer).class # "proxy" \\/ "bytes" \\notin DOMAIN O(s, O(s, buffer).slots.target).slots
                    \\/ Arg(Val(list), 1) # SV("base64")
            THEN HostStop(N("Buffer"))
            ELSE Btoa(list.s, O(s, O(s, buffer).slots.target).slots.bytes)
    [] m = "textEncoderGet" ->
         CASE Arg(args, 2) = SV("encode") -> Ok(s, data)
           [] Arg(args, 2) = SV("encoding") -> Ok(s, SV("utf-8"))
           [] OTHER -> HostStop(N("TextEncoder"))
    [] m = "textEncode" ->
         IF ~IsObject(this) \\/ O(s, this).class # "proxy" \\/ O(s, O(s, this).slots.target).slots # [hostName |-> N("TextEncoder")]
         THEN HostStop(N("TextEncoder"))
         ELSE TextEncode(s, IF Arg(args, 1) = Undefined THEN EmptyStr ELSE Arg(args, 1))
    [] m = "hostLoad" ->
         LET referrer == ModuleNode(NumToSmallInt(Arg(args, 1).value))
             specifier == Arg(args, 2).value
             name == SubSeq(specifier, 3, Len(specifier))
         IN IF specifier \\notin DOMAIN referrer.targets /\\
               ~(/\\ referrer.names # {} /\\ Len(specifier) > 2 /\\ specifier[1] = 46 /\\ specifier[2] = 47
                 /\\ name \\notin referrer.names \\cup {<<46>>, <<46, 46>>}
                 /\\ \\A i \\in DOMAIN name : name[i] \\in 33..126 \\ {35, 37, 47, 63, 92})
            THEN Assert(FALSE, "tla-ts can't import a module other than a file that a string names")
         ELSE IF specifier \\notin DOMAIN referrer.targets \\/ referrer.targets[specifier] = 0 THEN
           LET target == OrdinaryObjectCreate(s, Null)
               error == StoppingProxy(target.s, Val(target), N("error of an import that it finds no module for"), <<>>)
           IN ThrowValue(error.s, Val(error))
         ELSE
         LET node == ModuleNode(referrer.targets[specifier]) IN
         IF (node.kind = "json") # (Arg(args, 3) = SV("json")) \\/ Arg(args, 3) \\notin {Undefined, SV("json")}
         THEN Assert(FALSE, "tla-ts can't import a module of another type than its attributes', where Node's error names it") ELSE
         LET loaded == LoadModuleNode(s, node) IN
         IF IsAbrupt(loaded) THEN loaded ELSE
         LET loading == LoadRequestedModules(loaded.s, Val(loaded)) IN
         IF Slots(loading.s, Val(loading)).state = "rejected" THEN ThrowRejection(loading.s, Val(loading))
         ELSE Ok(loading.s, IntV(Val(loaded)))
    \\* The class, code, message, and url, or undefined, of the error that Node's resolution throws
    \\* for a specifier of the referrer, where the files alone decide it, or undefined.
    [] m = "hostFailure" ->
         LET referrer == ModuleNode(NumToSmallInt(Arg(args, 1).value))
             specifier == Arg(args, 2).value
         IN IF specifier \\notin DOMAIN referrer.failures THEN Ok(s, Undefined) ELSE
            LET failure == referrer.failures[specifier] IN
            CreateArrayFromList(s, <<Str(failure.name), Str(failure.code), Str(failure.message), IF failure.hasUrl THEN Str(failure.url) ELSE Undefined>>)
    \\* An error without the frames that its constructor captured, whose stack V8 writes with Node's.
    [] m = "hostUntrace" ->
         Ok(SetO(s, Arg(args, 1), [O(s, Arg(args, 1)) EXCEPT !.slots = [k \\in DOMAIN @ \\ {"trace"} |-> @[k]]]), Arg(args, 1))
    [] m = "hostDependencies" ->
         LET rec == ModuleAt(s, NumToSmallInt(Arg(args, 1).value)) IN
         CreateArrayFromList(s, IF rec.kind = "source" THEN MapSeq(rec.requests, LAMBDA r : IntV(rec.loaded[r])) ELSE <<>>)
    \\* V8's status of the module, as Node's ModuleWrap reads it.
    [] m = "hostStatus" ->
         LET rec == ModuleAt(s, NumToSmallInt(Arg(args, 1).value)) IN
         Ok(s, CASE rec.kind # "source" -> IF rec.env # 0 THEN SV("instantiated") ELSE SV("uninstantiated")
                 [] rec.status = "evaluated" /\\ rec.error # Empty -> SV("errored")
                 [] rec.status \\in {"evaluating", "evaluating-async", "evaluated"} -> SV("evaluated")
                 [] rec.status = "linked" -> SV("instantiated")
                 [] OTHER -> SV("uninstantiated"))
    [] m = "hostError" -> Ok(s, ModuleAt(s, NumToSmallInt(Arg(args, 1).value)).error)
    [] m = "hostInstantiate" -> ResultThen(Undefined, ModuleLink(s, NumToSmallInt(Arg(args, 1).value)))
    [] m = "hostHasAsyncGraph" -> Ok(s, Bool(IsAsyncGraph(s, <<NumToSmallInt(Arg(args, 1).value)>>, {})))
    [] m = "hostEvaluate" -> ModuleEvaluate(s, NumToSmallInt(Arg(args, 1).value))
    [] m = "hostEvaluateSync" ->
         LET promise == ModuleEvaluate(s, NumToSmallInt(Arg(args, 1).value)) IN
         CASE IsAbrupt(promise) -> promise
           [] Slots(promise.s, Val(promise)).state = "rejected" -> ThrowRejection(promise.s, Val(promise))
           [] OTHER -> Ok(promise.s, Undefined)
    [] m = "hostExplain" -> Ok(ExplainCommonJSGlobalLikeNotDefinedError(ThrowValue(s, Arg(args, 1)), NumToSmallInt(Arg(args, 2).value)).s, Undefined)
    [] m = "hostNamespace" -> GetModuleNamespace(s, NumToSmallInt(Arg(args, 1).value), FALSE)
    [] m = "processGet" ->
         IF Arg(args, 2) = SymToStringTag THEN Ok(s, Str(N("process")))
         ELSE IF Arg(args, 2) \\in {SV("getBuiltinModule"), SV("hrtime"), SV("exit")} \\/ (HostProcess("known") /\\ Arg(args, 2) \\in ProcessKeys)
         THEN Get(s, Arg(args, 1), Arg(args, 2))
         ELSE IF Arg(args, 2) \\in VaryingProcessKeys
         THEN Assert(FALSE, "tla-ts can't read process." \\o UnitsText(Arg(args, 2).value) \\o ", whose value differs from run to run")
         ELSE IF HostProcess("known") /\\ IsString(Arg(args, 2)) /\\ Arg(args, 2).value \\notin HostProcess("keys")
         THEN Get(s, Arg(args, 1), Arg(args, 2))
         ELSE HostStop(N("process"))
    [] m = "processExit" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all")
             code == Arg(Val(list), 1)
         IN IF IsAbrupt(list) THEN list
            ELSE IF code \\in {Undefined, Null} THEN Exited([list.s EXCEPT !.exitCode = 0])
            ELSE IF ~IsNumber(code) \\/ \\A i \\in 0..255 : code # IntV(i) THEN HostStop(N("process.exit"))
            ELSE Exited([list.s EXCEPT !.exitCode = CHOOSE i \\in 0..255 : code = IntV(i)])
    [] m = "getBuiltinModule" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all") IN
         IF IsAbrupt(list) THEN list
         ELSE IF Arg(Val(list), 1) \\in {SV("node:process"), SV("process")} THEN Ok(list.s, data)
         ELSE IF Arg(Val(list), 1) = SV("tla-ts:stop")
         THEN Assert(FALSE, "tla-ts can't run a function of Node's built-in module on an argument that Node rejects, as it formats the error with util.inspect")
         ELSE IF IsString(Arg(Val(list), 1)) /\\ Len(Arg(Val(list), 1).value) > 12 /\\ SubSeq(Arg(Val(list), 1).value, 1, 12) = N("tla-ts:host:")
         THEN Assert(FALSE, "tla-ts can't run Node's " \\o UnitsText(SubSeq(Arg(Val(list), 1).value, 13, Len(Arg(Val(list), 1).value))) \\o ", which reads or changes the host")
         ELSE IF IsString(Arg(Val(list), 1)) /\\ Len(Arg(Val(list), 1).value) > 17 /\\ SubSeq(Arg(Val(list), 1).value, 1, 17) = N("tla-ts:unmodeled:")
         THEN Assert(FALSE, "tla-ts can't run Node's " \\o UnitsText(SubSeq(Arg(Val(list), 1).value, 18, Len(Arg(Val(list), 1).value))) \\o ", which it doesn't model yet")
         ELSE IF Arg(Val(list), 1) = SV("tla-ts:listener")
         THEN Assert(FALSE, "tla-ts can't run an error that an EventTarget's listener throws or rejects with, which Node throws again in a later tick")
         ELSE IF Arg(Val(list), 1) = SV("tla-ts:leave")
         THEN Assert(FALSE, "tla-ts can't run this part of Node's built-in module, which reads Node's internals")
         ELSE IF Arg(Val(list), 1) \\in {SV("node:util"), SV("util")} THEN UtilModule(list.s)
         ELSE IF Arg(Val(list), 1) = SV("tla-ts:dom") THEN DomMissing(list.s, Arg(Val(list), 2))
         ELSE IF Arg(Val(list), 1) \\in {SV("node:async_hooks"), SV("async_hooks")} THEN AsyncHooksModule(list.s)
         ELSE IF ~IsString(Arg(Val(list), 1)) THEN HostStop(N("getBuiltinModule"))
         ELSE LET file == HostBuiltinModule(Arg(Val(list), 1).value) IN
           IF file = 0 THEN Ok(list.s, Undefined)
           ELSE IF file = -1 THEN Assert(FALSE, "tla-ts can't load the module " \\o UnitsText(Arg(Val(list), 1).value))
           ELSE IF file = -2 THEN Assert(FALSE, "tla-ts can't load a built-in module other than one that a string literal in a call of getBuiltinModule names")
           ELSE RequireFile(list.s, file, 0)
    [] m \\in {"envGet", "envHas"} ->
         IF ~IsString(Arg(args, 2)) THEN HostStop(N("process.env")) ELSE
         LET entry == EnvironmentEntry(Arg(args, 2)) IN
         IF entry.isSet THEN Ok(s, IF m = "envGet" THEN Str(entry.value) ELSE True) ELSE
         LET inherited == HasProperty(s, Intrinsic(s, "ObjectPrototype"), Arg(args, 2)) IN
         IF Val(inherited) = True THEN HostStop(N("process.env")) ELSE Ok(s, IF m = "envGet" THEN Undefined ELSE False)
    [] m = "streamGet" ->
         LET stream == CASE data = N("stdin") -> HostProcess("stdin") [] data = N("stdout") -> HostProcess("stdout") [] OTHER -> HostProcess("stderr") IN
         CASE Arg(args, 2) = SV("isTTY") -> Ok(s, IF stream.isTTY THEN True ELSE Undefined)
           [] Arg(args, 2) \\in {SV("columns"), SV("rows")} /\\ ~stream.isTTY -> Ok(s, Undefined)
           [] Arg(args, 2) = SV("columns") /\\ stream.columns >= 0 -> Ok(s, IntV(stream.columns))
           [] Arg(args, 2) = SV("rows") /\\ stream.rows >= 0 -> Ok(s, IntV(stream.rows))
           [] OTHER -> HostStop(N("process.") \\o data)
    [] m = "processCwd" -> Ok(s, Str(HostProcess("cwd")))
    [] m = "asyncHooksGet" ->
         IF Arg(args, 2) \\notin {SV("AsyncResource"), SV("AsyncLocalStorage")} THEN HostStop(N("async_hooks")) ELSE Get(s, Arg(args, 1), Arg(args, 2))
    [] m = "asyncLocalStorageConstruct" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 2), "all")
             options == Arg(Val(list), 1)
         IN IF IsAbrupt(list) THEN list
            ELSE IF ~IsObject(Arg(args, 3)) \\/ O(list.s, Arg(args, 3)).class # "proxy" \\/ O(list.s, Arg(args, 3)).slots.target # Arg(args, 1)
            THEN HostStop(N("AsyncLocalStorage"))
            ELSE IF options # Undefined /\\ (~IsObject(options) \\/ IsCallable(list.s, options) \\/ O(list.s, options).class \\in {"array", "proxy"})
            THEN Assert(FALSE, "tla-ts can't run Node's ERR_INVALID_ARG_TYPE, which it doesn't model yet") ELSE
            LET default == IF options = Undefined THEN Ok(list.s, Undefined) ELSE Get(list.s, options, SV("defaultValue")) IN
            IF IsAbrupt(default) THEN default ELSE
            LET name == IF options = Undefined THEN Ok(default.s, Undefined) ELSE Get(default.s, options, SV("name")) IN
            IF IsAbrupt(name) THEN name ELSE
            LET text == IF Val(name) = Undefined THEN Ok(name.s, EmptyStr) ELSE
                        LET again == Get(name.s, options, SV("name")) IN IF IsAbrupt(again) THEN again ELSE ToStr(again.s, Val(again))
            IN IF IsAbrupt(text) THEN text ELSE
            LET instance == Alloc(StorageMethods(text.s), MakeObject(Null, "ordinary", [hostName |-> N("AsyncLocalStorage")]))
                filled == HiddenFields(instance.s, instance.v, <<<<SV("defaultValue"), Val(default)>>, <<SV("name"), Val(text)>>>>)
            IN StoppingProxy(filled, instance.v, N("AsyncLocalStorage"), <<[trap |-> SV("get"), method |-> "asyncLocalStorageGet"]>>)
    [] m = "asyncLocalStorageClassGet" ->
         IF Arg(args, 2) \\notin {SV("bind"), SV("snapshot")} THEN HostStop(N("AsyncLocalStorage")) ELSE
         LET methods == StorageMethods(s) IN Ok(methods, StorageMethod(methods, Arg(args, 2)))
    [] m = "asyncLocalStorageGet" ->
         CASE ~IsHostView(s, Arg(args, 3), Arg(args, 1)) -> HostStop(N("AsyncLocalStorage"))
           [] Arg(args, 2) = SV("name") -> Ok(s, HiddenGet(s, Arg(args, 1), SV("name")))
           [] Arg(args, 2) \\in {SV("run"), SV("getStore"), SV("enterWith"), SV("exit"), SV("disable")} -> Ok(s, StorageMethod(s, Arg(args, 2)))
           [] OTHER -> HostStop(N("AsyncLocalStorage"))
    [] m \\in {"storageRun", "storageGetStore", "storageEnterWith", "storageExit", "storageDisable"} /\\ ~IsStorage(s, this) -> HostStop(N("AsyncLocalStorage"))
    [] m = "storageRun" -> StorageRun(s, this, Arg(args, 1), Arg(args, 2), Rest(args, 3))
    [] m = "storageExit" -> StorageRun(s, this, Undefined, Arg(args, 1), Rest(args, 2))
    [] m = "storageGetStore" -> Ok(s, StoreOf(s, this))
    [] m = "storageEnterWith" -> Ok(EnterWith(s, this, Arg(args, 1)), Undefined)
    [] m = "storageDisable" -> Ok(DisableStorage(s, this), Undefined)
    [] m = "storageSnapshot" -> StorageBound(s, Undefined, 1, N("AsyncLocalStorage.snapshot"))
    [] m = "storageBind" ->
         IF ~IsCallable(s, Arg(args, 1)) THEN Assert(FALSE, "tla-ts can't throw Node's error for an argument of AsyncLocalStorage.bind that isn't a function") ELSE
         LET name == Get(s, Arg(args, 1), SV("name")) IN
         IF IsAbrupt(name) THEN name
         ELSE IF ToBooleanValue(Val(name)) /\\ ~IsString(Val(name))
         THEN Assert(FALSE, "tla-ts can't throw Node's ERR_INVALID_ARG_TYPE for a function of AsyncLocalStorage.bind whose name isn't a string") ELSE
         LET length == Get(name.s, Arg(args, 1), SV("length")) IN
         IF IsAbrupt(length) THEN length
         ELSE IF ~IsNumber(Val(length)) \\/ IsClock(Val(length)) \\/ Val(length).value.k # "int" \\/ Val(length).value.i < 0
         THEN Assert(FALSE, "tla-ts can't give the function of AsyncLocalStorage.bind a length that isn't a whole number")
         ELSE StorageBound(length.s, Arg(args, 1), Val(length).value.i, N("AsyncLocalStorage.bind"))
    [] m = "storageBoundGet" ->
         IF Arg(args, 2) \\notin {SV("name"), SV("length"), SV("call"), SV("apply"), SV("bind")} THEN HostStop(data) ELSE Get(s, Arg(args, 1), Arg(args, 2))
    [] m = "storageBound" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all")
             fn == HiddenGet(s, Arg(args, 1), SV("fn"))
             frame == HiddenGet(s, Arg(args, 1), SV("contextFrame"))
         IN IF IsAbrupt(list) THEN list
            ELSE IF fn # Undefined THEN InContextFrame(list.s, frame, fn, Arg(args, 2), Val(list))
            ELSE IF ~IsCallable(list.s, Arg(Val(list), 1))
            THEN Assert(FALSE, "tla-ts can't throw V8's TypeError for a callback of AsyncLocalStorage.snapshot's function that isn't a function")
            ELSE InContextFrame(list.s, frame, Arg(Val(list), 1), Undefined, Rest(Val(list), 2))
    [] m = "utilGet" ->
         LET own == OrdinaryGetOwnProperty(O(s, Intrinsic(s, "GlobalObject")), SV("TextEncoder")) IN
         IF Arg(args, 2) # SV("TextEncoder") \\/ own = Absent \\/ ~IsDataDescriptor(own) \\/ ~IsHostConstructor(s, own.value, N("TextEncoder"))
         THEN HostStop(N("util")) ELSE Ok(s, own.value)
    [] m = "asyncResourceClassGet" ->
         IF Arg(args, 2) \\notin {SV("name"), SV("length")} THEN HostStop(N("AsyncResource")) ELSE Get(s, Arg(args, 1), Arg(args, 2))
    [] m = "asyncResourceConstruct" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 2), "all") IN
         IF IsAbrupt(list) THEN list
         ELSE IF ~IsObject(Arg(args, 3)) \\/ O(list.s, Arg(args, 3)).class # "proxy" \\/ O(list.s, Arg(args, 3)).slots.target # Arg(args, 1)
         THEN HostStop(N("AsyncResource"))
         ELSE Construct(list.s, Arg(args, 1), Val(list), Arg(args, 1))
    [] m = "asyncResource" ->
         IF nt # f \\/ ~IsString(Arg(args, 1)) \\/ (Arg(args, 2) # Undefined /\\ ~IsObject(Arg(args, 2))) THEN HostStop(N("AsyncResource")) ELSE
         LET trigger == IF Arg(args, 2) = Undefined THEN Ok(s, Undefined) ELSE Get(s, Arg(args, 2), SV("triggerAsyncId")) IN
         IF IsAbrupt(trigger) THEN trigger ELSE IF Val(trigger) # Undefined THEN HostStop(N("AsyncResource")) ELSE
         LET manual == IF Arg(args, 2) = Undefined THEN Ok(trigger.s, Undefined) ELSE Get(trigger.s, Arg(args, 2), SV("requireManualDestroy")) IN
         IF IsAbrupt(manual) THEN manual ELSE
         LET instance == Alloc(manual.s, MakeObject(Null, "ordinary", [asyncResource |-> TRUE])) IN
         StoppingProxy(HiddenSet(instance.s, instance.v, SV("contextFrame"), manual.s.contextFrame), instance.v, N("AsyncResource"),
                       <<[trap |-> SV("get"), method |-> "asyncResourceGet", data |-> data]>>)
    [] m = "asyncResourceGet" ->
         CASE Arg(args, 2) = SV("runInAsyncScope") -> Ok(s, data.run)
           [] Arg(args, 2) = SV("emitDestroy") -> Ok(s, data.destroy)
           [] OTHER -> HostStop(N("AsyncResource"))
    [] m \\in {"asyncRun", "asyncDestroy"} ->
         LET resource == Arg(args, 2)
             list == CreateListFromArrayLike(s, Arg(args, 3), "all")
         IN IF IsAbrupt(list) THEN list
            ELSE IF ~IsObject(resource) \\/ O(s, resource).class # "proxy" \\/ ~IsObject(O(s, resource).slots.target)
                    \\/ "asyncResource" \\notin DOMAIN O(s, O(s, resource).slots.target).slots
            THEN HostStop(N("AsyncResource"))
            ELSE IF m = "asyncDestroy" THEN Ok(list.s, resource)
            ELSE InContextFrame(list.s, HiddenGet(list.s, O(list.s, resource).slots.target, SV("contextFrame")),
                                Arg(Val(list), 1), Arg(Val(list), 2), Rest(Val(list), 3))
    [] m = "consoleWrite" ->
         IF \\E i \\in DOMAIN args : IsObject(args[i])
         THEN Assert(FALSE, "tla-ts can't write an object to the host's console, which formats it")
         ELSE Ok(s, Undefined)
    [] m = "createTask" ->
         IF ~IsString(Arg(args, 1)) \\/ Arg(args, 1).value = <<>> THEN Assert(FALSE, "tla-ts can't make a task of the host's console without a name")
         ELSE LET task == Alloc(s, MakeObject(Intrinsic(s, "ObjectPrototype"), "ordinary", [consoleTask |-> TRUE])) IN
              ResultThen(task.v, CreateDataProperty(task.s, task.v, SV("run"), data))
    [] m = "taskRun" ->
         LET list == CreateListFromArrayLike(s, Arg(args, 3), "all") IN
         IF IsAbrupt(list) THEN list
         ELSE IF ~IsObject(Arg(args, 2)) \\/ "consoleTask" \\notin DOMAIN O(list.s, Arg(args, 2)).slots \\/ ~IsCallable(list.s, Arg(Val(list), 1))
         THEN Assert(FALSE, "tla-ts can't run a task of the host's console other than a function")
         ELSE Call(list.s, Arg(Val(list), 1), Undefined, <<>>)
    [] m \\in {"hostStop", "hostQuietConstructor"} -> HostStop(data)
    [] m = "hostConstruct" ->
         LET target == Arg(args, 1)
             list == CreateListFromArrayLike(s, Arg(args, 2), "all")
         IN IF IsAbrupt(list) THEN list
            ELSE IF O(s, target).slots.id[2] # "hostQuietConstructor" \\/ O(s, Arg(args, 3)).class # "proxy" \\/
                    O(s, Arg(args, 3)).slots.target # target
            THEN HostStop(O(s, target).slots.data) ELSE
            LET quiet == QuietConstruct(list.s, O(s, target).slots.data, Val(list)) IN
            IF IsAbrupt(quiet) THEN quiet ELSE
            LET name == O(s, target).slots.data
                instance == Alloc(quiet.s, MakeObject(Null, "ordinary", [hostName |-> name]))
                encode == CreateBuiltinFunction(instance.s, <<"Module", "textEncode">>, 0, N("encode"), Empty)
            IN CASE name = N("TextEncoder") ->
                      StoppingProxy(encode.s, instance.v, name, <<[trap |-> SV("get"), method |-> "textEncoderGet", data |-> Val(encode)]>>)
                 [] name = N("AbortController") ->
                      LET prototype == O(s, OwnDataValue(O(s, target), SV("prototype"))).slots.target
                      IN AbortControllerObject(instance.s, instance.v, OwnDataValue(O(s, prototype), SV("abort")))
                 [] OTHER -> ProxyCreate(instance.s, instance.v, s.hostHandler)
    [] m = "hostTrap" -> HostTargetStop(s, Arg(args, 1))
    [] m = "hostGet" ->
         IF Arg(args, 2) = SymHasInstance /\\ IsCallable(s, Arg(args, 1)) THEN Get(s, Intrinsic(s, "FunctionPrototype"), SymHasInstance) ELSE
         LET own == IF Arg(args, 2) = SV("name") \\/ Arg(args, 2) = SV("length") THEN Absent ELSE OwnDataValue(O(s, Arg(args, 1)), Arg(args, 2))
         IN IF own = Absent THEN HostTargetStop(s, Arg(args, 1)) ELSE Ok(s, own)
    [] m = "hrtimeGet" -> IF Arg(args, 2) # SV("bigint") THEN HostStop(N("process.hrtime")) ELSE Ok(s, data)`,
  },
  {
    name: "FunctionBuiltin",
    from: "ELSE LET slots == O(s, this).slots IN",
    to: `ELSE IF IsHostCode(s, this) \\/ (O(s, this).class = "proxy" /\\ IsObject(O(s, this).slots.target) /\\ IsHostCode(s, O(s, this).slots.target))
              THEN Assert(FALSE, "tla-ts can't give the source text of the host's function, which Node gives as its code has it")
              ELSE LET slots == O(s, this).slots IN`,
  },
  {
    name: "FunctionBuiltin",
    from: "Ok(s, Str(slots.sourceText))",
    to: "Ok(s, Str(SourceUnits(slots.sourceText)))",
  },
];

export const getHostDefinitions = (library: Library): GeneratedDefinition[] =>
  [
    `HostValueIn(values) == \\E i \\in DOMAIN values : values[i] \\notin {None, Empty, Absent} /\\ "host" \\in DOMAIN values[i]`,
    `HostValueStop(values) == IF ClockIn(values) THEN ${CLOCK_STOP} ELSE RandomReadStop`,
    ...HOST_TIME_READERS.map((reader) => {
      const definition = library.definitions.get(reader[0]);
      if (definition === undefined || !definition.text.startsWith(`${reader[0]}(`)) {
        throw new TlaError(`JS.tla's ${reader[0]} no longer reads as the compiled spec patches it`);
      }
      return `${definition.text.replace(" ==", ` ==\n  IF HostValueIn(${reader[1]}) THEN HostValueStop(${reader[1]}) ELSE`)}`;
    }),
  ]
    .map(getGeneratedDefinition)
    .concat([
      ...[...Map.groupBy(HOST_PATCHES, (patch) => patch.name)].map((entry) => {
        const definition = library.definitions.get(entry[0]);
        const text = entry[1].reduce((current, patch) => {
          if (!current.includes(patch.from)) {
            throw new TlaError(
              `JS.tla's ${entry[0]} no longer reads as the compiled spec patches it`,
            );
          }
          return current.replace(patch.from, patch.to);
        }, definition?.text ?? "");
        return {
          name: entry[0] === "ParseDate" ? "ParseSpecDate" : entry[0],
          arity: definition?.arity ?? 0,
          text,
        };
      }),
      {
        name: "ParseDate",
        arity: 1,
        text: `ParseDate(u) ==
  LET t == ParseSpecDate(u) IN
  IF t # NaN THEN t ELSE
  LET h == HostParseDate(u) IN
  IF h.found THEN h.time ELSE Assert(FALSE, "tla-ts can't tell whether the host reads this date string")`,
      },
    ]);

const getReadError = (base: string, key: string, position: string) =>
  `ThrowMessageAt(s, "TypeError", N("Cannot read properties of ") \\o PrimitiveToUnits(${base}) \\o N(" (reading '") \\o MessageKey(s, ${key}) \\o N("')"), ${position})`;

const MESSAGE_PATCHES: DefinitionPatch[] = [
  {
    name: "JSONParse",
    from: `IF tree = None THEN ThrowError(str.s, "SyntaxError")`,
    to: `IF tree = None THEN ThrowJsonError(str.s, Val(str).value)`,
  },
  {
    name: "GetValue",
    from: `ELSE IF IsUnresolvableReference(v) THEN ThrowError(s, "ReferenceError")`,
    to: `ELSE IF IsUnresolvableReference(v) THEN NotDefined(s, v.name.value, <<>>)
  ELSE IF IsPropertyReference(v) /\\ IsNullish(v.base) /\\ MessageKey(s, v.name) # Empty
  THEN ${getReadError("v.base", "v.name", "<<>>")}`,
  },
  {
    name: "PropertyValue",
    from: `ELSE GetValueProperty(s, v, k)`,
    to: `ELSE IF IsNullish(v) /\\ MessageKey(s, k) # Empty THEN ${getReadError("v", "k", "pos")}
  ELSE GetValueProperty(s, v, k)`,
  },
  {
    name: "GetValue",
    from: `ELSE IF v.base.type = "local" THEN LocalValue(s, v.base.slot)`,
    to: `ELSE IF v.base.type = "local" THEN LocalValue(s, v.base.slot, v.name.value)`,
  },
  {
    name: "PutValue",
    from: `IF s.frame[v.base.slot] = Empty THEN ThrowError(s, "ReferenceError")
    ELSE IF v.base.constant THEN ThrowTypeError(s)`,
    to: `IF s.frame[v.base.slot] = Empty THEN ThrowMessage(s, "ReferenceError", BeforeInitialization(v.name.value))
    ELSE IF v.base.constant THEN ThrowMessage(s, "TypeError", N("Assignment to constant variable."))`,
  },
  {
    name: "PutValue",
    from: `IF v.strict THEN ThrowError(s, "ReferenceError")`,
    to: `IF v.strict THEN NotDefined(s, v.name.value, <<>>)`,
  },
  {
    name: "PutValue",
    from: `  ELSE IF IsPropertyReference(v) THEN
    LET base == ToObject(s, v.base) IN`,
    to: `  ELSE IF IsPropertyReference(v) /\\ IsNullish(v.base) /\\ MessageKey(s, v.name) # Empty
  THEN ThrowMessage(s, "TypeError", N("Cannot set properties of ") \\o PrimitiveToUnits(v.base) \\o N(" (setting '") \\o MessageKey(s, v.name) \\o N("')"))
  ELSE IF IsPropertyReference(v) THEN
    LET base == ToObject(s, v.base) IN`,
  },
  {
    name: "GetBindingValue",
    from: `IF ~env.b[name].init THEN ThrowError(s, "ReferenceError")`,
    to: `IF ~env.b[name].init THEN ThrowMessage(s, "ReferenceError", BeforeInitialization(name))`,
  },
  {
    name: "SetMutableBinding",
    from: `IF ~bind.init THEN ThrowError(s, "ReferenceError")`,
    to: `IF ~bind.init THEN ThrowMessage(s, "ReferenceError", BeforeInitialization(name))`,
  },
  {
    name: "SetMutableBinding",
    from: `ELSE IF strict \\/ bind.strict THEN ThrowTypeError(s)`,
    to: `ELSE IF strict \\/ bind.strict THEN ThrowMessage(s, "TypeError", N("Assignment to constant variable."))`,
  },
  {
    name: "ToNumber",
    from: `[] v.type \\in {"symbol", "bigint"} -> ThrowTypeError(s)`,
    to: `[] v.type \\in {"symbol", "bigint"} -> ThrowMessage(s, "TypeError", IF v.type = "symbol" THEN N("Cannot convert a Symbol value to a number") ELSE N("Cannot convert a BigInt value to a number"))`,
  },
  {
    name: "ToStr",
    from: `[] v.type = "symbol" -> ThrowTypeError(s)`,
    to: `[] v.type = "symbol" -> ThrowMessage(s, "TypeError", N("Cannot convert a Symbol value to a string"))`,
  },
  {
    name: "NumericBinary",
    from: `IN IF a.type # b.type THEN ThrowTypeError(rn.s)`,
    to: `IN IF a.type # b.type THEN ThrowMessage(rn.s, "TypeError", N("Cannot mix BigInt and other types, use explicit conversions"))`,
  },
  {
    name: "BigIntOperationResult",
    from: `CASE op \\in {"/", "%"} /\\ BigIntIsZero(b) -> ThrowError(s, "RangeError")
    [] op = "**" /\\ b.neg -> ThrowError(s, "RangeError")`,
    to: `CASE op \\in {"/", "%"} /\\ BigIntIsZero(b) -> ThrowMessage(s, "RangeError", N("Division by zero"))
    [] op = "**" /\\ b.neg -> ThrowMessage(s, "RangeError", N("Exponent must be positive"))`,
  },
  {
    name: "StringBuiltin",
    from: `    [] OTHER ->
         LET o == RequireObjectCoercible(s, this) IN`,
    to: `    [] OTHER ->
         IF IsNullish(this) THEN ThrowMessage(s, "TypeError", N("String.prototype") \\o (IF m = "iterator" THEN N("[Symbol.iterator]") ELSE N(".") \\o StringUnits(m)) \\o N(" called on null or undefined")) ELSE
         LET o == RequireObjectCoercible(s, this) IN`,
  },
  {
    name: "StringBuiltin",
    from: `         LET o == RequireObjectCoercible(s, this) IN IF IsAbrupt(o) THEN o ELSE StringRegExpMethod(o.s, this, m, args)`,
    to: `         IF IsNullish(this) THEN ThrowMessage(s, "TypeError", N("String.prototype.") \\o StringUnits(m) \\o N(" called on null or undefined"))
         ELSE LET o == RequireObjectCoercible(s, this) IN IF IsAbrupt(o) THEN o ELSE StringRegExpMethod(o.s, this, m, args)`,
  },
  {
    name: "StringMethod",
    from: `ELSE IF NumLess(Val(n).value, PosZero) \\/ Val(n).value = PosInf THEN ThrowError(n.s, "RangeError")`,
    to: `ELSE IF (NumLess(Val(n).value, PosZero) \\/ Val(n).value = PosInf) /\\ a1.type \\in {"number", "string", "boolean", "undefined", "null"} /\\ ~IsClock(a1)
         THEN ThrowMessage(n.s, "RangeError", N("Invalid count value: ") \\o NumToString(PrimitiveToNumber(a1).value))
         ELSE IF NumLess(Val(n).value, PosZero) \\/ Val(n).value = PosInf THEN ThrowError(n.s, "RangeError")`,
  },
  {
    name: "StringFromCodePoint",
    from: `IF ~NumIsFinite(x) \\/ ~NumIsIntegral(x) THEN ThrowError(n.s, "RangeError")
       ELSE IF NumLess(x, PosZero) \\/ NumLess(NumFromInt(1114111), x) THEN ThrowError(n.s, "RangeError")`,
    to: `IF ~NumIsFinite(x) \\/ ~NumIsIntegral(x) \\/ NumLess(x, PosZero) \\/ NumLess(NumFromInt(1114111), x)
       THEN ThrowMessage(n.s, "RangeError", N("Invalid code point ") \\o NumToString(x))`,
  },
  {
    name: "ArrayMethod",
    from: `ELSE IF NumIsZero(len) /\\ Len(args) < 2 THEN ThrowTypeError(s)`,
    to: `ELSE IF NumIsZero(len) /\\ Len(args) < 2 THEN ThrowMessage(s, "TypeError", N("Reduce of empty array with no initial value"))`,
  },
  {
    name: "ArrayMethod",
    from: `ELSE IF ~Val(init).stop THEN ThrowTypeError(init.s)`,
    to: `ELSE IF ~Val(init).stop THEN ThrowMessage(init.s, "TypeError", N("Reduce of empty array with no initial value"))`,
  },
  {
    name: "ObjectBuiltin",
    from: `LET o == ToObject(s, a1) IN IF IsAbrupt(o) THEN o ELSE`,
    to: `IF IsNullish(a1) THEN ThrowMessage(s, "TypeError", N("Cannot convert undefined or null to object")) ELSE
         LET o == ToObject(s, a1) IN IF IsAbrupt(o) THEN o ELSE`,
    isEvery: true,
  },
  {
    name: "GetThisBinding",
    from: `IF env.thisStatus = "uninitialized" THEN ThrowError(s, "ReferenceError")`,
    to: `IF env.thisStatus = "uninitialized" THEN ThrowMessage(s, "ReferenceError", N("Must call super constructor in derived class before accessing 'this' or returning from derived constructor"))`,
  },
  {
    name: "BindThisValue",
    from: `IF env.thisStatus = "initialized" THEN ThrowError(s, "ReferenceError")`,
    to: `IF env.thisStatus = "initialized" THEN ThrowMessage(s, "ReferenceError", N("Super constructor may only be called once"))`,
  },
  {
    name: "OrdinaryConstruct",
    from: `ELSE IF r.c.value # Undefined THEN ThrowTypeError(r.s)`,
    to: `ELSE IF r.c.value # Undefined THEN DerivedReturnError(r.s)`,
  },
  {
    name: "InstanceofOperator",
    from: `IF ~IsObject(target) THEN ThrowTypeError(s)`,
    to: `IF ~IsObject(target) THEN ThrowMessage(s, "TypeError", N("Right-hand side of 'instanceof' is not an object"))`,
  },
  {
    name: "InstanceofOperator",
    from: `ELSE IF ~IsCallable(h.s, target) THEN ThrowTypeError(h.s)`,
    to: `ELSE IF ~IsCallable(h.s, target) THEN ThrowMessage(h.s, "TypeError", N("Right-hand side of 'instanceof' is not callable"))`,
  },
  {
    name: "OrdinaryHasInstance",
    from: `ELSE IF ~IsObject(Val(p)) THEN ThrowTypeError(p.s)`,
    to: `ELSE IF ~IsObject(Val(p)) /\\ (Val(p).type = "bigint" \\/ MessageKey(p.s, Val(p)) # Empty)
  THEN ThrowMessage(p.s, "TypeError", N("Function has non-object prototype '") \\o (IF Val(p).type = "bigint" THEN PrimitiveToUnits(Val(p)) ELSE MessageKey(p.s, Val(p))) \\o N("' in instanceof check"))
  ELSE IF ~IsObject(Val(p)) THEN ThrowTypeError(p.s)`,
  },
  {
    name: "ToPrimitive",
    from: `ELSE IF IsObject(Val(r)) THEN ThrowTypeError(r.s)`,
    to: `ELSE IF IsObject(Val(r)) THEN ThrowMessage(r.s, "TypeError", N("Cannot convert object to primitive value"))`,
  },
  {
    name: "TryPrimitiveMethods",
    from: `IF names = <<>> THEN ThrowTypeError(s)`,
    to: `IF names = <<>> THEN ThrowMessage(s, "TypeError", N("Cannot convert object to primitive value"))`,
  },
  {
    name: "OrdinaryCallRun",
    from: `LET fo == O(s, f) IN IF fo.slots.classCtor THEN ThrowTypeError(s)`,
    to: `LET fo == O(s, f) IN IF fo.slots.classCtor THEN ClassCallError(s, f)`,
  },
  {
    name: "DefaultConstructorCall",
    from: `IF newTarget = Undefined THEN ThrowTypeError(s)`,
    to: `IF newTarget = Undefined THEN ClassCallError(s, f)`,
  },
  {
    name: "DefaultConstructorCall",
    from: `IF ~IsConstructor(s, func) THEN ThrowTypeError(s)`,
    to: `IF ~IsConstructor(s, func) THEN NotSuperConstructorError(s, func, f)`,
  },
  {
    name: "SuperCallThen",
    from: `ELSE IF ~IsConstructor(args.s, func) THEN ThrowTypeError(args.s)`,
    to: `ELSE IF ~IsConstructor(args.s, func) THEN NotSuperConstructorError(args.s, func, E(args.s, thisEnv).fn)`,
  },
  {
    name: "ClassHeritageThen",
    from: `ELSE IF ~IsConstructor(r.s, Val(r)) THEN ThrowTypeError(r.s)`,
    to: `ELSE IF ~IsConstructor(r.s, Val(r)) THEN ExtendsValueError(r.s, Val(r))`,
  },
  {
    name: "ClassHeritageThen",
    from: `ELSE IF ~IsObject(Val(p)) /\\ Val(p) # Null THEN ThrowTypeError(p.s)`,
    to: `ELSE IF ~IsObject(Val(p)) /\\ Val(p) # Null THEN ExtendsPrototypeError(p.s, Val(p))`,
  },
  {
    name: "RelationalRightThen",
    from: `IF ~IsObject(rv) THEN ThrowTypeError(s1)`,
    to: `IF ~IsObject(rv) THEN InOperatorError(s1, MessageValue(s1, lv), rv)`,
  },
  {
    name: "PrivateInThen",
    from: `ELSE IF ~IsObject(Val(r)) THEN ThrowTypeError(r.s)`,
    to: `ELSE IF ~IsObject(Val(r)) THEN InOperatorError(r.s, <<35>> \\o n.PrivateIdentifier.name, Val(r))`,
  },
  {
    name: "IteratorNext",
    from: `ELSE IF ~IsObject(Val(r)) THEN ThrowTypeError(r.s)`,
    to: `ELSE IF ~IsObject(Val(r)) THEN IteratorResultError(r.s, Val(r))`,
  },
  {
    name: "ForInOfNextThen",
    from: `ELSE IF ~IsObject(Val(r)) THEN ThrowTypeError(r.s)`,
    to: `ELSE IF ~IsObject(Val(r)) THEN IteratorResultError(r.s, Val(r))`,
  },
  {
    name: "IteratorClose",
    from: `ELSE IF ~IsObject(Val(inner)) THEN ThrowTypeError(inner.s)`,
    to: `ELSE IF ~IsObject(Val(inner)) THEN IteratorResultError(inner.s, Val(inner))`,
  },
  {
    name: "PrivateElementAdd",
    from: `IF PrivateElementFind(s, o, element.key) # Empty THEN ThrowTypeError(s)`,
    to: `IF PrivateElementFind(s, o, element.key) # Empty /\\ element.kind = "field"
  THEN ThrowMessage(s, "TypeError", N("Cannot initialize ") \\o element.key.description \\o N(" twice on the same object"))
  ELSE IF PrivateElementFind(s, o, element.key) # Empty THEN ThrowTypeError(s)`,
  },
  {
    name: "PrivateGet",
    from: `CASE entry = Empty -> ThrowTypeError(s)`,
    to: `CASE entry = Empty /\\ IsPrivateField(s, p) ->
         ThrowMessage(s, "TypeError", N("Cannot read private member ") \\o p.description \\o N(" from an object whose class did not declare it"))
    [] entry = Empty -> ThrowTypeError(s)`,
  },
  {
    name: "PrivateGet",
    from: `[] entry.get = Undefined -> ThrowTypeError(s)`,
    to: `[] entry.get = Undefined -> ThrowMessage(s, "TypeError", <<39>> \\o p.description \\o N("' was defined without a getter"))`,
  },
  {
    name: "PrivateSet",
    from: `IN CASE entry = Empty -> ThrowTypeError(s)`,
    to: `IN CASE entry = Empty /\\ IsPrivateField(s, p) ->
            ThrowMessage(s, "TypeError", N("Cannot write private member ") \\o p.description \\o N(" to an object whose class did not declare it"))
       [] entry = Empty -> ThrowTypeError(s)`,
  },
  {
    name: "PrivateSet",
    from: `[] entry.kind = "method" -> ThrowTypeError(s)
       [] entry.set = Undefined -> ThrowTypeError(s)`,
    to: `[] entry.kind = "method" -> ThrowMessage(s, "TypeError", N("Private method '") \\o p.description \\o N("' is not writable"))
       [] entry.set = Undefined -> ThrowMessage(s, "TypeError", <<39>> \\o p.description \\o N("' was defined without a setter"))`,
  },
  {
    name: "ObjectBuiltin",
    from: `[] m = "setPrototypeOf" ->
         IF IsNullish(a1) THEN ThrowTypeError(s)`,
    to: `[] m = "setPrototypeOf" ->
         IF IsNullish(a1) THEN ThrowMessage(s, "TypeError", N("Object.setPrototypeOf called on null or undefined"))`,
  },
  {
    name: "PutValue",
    from: `ELSE IF Val(r) = False /\\ v.strict THEN ThrowTypeError(r.s)`,
    to: `ELSE IF Val(r) = False /\\ v.strict THEN SetFailure(r.s, Val(base), Val(k))`,
  },
  {
    name: "Set",
    from: `ELSE IF Val(r) = False /\\ throw THEN ThrowTypeError(r.s)`,
    to: `ELSE IF Val(r) = False /\\ throw THEN SetFailure(r.s, v, k)`,
  },
  {
    name: "ObjectBuiltin",
    from: `LET r == DefinePropertyOrThrow(d.s, a1, Val(k), Val(d)) IN`,
    to: `LET r == LET defined == DefineOwnProperty(d.s, a1, Val(k), Val(d)) IN
                   IF IsAbrupt(defined) \\/ Val(defined) = True THEN defined ELSE DefineFailure(defined.s, a1, Val(k)) IN`,
  },
  {
    name: "ForInOfHeadThen",
    from: `  ELSE LET it == GetIterator(r.s, Val(r), IF loop.iterationKind = "async-iterate" THEN "async" ELSE "sync") IN`,
    to: `  ELSE LET it == IF loop.iterationKind = "iterate" /\\ "text" \\in DOMAIN loop /\\ loop.text # Empty
                 THEN GetIteratorNamed(r.s, Val(r), loop.text)
                 ELSE GetIterator(r.s, Val(r), IF loop.iterationKind = "async-iterate" THEN "async" ELSE "sync") IN`,
  },
  {
    name: "InitializeTypedArrayFromArrayBuffer",
    from: `  IN IF IsAbrupt(off) THEN off
     ELSE IF ~NumIsZero(NumRemainder(Val(off).value, NumFromInt(size))) THEN ThrowError(off.s, "RangeError")`,
    to: `  IN IF IsAbrupt(off) /\\ IsIntegralNumber(byteOffset) THEN ThrowMessage(s, "RangeError", N("Start offset ") \\o NumToString(byteOffset.value) \\o N(" is outside the bounds of the buffer"))
     ELSE IF IsAbrupt(off) THEN off
     ELSE IF ~NumIsZero(NumRemainder(Val(off).value, NumFromInt(size))) THEN ThrowMessage(off.s, "RangeError", N("start offset of ") \\o TypedArrayNameUnits(O(s, ta).slots.name) \\o N(" should be a multiple of ") \\o IntUnits(size))`,
  },
  {
    name: "InitializeTypedArrayFromArrayBuffer",
    from: `     IF IsAbrupt(newLength) THEN newLength`,
    to: `     IF IsAbrupt(newLength) /\\ IsIntegralNumber(length) THEN ThrowMessage(off.s, "RangeError", N("Invalid typed array length: ") \\o NumToString(length.value))
     ELSE IF IsAbrupt(newLength) THEN newLength`,
  },
  {
    name: "InitializeTypedArrayFromArrayBuffer",
    from: `          IN IF NumLess(NumFromInt(bufferByteLength), offset) THEN ThrowError(t, "RangeError")`,
    to: `          IN IF NumLess(NumFromInt(bufferByteLength), offset) THEN ThrowMessage(t, "RangeError", N("Start offset ") \\o NumToString(offset) \\o N(" is outside the bounds of the buffer"))`,
  },
  {
    name: "InitializeTypedArrayFromArrayBuffer",
    from: `               IF bufferByteLength % size # 0 THEN ThrowError(t, "RangeError")`,
    to: `               IF bufferByteLength % size # 0 THEN ThrowMessage(t, "RangeError", N("byte length of ") \\o TypedArrayNameUnits(O(s, ta).slots.name) \\o N(" should be a multiple of ") \\o IntUnits(size))`,
  },
  {
    name: "InitializeTypedArrayFromArrayBuffer",
    from: `                     NumToSmallInt(offset) + NumToSmallInt(Val(newLength).value) * size > bufferByteLength
             THEN ThrowError(t, "RangeError")`,
    to: `                     NumToSmallInt(offset) + NumToSmallInt(Val(newLength).value) * size > bufferByteLength
             THEN ThrowMessage(t, "RangeError", N("Invalid typed array length: ") \\o NumToString(Val(newLength).value))`,
  },
  {
    name: "TypedArrayConstruct",
    from: `  ELSE LET n == ToIndex(s, args[1]) IN IF IsAbrupt(n) THEN n ELSE`,
    to: `  ELSE LET n == ToIndex(s, args[1]) IN
       IF IsAbrupt(n) /\\ IsIntegralNumber(args[1]) THEN ThrowMessage(s, "RangeError", N("Invalid typed array length: ") \\o NumToString(args[1].value))
       ELSE IF IsAbrupt(n) THEN n ELSE`,
  },
  {
    name: "TypedArrayBuiltin",
    from: `         ELSE IF NumLess(Val(offset).value, PosZero) THEN ThrowError(offset.s, "RangeError")`,
    to: `         ELSE IF NumLess(Val(offset).value, PosZero) THEN ThrowMessage(offset.s, "RangeError", N("offset is out of bounds"))`,
  },
  {
    name: "SetTypedArrayFromTypedArray",
    from: `  THEN ThrowError(sourceLength.s, "RangeError")`,
    to: `  THEN ThrowMessage(sourceLength.s, "RangeError", N("offset is out of bounds"))`,
  },
  {
    name: "SetTypedArrayFromArrayLike",
    from: `  THEN ThrowError(sourceLength.s, "RangeError")`,
    to: `  THEN ThrowMessage(sourceLength.s, "RangeError", N("offset is out of bounds"))`,
  },
];

export const getMessageDefinitions = (
  library: Library,
  overrides: readonly GeneratedDefinition[],
  realm: RuntimeRealm,
): GeneratedDefinition[] => {
  const changed = getPatchedDefinitions(library, overrides, MESSAGE_PATCHES);
  return [
    ...changed,
    {
      name: "NotDefined",
      arity: 3,
      text: `NotDefined(s, name, pos) ==
  IF name \\in {${realm.moduleGlobals.map((global) => getUnitsOf(global.name)).join(", ")}} THEN ThrowError(s, "ReferenceError")
  ELSE ThrowMessageAt(s, "ReferenceError", name \\o N(" is not defined"), pos)`,
    },
  ];
};

const LOCAL_PATCHES = [
  {
    name: "GetValue",
    from: `IF v.type # "reference" THEN Ok(s, v)`,
    to: `IF v.type # "reference" THEN Ok(s, v)
  ELSE IF v.base.type = "local" THEN LocalValue(s, v.base.slot)
  ELSE LET o == O(s, v.base) IN IF v.base.type = "object" /\\ OwnNamedData(o, v.name, GetClasses) THEN Ok(s, o.props[NamedBucket][v.name].value)`,
  },
  {
    name: "PutValue",
    from: `IF v.type # "reference" THEN ThrowError(s, "ReferenceError")`,
    to: `IF v.type # "reference" THEN ThrowError(s, "ReferenceError")
  ELSE IF v.base.type = "local" THEN
    IF s.frame[v.base.slot] = Empty THEN ThrowError(s, "ReferenceError")
    ELSE IF v.base.constant THEN ThrowTypeError(s)
    ELSE LocalInitialize(s, v.base.slot, w)
  ELSE LET o == O(s, v.base) IN IF v.base.type = "object" /\\ v.this = Empty /\\ OwnNamedData(o, v.name, SetClasses) /\\ o.props[NamedBucket][v.name].writable = True
     /\\ ~(o.class = "function" /\\ v.name = SV("prototype"))
  THEN Ok(SetO(s, v.base, [o EXCEPT !.props[NamedBucket][v.name].value = w]), Empty)`,
  },
  {
    name: "InitializeReferencedBinding",
    from: "== InitializeBinding(",
    to: `== IF v.base.type = "local" THEN LocalInitialize(s, v.base.slot, w) ELSE InitializeBinding(`,
  },
  {
    name: "CallThisValue",
    from: `IF ref.type # "reference" THEN Undefined`,
    to: `IF ref.type # "reference" \\/ ref.base.type = "local" THEN Undefined`,
  },
  {
    name: "OrdinaryCallRun",
    from: `IF O(s, f).slots.classCtor THEN ThrowTypeError(s)
  ELSE
    LET p == PrepareForOrdinaryCall(s, f, Undefined)
        b == OrdinaryCallBindThis(p.s, f, p.ctx, this)`,
    to: `LET fo == O(s, f) IN IF fo.slots.classCtor THEN ThrowTypeError(s)
  ELSE
    LET p == IF fo.slots.body.bare THEN [s |-> s, ctx |-> Context(fo.slots.env, fo.slots.env, fo.slots.priv, f)]
             ELSE PrepareForOrdinaryCall(s, f, Undefined)
        b == IF fo.slots.body.bare THEN Ok(p.s, Undefined) ELSE OrdinaryCallBindThis(p.s, f, p.ctx, this)`,
  },
  {
    name: "IsPropertyReference",
    from: `{"env", "unresolvable"}`,
    to: `{"env", "unresolvable", "local"}`,
  },
];

export const getLocalDefinitions = (library: Library): GeneratedDefinition[] => [
  ...LOCAL_PATCHES.map((patch) => {
    const definition = library.definitions.get(patch.name);
    if (definition === undefined || !definition.text.includes(patch.from)) {
      throw new TlaError(`JS.tla's ${patch.name} no longer reads as the compiled spec patches it`);
    }
    return {
      name: patch.name,
      arity: definition.arity,
      text: definition.text.replace(patch.from, patch.to),
    };
  }),
  {
    name: "GetClasses",
    arity: 0,
    text: `GetClasses == {"proxy", "arguments", "typedArray", "namespace", "string"}`,
  },
  {
    name: "SetClasses",
    arity: 0,
    text: `SetClasses == GetClasses \\cup {"array"}`,
  },
  {
    name: "OwnNamedData",
    arity: 3,
    text: `OwnNamedData(o, k, exotic) ==
  /\\ o.class \\notin exotic
  /\\ k.type = "string"
  /\\ NamedBucket \\in DOMAIN o.props
  /\\ k \\in DOMAIN o.props[NamedBucket]
  /\\ IsDataDescriptor(o.props[NamedBucket][k])`,
  },
  {
    name: "PropertyValue",
    arity: 4,
    text: `PropertyValue(s, v, k, pos) ==
  LET o == O(s, v) IN IF v.type = "object" /\\ OwnNamedData(o, k, GetClasses) THEN Ok(s, o.props[NamedBucket][k].value)
  ELSE GetValueProperty(s, v, k)`,
  },
  {
    name: "LocalReference",
    arity: 4,
    text: `LocalReference(slot, constant, name, strict) ==
  Reference([type |-> "local", slot |-> slot, constant |-> constant], Str(name), strict, Empty)`,
  },
  {
    name: "LocalValue",
    arity: 3,
    text: `LocalValue(s, slot, name) == LET value == s.frame[slot] IN IF value = Empty THEN ThrowMessage(s, "ReferenceError", BeforeInitialization(name)) ELSE Ok(s, value)`,
  },
  {
    name: "LocalInitialize",
    arity: 3,
    text: `LocalInitialize(s, slot, v) == Ok([s EXCEPT !.frame[slot] = v], Empty)`,
  },
  {
    name: "CreateLexicalDeclarations",
    arity: 4,
    text: `CreateLexicalDeclarations(s, env, entries, i) ==
  IF i > Len(entries) THEN s
  ELSE CreateLexicalDeclarations(CreateLexicalNames(s, env, entries[i].names, entries[i].isConst), env, entries, i + 1)`,
  },
  {
    name: "InstantiateDeclarations",
    arity: 5,
    text: `InstantiateDeclarations(s, ctx, env, entries, i) ==
  IF i > Len(entries) THEN s ELSE
  LET entry == entries[i]
      fo == InstantiateCode(s, ctx, entry.code)
  IN InstantiateDeclarations(
       CASE entry.mode = "local" -> LocalInitialize(fo.s, entry.slot, Val(fo)).s
         [] entry.mode = "mutable" -> SetMutableBinding(fo.s, env, entry.name, Val(fo), FALSE).s
         [] OTHER -> InitializeBinding(fo.s, env, entry.name, Val(fo)).s,
       ctx, env, entries, i + 1)`,
  },
];

export const getRealmDefinitions = (
  library: Library,
  realm: RuntimeRealm,
): GeneratedDefinition[] => {
  const all = library.definitions.get("RealmProperties")?.text ?? "";
  const missing = realm.missingProperties
    .filter((property) => property.owner !== "ErrorPrototype" || property.key !== "stack")
    .map((property) => `<<"${property.owner}", Str(${getUnitsOf(property.key)})>>`);
  return [
    {
      name: "HostKeyOrders",
      arity: 0,
      text: `HostKeyOrders == <<${realm.keyOrders
        .map(
          (order) =>
            `[name |-> "${order.owner}", keys |-> <<${order.keys.map((key) => (typeof key === "string" ? `Str(${getUnitsOf(key)})` : `Sym(${key})`)).join(", ")}>>]`,
        )
        .join(",\n  ")}>>`,
    },
    {
      name: "HostRealmProperties",
      arity: 0,
      text: all.replace("RealmProperties ==", "HostRealmProperties =="),
    },
    {
      name: "ContextPropertyList",
      arity: 0,
      text: `ContextPropertyList == SelectSeq(HostRealmProperties, LAMBDA p : <<p.o, p.k>> \\notin {${missing.join(", ")}})`,
    },
    {
      name: "RealmProperties",
      arity: 0,
      text: `RealmProperties == ContextPropertyList \\o <<M("GlobalObject", Str(${getUnitsOf("setTimeout")}), "Global", "setTimeout", 2)>>`,
    },
  ];
};
