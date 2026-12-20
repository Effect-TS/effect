import { FRAME_ARG_KINDS, FRAME_ARGS, type FrameArg } from "../../js-tla-frames";
import { CLOCK_CANONICAL } from "./clock";

const kind = (name: FrameArg) => FRAME_ARG_KINDS.indexOf(name);

export const CANONICAL_MODULE = String.raw`---- MODULE ESCanonical ----
EXTENDS ESRuntime
CodeArgs == <<>>
\* The objects that a value refers to beyond the r.objects of the realm, and the environments
\* beyond its r.environments, as negative numbers, or where r.clocks the reads of the host's clock
\* that a time refers to.
ObjectRef(v, r) ==
  IF v.type = "object" /\ v.id > r.objects THEN <<v.id>>
  ELSE IF r.clocks /\ IsClock(v) THEN SelectSeq(<<v.p, v.n>>, LAMBDA x : x # 0)
  ELSE <<>>
MaybeRef(v, r) == IF v = Absent \/ v = Empty THEN <<>> ELSE ObjectRef(v, r)
EnvironmentRef(e, r) == IF e > r.environments THEN <<-e>> ELSE <<>>
ModelStop(what) == Assert(FALSE, "tla-ts can't keep " \o what \o " in a model's state yet")
DescriptorRefs(d, r) == MaybeRef(d.value, r) \o MaybeRef(d.get, r) \o MaybeRef(d.set, r)
\* A private element, or a class element record, whose decorators a model's state never holds.
ElementRefs(e, r) ==
  MaybeRef(e.value, r) \o MaybeRef(e.get, r) \o MaybeRef(e.set, r)
  \o (IF "init" \notin DOMAIN e THEN <<>>
      ELSE IF e.decorators # <<>> \/ e.extra # Empty THEN ModelStop("a decorated class element")
      ELSE MaybeRef(e.init, r) \o ConcatMap(e.initializers, LAMBDA x : MaybeRef(x, r)))
ValueRefs(seq, r) == ConcatMap(seq, LAMBDA x : MaybeRef(x, r))
CapabilityRefs(cap, r) ==
  IF cap = Empty THEN <<>> ELSE ObjectRef(cap.promise, r) \o MaybeRef(cap.resolve, r) \o MaybeRef(cap.reject, r)
ContextRefs(ctx, r) ==
  EnvironmentRef(ctx.lex, r) \o EnvironmentRef(ctx.var, r) \o MaybeRef(ctx.fn, r) \o MaybeRef(ctx.gen, r)
IteratorRefs(it, r) ==
  CASE it = Empty -> <<>>
    [] it.kind = "js" -> MaybeRef(it.iterator, r) \o MaybeRef(it.next, r)
    [] OTHER -> ValueRefs(it.list, r)
ReferenceRefs(ref, r) ==
  IF ref = Empty \/ ref.type # "reference" THEN MaybeRef(ref, r)
  ELSE (IF ref.base.type = "env" THEN EnvironmentRef(ref.base.env, r) ELSE MaybeRef(ref.base, r)) \o MaybeRef(ref.this, r)
ArgRefs(kind, a, r) ==
  CASE kind = ${kind("state")} -> ModelStop("a suspended call that holds a state")
    [] kind = ${kind("value")} -> MaybeRef(a, r)
    [] kind = ${kind("values")} -> ValueRefs(a, r)
    [] kind = ${kind("environment")} -> EnvironmentRef(a, r)
    [] kind = ${kind("context")} -> ContextRefs(a, r)
    [] kind = ${kind("reference")} -> ReferenceRefs(a, r)
    [] kind = ${kind("completion")} -> MaybeRef(a.value, r)
    [] kind = ${kind("iterator")} -> IteratorRefs(a, r)
    [] kind = ${kind("loop")} -> IF "it" \in DOMAIN a THEN IteratorRefs(a.it, r) ELSE <<>>
    [] kind = ${kind("switch")} -> MaybeRef(a.input, r)
    [] kind = ${kind("resources")} -> ConcatMap(a, LAMBDA x : MaybeRef(x.value, r) \o MaybeRef(x.method, r))
    [] kind = ${kind("class")} -> ModelStop("a suspended class definition")
    [] kind = ${kind("result")} -> MaybeRef(a.c.value, r)
    [] kind = ${kind("binding")} -> ReferenceRefs(a.c.value, r)
    [] kind = ${kind("index")} -> <<>>
    [] kind = ${kind("list")} -> ValueRefs(a.c.value, r)
    [] kind = ${kind("callee")} -> MaybeRef(a.c.value.f, r) \o MaybeRef(a.c.value.this, r)
    [] OTHER -> <<>>
FrameArgKinds ==
  [${[...FRAME_ARGS].map((entry) => `${entry[0]} |-> <<${entry[1].map(kind).join(", ")}>>`).join(", ")}]
FrameKinds(f) ==
  CASE f.step = "Code" -> <<${kind("plain")}>> \o CodeArgs[f.args[1]]
    [] f.step \in DOMAIN FrameArgKinds -> FrameArgKinds[f.step]
    [] OTHER -> ModelStop("a call that test262's agent suspended")
FrameRefs(f, r) ==
  LET kinds == FrameKinds(f) IN ConcatMap([i \in DOMAIN f.args |-> i], LAMBDA i : ArgRefs(kinds[i], f.args[i], r))
FramesRefs(frames, r) == ConcatMap(frames, LAMBDA f : FrameRefs(f, r))
ReactionsRefs(reactions, r) ==
  ConcatMap(reactions, LAMBDA x : CapabilityRefs(x.capability, r) \o MaybeRef(x.handler, r) \o MaybeRef(x.contextFrame, r))
AwaitBuiltins == {<<"Await", "fulfilled">>, <<"Await", "rejected">>}
\* The objects that an iterator helper refers to: Iterator.concat's [method, iterable] pairs and the
\* iterator it is on, and otherwise the underlying iterator, the callback, flatMap's inner iterator,
\* and the values chunks and windows hold.
HelperRefs(h, r) ==
  CASE h.kind = "concat" ->
         ConcatMap(h.items, LAMBDA x : ObjectRef(x.method, r) \o ObjectRef(x.iterable, r)) \o IteratorRefs(h.inner, r)
    [] OTHER -> IteratorRefs(h.iterated, r) \o MaybeRef(h.fn, r) \o IteratorRefs(h.inner, r) \o ValueRefs(h.buffer, r)
OwnerRefs(owner, r) == IF owner.kind = "async" THEN CapabilityRefs(owner.capability, r) ELSE ObjectRef(owner.generator, r)
\* The classes whose slots hold no object or environment, but an ordinary object's initializers. A
\* RegExp's hold its source, its flags, and its compiled pattern, and an ArrayBuffer's its bytes.
PlainClasses == {"ordinary", "array", "error", "boolean", "number", "string", "date", "bigint", "symbol", "namespace", "regexp", "arrayBuffer"}
\* The classes that view an ArrayBuffer, which their slots' buffer holds.
ViewClasses == {"typedArray", "dataView"}
\* The classes of Intl's objects, whose slots hold their locales and options as strings and records
\* of them, and the objects of IntlSlots: a format's bound format, a collator's bound compare, and
\* the segmenter of segments and of their iterator.
IntlClasses ==
  {"intlCollator", "intlDateTimeFormat", "intlDisplayNames", "intlDurationFormat", "intlListFormat",
   "intlLocale", "intlNumberFormat", "intlPluralRules", "intlRelativeTimeFormat", "intlSegmenter",
   "intlSegments", "intlSegmentIterator"}
IntlSlots == <<"boundFormat", "boundCompare", "segmenter">>
\* The built-in functions whose data is a value: the cell of a promise's resolving functions or
\* capability, the value or reason that a finally passes on, the proxy that Proxy.revocable's revoke
\* revokes, the cell of Array.fromAsync's steps, the generator whose return awaits, and the host's:
\* console.createTask's function that runs a task, the getter of a global's value, and the traps of
\* the proxies that stand for process.hrtime and a TextEncoder, of the value each one reads, the call
\* of performance.now, of performance, the calls of a replaceable accessor's getter and setter, of the
\* cell that holds its value, the construct of a MessageChannel and the reads of its ports, of the
\* object of its ports' methods, the trap of a MessageEvent, of its data, and
\* process.getBuiltinModule, of the process.
ObjectDataBuiltins ==
  {<<"Promise", "resolveFunction">>, <<"Promise", "rejectFunction">>, <<"Promise", "capabilityExecutor">>,
   <<"Promise", "valueThunk">>, <<"Promise", "thrower">>, <<"Proxy", "revoke">>,
   <<"Array", "fromAsyncFulfilled">>, <<"Array", "fromAsyncRejected">>,
   <<"AsyncGenerator", "returnFulfilled">>, <<"AsyncGenerator", "returnRejected">>, <<"Module", "messageEventGet">>,
   <<"Module", "createTask">>, <<"Module", "hostGlobal">>,
   <<"Module", "hrtimeGet">>, <<"Module", "textEncoderGet">>, <<"Module", "performanceNow">>,
   <<"Module", "bufferGet">>, <<"Module", "bufferFrom">>, <<"Module", "bufferInstanceGet">>,
   <<"Module", "replaceableGet">>, <<"Module", "replaceableSet">>,
   <<"Module", "messageChannelConstruct">>, <<"Module", "messagePortGet">>,
   <<"Intl", "DateTimeFormat.boundFormat">>, <<"Intl", "NumberFormat.boundFormat">>, <<"Intl", "Collator.boundCompare">>, <<"Module", "getBuiltinModule">>}
\* The host's AsyncResource constructor and the get trap of each AsyncResource, whose data is a
\* record of the functions run and destroy.
AsyncResourceBuiltins == {<<"Module", "asyncResource">>, <<"Module", "asyncResourceGet">>}
\* A finally's thenFinally and catchFinally, whose data is a record of onFinally and the constructor.
FinallyBuiltins == {<<"Promise", "thenFinally">>, <<"Promise", "catchFinally">>}
\* The function that closes a sync iterator where a value it gives an async one rejects, whose data
\* is the iterator's record.
AsyncFromSyncClose == <<"AsyncFromSync", "close">>
BuiltinSlots == {"id", "constructor", "data", "realm", "initialName"}
\* The built-in functions whose data refers to nothing: the host's that stop, and the reads of a
\* host method's name and length, whose data is a name,
\* a CommonJS module's require, whose data is its file's number, the reads of process.stdin,
\* process.stdout and process.stderr, whose data is the stream's name, and the RegExp constructor, whose
\* data is the strings of its last match, as RegExp.$1 reads, the DOM model's traps, whose data
\* names the objects they trap for, a DOMException's trap, whose data is its name, message, and code,
\* and the function that unwraps a sync iterator's value for an async one, whose data is whether the
\* iterator is done.
NamedBuiltins ==
  {<<"Module", "hostStop">>, <<"Module", "hostMethodGet">>, <<"Module", "hostQuietConstructor">>, <<"Module", "require">>,
   <<"Module", "streamGet">>, <<"RegExp", "constructor">>, <<"Module", "domGet">>, <<"Module", "domSet">>,
   <<"Module", "domHas">>, <<"Module", "domExceptionGet">>, <<"AsyncFromSync", "unwrap">>}
\* The slots of a class's default constructor, a built-in that holds the class's elements.
DefaultConstructorSlots == BuiltinSlots \cup {"ctorKind", "sourceText", "privateMethods", "fields", "initializers"}
\* The element functions of Promise.all and its siblings, whose data is the combinator's record and
\* the cell of whether the element settled.
CombinatorElementBuiltins ==
  {<<"Promise", "allResolve">>, <<"Promise", "allSettledResolve">>, <<"Promise", "allSettledReject">>,
   <<"Promise", "anyReject">>, <<"Promise", "allKeyedResolve">>, <<"Promise", "allSettledKeyedResolve">>,
   <<"Promise", "allSettledKeyedReject">>}
CombinatorRefs(comb, r) ==
  ObjectRef(comb.c, r) \o CapabilityRefs(comb.cap, r) \o ObjectRef(comb.resolve, r) \o ObjectRef(comb.cell, r)
\* The slots of Array.fromAsync's cell that hold values, in the order of the walk.
FromAsyncValueSlots ==
  <<"promise", "mapper", "thisArg", "awaited", "value", "mapped", "error", "a", "iterator", "next", "arrayLike",
    "onFulfilled", "onRejected">>
SlotRefs(o, r) ==
  CASE o.class \in PlainClasses ->
         IF "initializers" \in DOMAIN o.slots THEN ValueRefs(o.slots.initializers, r) ELSE <<>>
    [] o.class = "function" ->
         EnvironmentRef(o.slots.env, r) \o MaybeRef(o.slots.home, r)
         \o ConcatMap(o.slots.fields, LAMBDA e : ElementRefs(e, r))
         \o ConcatMap(o.slots.privateMethods, LAMBDA e : ElementRefs(e, r))
         \o (IF o.slots.initializers = Empty THEN <<>> ELSE ValueRefs(o.slots.initializers, r))
    [] o.class = "bound" -> ObjectRef(o.slots.target, r) \o MaybeRef(o.slots.this, r) \o ValueRefs(o.slots.args, r)
    [] o.class = "map" ->
         ConcatMap(o.slots.mapData, LAMBDA e : IF e = Empty THEN <<>> ELSE MaybeRef(e.key, r) \o MaybeRef(e.value, r))
    [] o.class = "set" -> ValueRefs(o.slots.setData, r)
    [] o.class \in ViewClasses -> MaybeRef(o.slots.buffer, r)
    [] o.class \in IntlClasses ->
         ConcatMap(IntlSlots, LAMBDA k : IF k \in DOMAIN o.slots THEN MaybeRef(o.slots[k], r) ELSE <<>>)
    [] o.class \in {"weakMap", "weakSet", "weakRef", "stringIterator"} -> <<>>
    \* A registry that holds a cell stops, as a step can't tell whether the host collected its target.
    [] o.class = "finalizationRegistry" /\ o.slots.cells = <<>> -> ObjectRef(o.slots.cleanupCallback, r)
    [] o.class = "proxy" -> MaybeRef(o.slots.target, r) \o MaybeRef(o.slots.handler, r)
    [] o.class = "arrayIterator" -> MaybeRef(o.slots.iterated, r)
    [] o.class = "asyncFromSync" -> IteratorRefs(o.slots.sync, r)
    [] o.class \in {"mapIterator", "setIterator"} -> ObjectRef(o.slots.collection, r)
    [] o.class = "regexpStringIterator" -> ObjectRef(o.slots.r, r)
    [] o.class = "forInIterator" -> ObjectRef(o.slots.object, r)
    [] o.class = "wrapForValidIterator" -> IteratorRefs(o.slots.iterated, r)
    [] o.class = "iteratorHelper" -> HelperRefs(o.slots, r)
    [] o.class = "promise" ->
         MaybeRef(o.slots.result, r) \o ReactionsRefs(o.slots.fulfillReactions, r) \o ReactionsRefs(o.slots.rejectReactions, r)
    [] o.class \in {"generator", "asyncGenerator"} ->
         ContextRefs(o.slots.ctx, r) \o FramesRefs(o.slots.frames, r)
         \o ConcatMap(o.slots.queue, LAMBDA q : MaybeRef(q.completion.value, r) \o CapabilityRefs(q.capability, r))
    [] o.class = "cell" /\ DOMAIN o.slots = {"promise"} -> MaybeRef(o.slots.promise, r)
    [] o.class = "cell" /\ DOMAIN o.slots = {"resolve", "reject"} -> MaybeRef(o.slots.resolve, r) \o MaybeRef(o.slots.reject, r)
    [] o.class = "cell" /\ DOMAIN o.slots = {"value"} -> MaybeRef(o.slots.value, r)
    \* A combinator's cell of its values, and of a keyed combinator's keys, which are strings and symbols.
    [] o.class = "cell" /\ DOMAIN o.slots \in {{"values", "remaining"}, {"values", "keys", "remaining"}} -> ValueRefs(o.slots.values, r)
    [] o.class = "cell" /\ DOMAIN o.slots = {"called"} -> <<>>
    [] o.class = "cell" /\ "onFulfilled" \in DOMAIN o.slots ->
         ConcatMap(SelectSeq(FromAsyncValueSlots, LAMBDA k : k \in DOMAIN o.slots), LAMBDA k : MaybeRef(o.slots[k], r))
    [] o.class = "builtin" /\ DOMAIN o.slots = BuiltinSlots /\ o.slots.id \in ObjectDataBuiltins -> ObjectRef(o.slots.data, r)
    [] o.class = "builtin" /\ DOMAIN o.slots = BuiltinSlots /\ o.slots.id \in AsyncResourceBuiltins ->
         ObjectRef(o.slots.data.run, r) \o ObjectRef(o.slots.data.destroy, r)
    [] o.class = "builtin" /\ DOMAIN o.slots = BuiltinSlots /\ o.slots.id \in AwaitBuiltins ->
         OwnerRefs(o.slots.data.owner, r) \o FramesRefs(o.slots.data.frames, r)
    [] o.class = "builtin" /\ DOMAIN o.slots = BuiltinSlots /\ o.slots.id \in CombinatorElementBuiltins ->
         CombinatorRefs(o.slots.data.comb, r) \o ObjectRef(o.slots.data.called, r)
    [] o.class = "builtin" /\ DOMAIN o.slots = BuiltinSlots /\ o.slots.id \in FinallyBuiltins ->
         ObjectRef(o.slots.data.onFinally, r) \o ObjectRef(o.slots.data.c, r)
    [] o.class = "builtin" /\ DOMAIN o.slots = BuiltinSlots /\ o.slots.id = AsyncFromSyncClose -> IteratorRefs(o.slots.data, r)
    [] o.class = "builtin" /\ DOMAIN o.slots = BuiltinSlots /\ (o.slots.data = Empty \/ o.slots.id \in NamedBuiltins) -> <<>>
    [] o.class = "builtin" /\ DOMAIN o.slots = DefaultConstructorSlots /\ o.slots.id = <<"Class", "default">> ->
         ConcatMap(o.slots.fields, LAMBDA e : ElementRefs(e, r))
         \o ConcatMap(o.slots.privateMethods, LAMBDA e : ElementRefs(e, r))
         \o (IF o.slots.initializers = Empty THEN <<>> ELSE ValueRefs(o.slots.initializers, r))
    [] OTHER -> ModelStop("an object of class " \o o.class)
ObjectRefs(o, r) ==
  MaybeRef(o.proto, r)
  \o ConcatMap(OwnKeysOf(o), LAMBDA k : DescriptorRefs(o.props[PropBucket(k)][k], r))
  \o ConcatMap(o.privs, LAMBDA e : ElementRefs(e, r))
  \o SlotRefs(o, r)
BindingRefs(b, r) == ConcatMap(SortCodeUnits(DOMAIN b), LAMBDA name : MaybeRef(b[name].value, r))
EnvironmentRefs(env, r) ==
  EnvironmentRef(env.outer, r)
  \o CASE env.kind \in {"declarative", "catch"} -> BindingRefs(env.b, r)
       [] env.kind = "function" ->
            BindingRefs(env.b, r) \o MaybeRef(env.this, r) \o ObjectRef(env.fn, r) \o MaybeRef(env.newTarget, r)
       [] env.kind = "object" -> ObjectRef(env.obj, r)
       [] env.kind = "global" -> MaybeRef(env.this, r)
       [] env.kind = "module" -> BindingRefs(env.b, r)
       [] OTHER -> ModelStop("an environment of kind " \o env.kind)
\* What a module record refers to: its environment, its namespaces, its import.meta, a synthetic
\* module's value, its module source, the capability of its evaluation, and what it threw.
ModuleRefs(m, r) ==
  (IF m.env = 0 THEN <<>> ELSE EnvironmentRef(m.env, r))
  \o MaybeRef(m.namespace, r) \o MaybeRef(m.deferredNamespace, r) \o MaybeRef(m.meta, r)
  \o MaybeRef(m.value, r) \o MaybeRef(m.moduleSource, r) \o MaybeRef(m.error, r)
  \o CapabilityRefs(m.capability, r)
NodeRefs(s, n, r) == IF n > 0 THEN ObjectRefs(HeapGet(s.objs, n), r) ELSE EnvironmentRefs(HeapGet(s.envs, -n), r)
\* The realm's objects that differ from the realm's start, by id, which a page equal to its start
\* holds none of.
ChangedRealmObjects(s, initial) ==
  LET count == initial.objs.size IN
  ConcatMap([p \in 1..Len(initial.objs.pages) |-> p], LAMBDA p :
    IF s.objs.pages[p] = initial.objs.pages[p] THEN <<>>
    ELSE LET low == (p - 1) * HeapPageSize
             high == IF p * HeapPageSize < count THEN p * HeapPageSize ELSE count
         IN SelectSeq([i \in 1..(high - low) |-> low + i],
                      LAMBDA i : HeapGet(s.objs, i) # HeapGet(initial.objs, i)))
\* The objects and environments that the queue reaches, in the order of the walk, and their new
\* numbers: objects after the realm's, and environments after the realm's.
RECURSIVE CanonicalWalk(_, _, _, _)
CanonicalWalk(s, queue, walk, r) ==
  IF queue = <<>> THEN walk
  ELSE LET n == Head(queue) IN
       IF n \in DOMAIN walk.number THEN CanonicalWalk(s, Tail(queue), walk, r)
       ELSE LET isObject == n > 0
                number == IF isObject THEN r.objects + walk.objects + 1 ELSE r.environments + walk.environments + 1
            IN CanonicalWalk(s, Tail(queue) \o NodeRefs(s, n, r),
                             [number |-> (n :> number) @@ walk.number,
                              order |-> Append(walk.order, n),
                              objects |-> walk.objects + (IF isObject THEN 1 ELSE 0),
                              environments |-> walk.environments + (IF isObject THEN 0 ELSE 1)],
                             r)
\* Whether the walk reached an object that a WeakMap or a WeakSet holds as a key, which a step can
\* still read the entry by. An entry whose key nothing else reaches no code can read once the step
\* ends, so the canonical form drops it, as the host's collector may.
IsWeakKeyReached(k, number, r) ==
  IF k.type # "object" THEN ModelStop("a weak collection keyed by a symbol")
  ELSE k.id <= r.objects \/ k.id \in DOMAIN number
WeakKeyNumber(k, number, r) == IF k.id <= r.objects THEN k.id ELSE number[k.id]
\* The objects that the values of the walked WeakMaps' reached entries refer to, by the walk's order
\* of the WeakMaps and each one's keys by their new numbers.
WeakEntryRefs(s, walk, r) ==
  ConcatMap(SelectSeq(walk.order, LAMBDA n : n > 0), LAMBDA n :
    LET o == HeapGet(s.objs, n) IN
    IF o.class # "weakMap" THEN <<>>
    ELSE LET data == o.slots.weakMapData
             keys == {k \in DOMAIN data : IsWeakKeyReached(k, walk.number, r)}
         IN ConcatMap(SortInts({WeakKeyNumber(k, walk.number, r) : k \in keys}), LAMBDA i :
              MaybeRef(data[CHOOSE k \in keys : WeakKeyNumber(k, walk.number, r) = i], r)))
\* The walk, then again from the objects that the reached entries of its WeakMaps refer to, until
\* it reaches no more.
RECURSIVE CanonicalClosure(_, _, _)
CanonicalClosure(s, walk, r) ==
  LET more == SelectSeq(WeakEntryRefs(s, walk, r), LAMBDA n : n \notin DOMAIN walk.number)
  IN IF more = <<>> THEN walk ELSE CanonicalClosure(s, CanonicalWalk(s, more, walk, r), r)
RenameValue(v, number, r) ==
  IF v.type = "object" /\ v.id > r.objects THEN Obj(number[v.id])
  ELSE IF r.clocks /\ IsClock(v) THEN [v EXCEPT !.p = number[@], !.n = number[@]]
  ELSE v
RenameMaybe(v, number, r) == IF v = Absent \/ v = Empty THEN v ELSE RenameValue(v, number, r)
RenameEnvironment(e, number, r) == IF e > r.environments THEN number[-e] ELSE e
RenameValues(seq, number, r) == [i \in DOMAIN seq |-> RenameMaybe(seq[i], number, r)]
RenameDescriptor(d, number, r) ==
  [d EXCEPT !.value = RenameMaybe(@, number, r), !.get = RenameMaybe(@, number, r), !.set = RenameMaybe(@, number, r)]
RenameElement(e, number, r) ==
  LET renamed == [e EXCEPT !.value = RenameMaybe(@, number, r), !.get = RenameMaybe(@, number, r), !.set = RenameMaybe(@, number, r)]
  IN IF "init" \in DOMAIN e
     THEN [renamed EXCEPT !.init = RenameMaybe(@, number, r), !.initializers = RenameValues(@, number, r)]
     ELSE renamed
RenameElements(seq, number, r) == [i \in DOMAIN seq |-> RenameElement(seq[i], number, r)]
RenameCapability(cap, number, r) ==
  IF cap = Empty THEN cap
  ELSE [promise |-> RenameValue(cap.promise, number, r), resolve |-> RenameMaybe(cap.resolve, number, r),
        reject |-> RenameMaybe(cap.reject, number, r)]
RenameContext(ctx, number, r) ==
  [ctx EXCEPT !.lex = RenameEnvironment(@, number, r), !.var = RenameEnvironment(@, number, r),
              !.fn = RenameMaybe(@, number, r), !.gen = RenameMaybe(@, number, r)]
RenameIterator(it, number, r) ==
  CASE it = Empty -> it
    [] it.kind = "js" -> [it EXCEPT !.iterator = RenameMaybe(@, number, r), !.next = RenameMaybe(@, number, r)]
    [] OTHER -> [it EXCEPT !.list = RenameValues(@, number, r)]
RenameReference(ref, number, r) ==
  IF ref = Empty \/ ref.type # "reference" THEN RenameMaybe(ref, number, r)
  ELSE [ref EXCEPT !.base = IF @.type = "env" THEN EnvBase(RenameEnvironment(@.env, number, r)) ELSE RenameMaybe(@, number, r),
                   !.this = RenameMaybe(@, number, r)]
RenameArg(kind, a, number, r) ==
  CASE kind = ${kind("value")} -> RenameMaybe(a, number, r)
    [] kind = ${kind("values")} -> RenameValues(a, number, r)
    [] kind = ${kind("environment")} -> RenameEnvironment(a, number, r)
    [] kind = ${kind("context")} -> RenameContext(a, number, r)
    [] kind = ${kind("reference")} -> RenameReference(a, number, r)
    [] kind = ${kind("completion")} -> [a EXCEPT !.value = RenameMaybe(@, number, r)]
    [] kind = ${kind("iterator")} -> RenameIterator(a, number, r)
    [] kind = ${kind("loop")} -> IF "it" \in DOMAIN a THEN [a EXCEPT !.it = RenameIterator(@, number, r)] ELSE a
    [] kind = ${kind("switch")} -> [a EXCEPT !.input = RenameMaybe(@, number, r)]
    [] kind = ${kind("resources")} ->
         [i \in DOMAIN a |-> [a[i] EXCEPT !.value = RenameMaybe(@, number, r), !.method = RenameMaybe(@, number, r)]]
    [] kind = ${kind("result")} -> [a EXCEPT !.s = Empty, !.c.value = RenameMaybe(@, number, r)]
    [] kind = ${kind("binding")} -> [a EXCEPT !.s = Empty, !.c.value = RenameReference(@, number, r)]
    [] kind = ${kind("index")} -> [a EXCEPT !.s = Empty]
    [] kind = ${kind("list")} -> [a EXCEPT !.s = Empty, !.c.value = RenameValues(@, number, r)]
    [] kind = ${kind("callee")} ->
         [a EXCEPT !.s = Empty, !.c.value.f = RenameMaybe(@, number, r), !.c.value.this = RenameMaybe(@, number, r)]
    [] OTHER -> a
\* The entries that a Map or Set iterator has passed and the canonical form drops, of the collection
\* in r.objs that it iterates.
DroppedBefore(it, r) ==
  IF it.slots.collection = Undefined THEN 0
  ELSE LET slots == HeapGet(r.objs, it.slots.collection.id).slots
           list == IF it.class = "mapIterator" THEN slots.mapData ELSE slots.setData
       IN Cardinality({j \in 1..it.slots.index : list[j] = Empty})
RenameHelper(h, number, r) ==
  CASE h.kind = "concat" ->
         [h EXCEPT !.items = [i \in DOMAIN @ |-> [method |-> RenameValue(@[i].method, number, r),
                                                 iterable |-> RenameValue(@[i].iterable, number, r)]],
                   !.inner = RenameIterator(@, number, r)]
    [] OTHER ->
         [h EXCEPT !.iterated = RenameIterator(@, number, r), !.fn = RenameMaybe(@, number, r),
                   !.inner = RenameIterator(@, number, r), !.buffer = RenameValues(@, number, r)]
RenameFrames(frames, number, r) ==
  [j \in DOMAIN frames |->
     LET f == frames[j]
         kinds == FrameKinds(f)
     IN [f EXCEPT !.args = [i \in DOMAIN @ |-> RenameArg(kinds[i], @[i], number, r)]]]
RenameReactions(reactions, number, r) ==
  [i \in DOMAIN reactions |->
     [reactions[i] EXCEPT !.capability = RenameCapability(@, number, r), !.handler = RenameMaybe(@, number, r),
                         !.contextFrame = RenameMaybe(@, number, r)]]
\* An error's captured stack holds the calls that made it, which a model's state keeps none of: its
\* stack can't be read once the step that made it ends.
RenameSlots(o, number, r) ==
  CASE o.class \in PlainClasses ->
         LET slots == IF "trace" \in DOMAIN o.slots THEN [o.slots EXCEPT !.trace = [dropped |-> TRUE]] ELSE o.slots
         IN IF "initializers" \in DOMAIN slots THEN [slots EXCEPT !.initializers = RenameValues(@, number, r)] ELSE slots
    [] o.class = "function" ->
         [o.slots EXCEPT !.env = RenameEnvironment(@, number, r), !.home = RenameMaybe(@, number, r),
                         !.fields = RenameElements(@, number, r),
                         !.privateMethods = RenameElements(@, number, r),
                         !.initializers = IF @ = Empty THEN @ ELSE RenameValues(@, number, r)]
    [] o.class = "bound" ->
         [o.slots EXCEPT !.target = RenameValue(@, number, r), !.this = RenameMaybe(@, number, r), !.args = RenameValues(@, number, r)]
    [] o.class = "map" ->
         [o.slots EXCEPT !.mapData = LET kept == SelectSeq(@, LAMBDA e : e # Empty)
                                     IN [i \in DOMAIN kept |-> [key |-> RenameMaybe(kept[i].key, number, r), value |-> RenameMaybe(kept[i].value, number, r)]]]
    [] o.class = "set" -> [o.slots EXCEPT !.setData = RenameValues(SelectSeq(@, LAMBDA e : e # Empty), number, r)]
    [] o.class = "weakMap" ->
         LET data == o.slots.weakMapData
             keys == {k \in DOMAIN data : IsWeakKeyReached(k, number, r)}
         IN [o.slots EXCEPT !.weakMapData =
               [k \in {RenameValue(x, number, r) : x \in keys} |->
                  RenameMaybe(data[CHOOSE x \in keys : RenameValue(x, number, r) = k], number, r)]]
    [] o.class \in ViewClasses -> [o.slots EXCEPT !.buffer = RenameMaybe(@, number, r)]
    [] o.class \in IntlClasses ->
         [k \in DOMAIN o.slots |-> IF k \in {"boundFormat", "boundCompare", "segmenter"} THEN RenameMaybe(o.slots[k], number, r) ELSE o.slots[k]]
    [] o.class = "weakRef" ->
         IF IsWeakKeyReached(o.slots.weakRefTarget, number, r)
         THEN [o.slots EXCEPT !.weakRefTarget = RenameValue(@, number, r)]
         ELSE ModelStop("a WeakRef whose target nothing else reaches")
    [] o.class = "finalizationRegistry" -> [o.slots EXCEPT !.cleanupCallback = RenameValue(@, number, r)]
    [] o.class = "weakSet" ->
         [o.slots EXCEPT !.weakSetData =
            {RenameValue(x, number, r) : x \in {k \in @ : IsWeakKeyReached(k, number, r)}}]
    [] o.class = "proxy" -> [o.slots EXCEPT !.target = RenameMaybe(@, number, r), !.handler = RenameMaybe(@, number, r)]
    [] o.class = "arrayIterator" -> [o.slots EXCEPT !.iterated = RenameMaybe(@, number, r)]
    [] o.class = "asyncFromSync" -> [o.slots EXCEPT !.sync = RenameIterator(@, number, r)]
    [] o.class = "stringIterator" -> o.slots
    [] o.class \in {"mapIterator", "setIterator"} ->
         [o.slots EXCEPT !.collection = RenameValue(@, number, r), !.index = @ - DroppedBefore(o, r)]
    [] o.class = "regexpStringIterator" -> [o.slots EXCEPT !.r = RenameValue(@, number, r)]
    [] o.class = "forInIterator" -> [o.slots EXCEPT !.object = RenameValue(@, number, r)]
    [] o.class = "wrapForValidIterator" -> [o.slots EXCEPT !.iterated = RenameIterator(@, number, r)]
    [] o.class = "iteratorHelper" -> RenameHelper(o.slots, number, r)
    [] o.class = "promise" ->
         [o.slots EXCEPT !.result = RenameMaybe(@, number, r), !.fulfillReactions = RenameReactions(@, number, r),
                         !.rejectReactions = RenameReactions(@, number, r)]
    [] o.class \in {"generator", "asyncGenerator"} ->
         [o.slots EXCEPT !.ctx = RenameContext(@, number, r), !.frames = RenameFrames(@, number, r),
                         !.queue = [i \in DOMAIN @ |->
                                      [@[i] EXCEPT !.completion.value = RenameMaybe(@, number, r),
                                                   !.capability = RenameCapability(@, number, r)]]]
    [] o.class = "cell" ->
         CASE DOMAIN o.slots = {"promise"} -> [o.slots EXCEPT !.promise = RenameMaybe(@, number, r)]
           [] DOMAIN o.slots = {"value"} -> [o.slots EXCEPT !.value = RenameMaybe(@, number, r)]
           [] "values" \in DOMAIN o.slots -> [o.slots EXCEPT !.values = RenameValues(@, number, r)]
           [] DOMAIN o.slots = {"called"} -> o.slots
           [] "onFulfilled" \in DOMAIN o.slots ->
                [k \in DOMAIN o.slots |-> IF k \in Range(FromAsyncValueSlots) THEN RenameMaybe(o.slots[k], number, r) ELSE o.slots[k]]
           [] OTHER -> [o.slots EXCEPT !.resolve = RenameMaybe(@, number, r), !.reject = RenameMaybe(@, number, r)]
    [] o.class = "builtin" /\ o.slots.id = <<"Class", "default">> /\ "fields" \in DOMAIN o.slots ->
         [o.slots EXCEPT !.fields = RenameElements(@, number, r), !.privateMethods = RenameElements(@, number, r),
                         !.initializers = IF @ = Empty THEN @ ELSE RenameValues(@, number, r)]
    [] o.class = "builtin" ->
         CASE o.slots.id \in ObjectDataBuiltins -> [o.slots EXCEPT !.data = RenameValue(@, number, r)]
           [] o.slots.id \in AsyncResourceBuiltins ->
                [o.slots EXCEPT !.data.run = RenameValue(@, number, r), !.data.destroy = RenameValue(@, number, r)]
           [] o.slots.id \in AwaitBuiltins ->
                [o.slots EXCEPT !.data.owner = IF @.kind = "async" THEN [@ EXCEPT !.capability = RenameCapability(@, number, r)]
                                               ELSE [@ EXCEPT !.generator = RenameValue(@, number, r)],
                                !.data.frames = RenameFrames(@, number, r)]
           [] o.slots.id \in CombinatorElementBuiltins ->
                [o.slots EXCEPT !.data.comb = [@ EXCEPT !.c = RenameValue(@, number, r), !.cap = RenameCapability(@, number, r),
                                                        !.resolve = RenameValue(@, number, r), !.cell = RenameValue(@, number, r)],
                                !.data.called = RenameValue(@, number, r)]
           [] o.slots.id \in FinallyBuiltins ->
                [o.slots EXCEPT !.data.onFinally = RenameValue(@, number, r), !.data.c = RenameValue(@, number, r)]
           [] o.slots.id = AsyncFromSyncClose -> [o.slots EXCEPT !.data = RenameIterator(@, number, r)]
           [] OTHER -> o.slots
RenameObject(o, number, r) ==
  [o EXCEPT !.proto = RenameMaybe(@, number, r),
            !.props = [b \in {c \in DOMAIN @ : DOMAIN @[c] # {}} |-> [k \in DOMAIN @[b] |-> RenameDescriptor(@[b][k], number, r)]],
            !.privs = RenameElements(@, number, r),
            !.slots = RenameSlots(o, number, r)]
RenameBindings(b, number, r) == [name \in DOMAIN b |-> [b[name] EXCEPT !.value = RenameMaybe(@, number, r)]]
RenameEnvironmentRecord(env, number, r) ==
  LET outer == [env EXCEPT !.outer = RenameEnvironment(@, number, r)] IN
  CASE env.kind \in {"declarative", "catch", "module"} -> [outer EXCEPT !.b = RenameBindings(@, number, r)]
    [] env.kind = "function" ->
         [outer EXCEPT !.b = RenameBindings(@, number, r), !.this = RenameMaybe(@, number, r),
                       !.fn = RenameValue(@, number, r), !.newTarget = RenameMaybe(@, number, r)]
    [] env.kind = "object" -> [outer EXCEPT !.obj = RenameValue(@, number, r)]
    [] env.kind = "global" -> [outer EXCEPT !.this = RenameMaybe(@, number, r)]
RenameModule(m, number, r) ==
  [m EXCEPT !.env = IF @ = 0 THEN 0 ELSE RenameEnvironment(@, number, r),
            !.namespace = RenameMaybe(@, number, r), !.deferredNamespace = RenameMaybe(@, number, r),
            !.meta = RenameMaybe(@, number, r), !.value = RenameMaybe(@, number, r),
            !.moduleSource = RenameMaybe(@, number, r), !.error = RenameMaybe(@, number, r),
            !.capability = RenameCapability(@, number, r)]
RECURSIVE RenameObjectsIn(_, _, _, _)
RenameObjectsIn(h, ids, number, r) ==
  IF ids = <<>> THEN h ELSE RenameObjectsIn(HeapSet(h, Head(ids), RenameObject(HeapGet(h, Head(ids)), number, r)), Tail(ids), number, r)
RECURSIVE RenameEnvironmentsIn(_, _, _, _)
RenameEnvironmentsIn(h, ids, number, r) ==
  IF ids = <<>> THEN h ELSE RenameEnvironmentsIn(HeapSet(h, Head(ids), RenameEnvironmentRecord(HeapGet(h, Head(ids)), number, r)), Tail(ids), number, r)
RequiredOrder(s, files) ==
  SortInts({k \in DOMAIN s.required : k <= 0}) \o SelectSeq(files, LAMBDA k : k \in DOMAIN s.required)
\* The canonical form of the state s that a step ends in, whose jobs, tasks, and calls all ended,
\* of a realm whose start is the state initial, in a program whose module ids are files in file order.
CanonicalStateOf(s, initial, files) ==
  IF s.jobs # <<>> \/ s.tasks # <<>> \/ s.callers # Null \/ Len(s.realms) > 1 \/ s.waiters # <<>> \/ s.disposables # <<>>
  THEN ModelStop("pending work")
  ELSE IF \E k \in DOMAIN s.required : ~s.required[k].loaded THEN ModelStop("a module that require is loading")
  ELSE
  LET r == [objects |-> initial.objs.size, environments |-> initial.envs.size, clocks |-> FALSE, objs |-> s.objs]
      changed == ChangedRealmObjects(s, initial)
      roots == ConcatMap([e \in 1..r.environments |-> e], LAMBDA e : EnvironmentRefs(HeapGet(s.envs, e), r))
               \o ConcatMap(changed, LAMBDA i : ObjectRefs(HeapGet(s.objs, i), r))
               \o ConcatMap(SortInts(DOMAIN s.templates), LAMBDA k : ObjectRef(s.templates[k], r))
               \o ConcatMap(s.modules, LAMBDA m : ModuleRefs(m, r))
               \o ConcatMap(RequiredOrder(s, files), LAMBDA k : ObjectRef(s.required[k].module, r))
               \o MaybeRef(s.hostHandler, r) \o MaybeRef(s.hostImport, r) \o MaybeRef(s.contextFrame, r)
      walk == CanonicalClosure(s, CanonicalWalk(s, roots, [number |-> <<>>, order |-> <<>>, objects |-> 0, environments |-> 0], r), r)
      number == walk.number
      objects == SelectSeq(walk.order, LAMBDA n : n > 0)
      environments == SelectSeq(walk.order, LAMBDA n : n < 0)
      realmObjects == RenameObjectsIn(HeapTruncate(s.objs, r.objects), changed, number, r)
      realmEnvironments == RenameEnvironmentsIn(HeapTruncate(s.envs, r.environments), [e \in 1..r.environments |-> e], number, r)
      envs == HeapAppendFrom(realmEnvironments, [i \in DOMAIN environments |-> RenameEnvironmentRecord(HeapGet(s.envs, -environments[i]), number, r)], 1)
  IN [s EXCEPT
        !.objs = HeapAppendFrom(realmObjects, [i \in DOMAIN objects |-> RenameObject(HeapGet(s.objs, objects[i]), number, r)], 1),
        !.envs = envs,
        !.envsHeld = envs.size,
        !.templates = [k \in DOMAIN @ |-> RenameValue(@[k], number, r)],
        !.modules = [i \in DOMAIN @ |-> RenameModule(@[i], number, r)],
        !.required = [k \in DOMAIN @ |-> [@[k] EXCEPT !.module = RenameValue(@, number, r)]],
        !.hostHandler = RenameMaybe(@, number, r),
        !.hostImport = RenameMaybe(@, number, r),
        !.contextFrame = RenameMaybe(@, number, r),
        !.hoisted = {<<RenameEnvironment(pair[1], number, r), pair[2]>> : pair \in {p \in @ : p[1] <= r.environments \/ -p[1] \in DOMAIN number}},
        !.out = <<>>]
${CLOCK_CANONICAL}
CanonicalSymmetry(v, sets) == v
CanonicalSymHeap(s, initial, sets) == s
RefinementStepHolds(edgePairs, from, to) ==
  \E i \in DOMAIN edgePairs : edgePairs[i][1] = from /\ to \in edgePairs[i][2]
RefinementValue(tag, state, value) == value
====
`;
