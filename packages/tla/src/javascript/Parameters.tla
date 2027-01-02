---- MODULE Parameters ----
\* A function's parameters take the arguments of a call.
EXTENDS Names

\* From s to t only the environment e has changed.
Only(s, t, e) == IsState(t) /\ t.envs.size = s.envs.size /\ t = [s EXCEPT !.envs = t.envs] /\ \A i \in 1..s.envs.size : i # e => E(t, i) = E(s, i)
LEMMA SetsEnv == ASSUME NEW s, NEW e, NEW x, IsState(s), e \in 1..s.envs.size
                 PROVE  Only(s, SetE(s, e, x), e) /\ E(SetE(s, e, x), e) = x
  <1>1. PICK h, n : h = s.envs /\ n = h.size /\ IsHeap(h) BY DEF IsState
  <1>2. PICK g : g = HeapSet(h, e, x) OBVIOUS
  <1>3. IsHeap(g) /\ g.size = n /\ \A j \in 1..n : HeapGet(g, j) = IF j = e THEN x ELSE HeapGet(h, j) BY <1>1, <1>2, HeapSets
  <1>4. PICK t : t = SetE(s, e, x) OBVIOUS
  <1>5. t = [s EXCEPT !.envs = g] BY <1>1, <1>2, <1>4 DEF SetE
  <1>6. t.envs = g /\ IsState(t) BY <1>1, <1>3, <1>5 DEF IsState
  <1> QED BY <1>1, <1>3, <1>4, <1>5, <1>6 DEF Only, E
LEMMA OnlyThen == \A s, t, u, e : Only(s, t, e) /\ Only(t, u, e) => Only(s, u, e) BY DEF Only
LEMMA AddsEnv == ASSUME NEW s, NEW x, IsState(s)
                 PROVE  LET a == AllocEnv(s, x) IN
                        /\ a.e = s.envs.size + 1 /\ IsState(a.s) /\ a.s.envs.size = s.envs.size + 1 /\ a.s = [s EXCEPT !.envs = a.s.envs]
                        /\ E(a.s, a.e) = x /\ \A i \in 1..s.envs.size : E(a.s, i) = E(s, i)
  <1> DEFINE g == HeapAppend(s.envs, x)
             a == AllocEnv(s, x)
  <1>1. IsHeap(g) /\ g.size = s.envs.size + 1 /\ HeapGet(g, s.envs.size + 1) = x /\ \A j \in 1..s.envs.size : HeapGet(g, j) = HeapGet(s.envs, j) BY HeapAppends DEF IsState
  <1>2. a.s = [s EXCEPT !.envs = g] /\ a.e = s.envs.size + 1 BY DEF AllocEnv
  <1>3. s.envs.size \in Nat BY DEF IsState, IsHeap
  <1> HIDE DEF g
  <1> QED BY <1>1, <1>2, <1>3 DEF IsState, E

\* The bindings of a function's parameters: first made, then given the arguments.
Fresh(set) == [value |-> Undefined, mutable |-> TRUE, init |-> set, strict |-> FALSE, deletable |-> FALSE]
Made(s, t, e, names, set) ==
  /\ Only(s, t, e) /\ E(t, e) = [E(s, e) EXCEPT !.b = E(t, e).b] /\ DOMAIN E(t, e).b = DOMAIN E(s, e).b \cup {names[i] : i \in 1..Len(names)}
  /\ \A x \in DOMAIN E(t, e).b : E(t, e).b[x] = IF x \in DOMAIN E(s, e).b THEN E(s, e).b[x] ELSE Fresh(set)
IsEnv(s, e) == IsLocal(s, e) /\ E(s, e).kind # "module" /\ E(s, e) = [x \in DOMAIN E(s, e) |-> E(s, e)[x]] /\ {"kind", "b"} \subseteq DOMAIN E(s, e)
LEMMA MakesOne == ASSUME NEW s, NEW e, NEW name, NEW set \in BOOLEAN, IsState(s), IsEnv(s, e), name \notin DOMAIN E(s, e).b
                  PROVE  LET c == CreateMutableBinding(s, e, name, FALSE)
                             t == IF set THEN InitializeBinding(c.s, e, name, Undefined).s ELSE c.s IN
                         /\ IsEnv(t, e) /\ Made(s, t, e, <<name>>, set)
                         /\ Finishes_CreateMutableBinding(s, e, name, FALSE) /\ (set => Finishes_InitializeBinding(c.s, e, name, Undefined))
  <1> DEFINE c == CreateMutableBinding(s, e, name, FALSE)
             b == (name :> Binding(Undefined, TRUE, FALSE, FALSE, FALSE)) @@ E(s, e).b
  <1>1. Finishes_CreateMutableBinding(s, e, name, FALSE) BY CreateMutableBinding_Finishes DEF IsEnv, IsLocal, IsDeclarativeKind
  <1>2. c.s = SetE(s, e, [E(s, e) EXCEPT !.b = b]) BY <1>1, OkIs, CreateMutableBinding_Is DEF IsEnv, IsLocal
  <1>3. Only(s, c.s, e) /\ E(c.s, e) = [E(s, e) EXCEPT !.b = b] BY <1>2, SetsEnv DEF IsEnv, IsLocal
  <1>4. DOMAIN b = DOMAIN E(s, e).b \cup {name} /\ b[name] = Fresh(FALSE) /\ \A x \in DOMAIN E(s, e).b : b[x] = E(s, e).b[x]
    <2>1. Fresh(FALSE) = Binding(Undefined, TRUE, FALSE, FALSE, FALSE) BY DEF Fresh, Binding
    <2>2. \A f, x : DOMAIN ((name :> x) @@ f) = DOMAIN f \cup {name} /\ ((name :> x) @@ f)[name] = x /\ \A y \in DOMAIN f : y # name => ((name :> x) @@ f)[y] = f[y] BY DEF :>, @@
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF b, c
  <1>5. IsEnv(c.s, e) BY <1>3 DEF IsEnv, IsLocal, Only
  <1>6. {<<name>>[i] : i \in 1..Len(<<name>>)} = {name} OBVIOUS
  <1>10. Finishes_InitializeBinding(c.s, e, name, Undefined) BY <1>5, InitializeBinding_Finishes DEF IsEnv, IsLocal, IsDeclarativeKind
  <1> DEFINE R(t) == IsEnv(t, e) /\ Made(s, t, e, <<name>>, set)
  <1>7. CASE set = FALSE
    <2>1. R(c.s) BY <1>3, <1>4, <1>5, <1>6, <1>7 DEF Made, IsEnv
    <2> QED BY <1>1, <1>7, <1>10, <2>1 DEF c
  <1>8. CASE set = TRUE
    <2> DEFINE i == InitializeBinding(c.s, e, name, Undefined)
               d == [b EXCEPT ![name].value = Undefined, ![name].init = TRUE]
    <2>1. Finishes_InitializeBinding(c.s, e, name, Undefined) BY <1>5, InitializeBinding_Finishes DEF IsEnv, IsLocal, IsDeclarativeKind
    <2>2. i.s = SetE(c.s, e, [E(c.s, e) EXCEPT !.b[name].value = Undefined, !.b[name].init = TRUE]) BY <1>5, <2>1, OkIs, InitializeBinding_Is DEF IsEnv, IsLocal
    <2>3. Only(c.s, i.s, e) /\ E(i.s, e) = [E(c.s, e) EXCEPT !.b[name].value = Undefined, !.b[name].init = TRUE] BY <1>3, <1>5, <2>2, SetsEnv DEF IsEnv, IsLocal, Only
    <2>4. E(i.s, e) = [E(s, e) EXCEPT !.b = d] BY <1>3, <2>3 DEF IsEnv
    <2>5. DOMAIN d = DOMAIN E(s, e).b \cup {name} /\ d[name] = Fresh(TRUE) /\ \A x \in DOMAIN E(s, e).b : d[x] = E(s, e).b[x] BY <1>4 DEF Fresh
    <2> HIDE DEF d, i
    <2>6. IsEnv(i.s, e) BY <1>5, <2>3, <2>4 DEF IsEnv, IsLocal, Only
    <2>7. R(i.s) BY <1>3, <1>6, <1>8, <2>3, <2>4, <2>5, <2>6, OnlyThen DEF Made, IsEnv
    <2> QED BY <1>1, <1>8, <1>10, <2>7 DEF c, i
  <1> QED BY <1>7, <1>8
Distinct(l) == \A i, j \in 1..Len(l) : l[i] = l[j] => i = j
LEMMA MakesAll == ASSUME NEW set \in BOOLEAN, NEW e, NEW strict
                  PROVE  \A n \in Nat : \A names, s : IsSeq(names) /\ Len(names) = n /\ Distinct(names) /\ IsState(s) /\ IsEnv(s, e)
                           /\ (\A i \in 1..n : names[i] \notin DOMAIN E(s, e).b) =>
                             /\ Finishes_CreateBindings(s, e, names, strict, set)
                             /\ LET t == CreateBindings(s, e, names, strict, set) IN IsEnv(t, e) /\ Made(s, t, e, names, set)
  <1> DEFINE P(n) == \A names, s : IsSeq(names) /\ Len(names) = n /\ Distinct(names) /\ IsState(s) /\ IsEnv(s, e) /\ (\A i \in 1..n : names[i] \notin DOMAIN E(s, e).b) =>
                       /\ Finishes_CreateBindings(s, e, names, strict, set)
                       /\ LET t == CreateBindings(s, e, names, strict, set) IN IsEnv(t, e) /\ Made(s, t, e, names, set)
             Good == {n \in Nat : P(n)}
  <1>1. 0 \in Good
    <2> SUFFICES ASSUME NEW names, NEW s, IsSeq(names), Len(names) = 0, IsState(s), IsEnv(s, e)
                 PROVE  Finishes_CreateBindings(s, e, names, strict, set) /\ CreateBindings(s, e, names, strict, set) = s /\ Made(s, s, e, names, set) OBVIOUS
    <2>1. names = <<>> BY Lengths
    <2>2. Finishes_CreateBindings(s, e, names, strict, set) BY <2>1, CreateBindings_Finishes
    <2>3. CreateBindings(s, e, names, strict, set) = s BY <2>1, <2>2, CreateBindings_Is
    <2>4. {names[i] : i \in 1..Len(names)} = {} OBVIOUS
    <2>5. s = [s EXCEPT !.envs = s.envs] /\ E(s, e) = [E(s, e) EXCEPT !.b = E(s, e).b] BY DEF IsState, IsEnv
    <2> QED BY <2>2, <2>3, <2>4, <2>5 DEF Made, Only
  <1>2. ASSUME NEW n \in Good PROVE n + 1 \in Good
    <2> SUFFICES ASSUME NEW names, NEW s, IsSeq(names), Len(names) = n + 1, Distinct(names), IsState(s), IsEnv(s, e), \A i \in 1..(n + 1) : names[i] \notin DOMAIN E(s, e).b
                 PROVE  /\ Finishes_CreateBindings(s, e, names, strict, set)
                        /\ LET t == CreateBindings(s, e, names, strict, set) IN IsEnv(t, e) /\ Made(s, t, e, names, set) OBVIOUS
    <2> DEFINE rest == Tail(names)
               c == CreateMutableBinding(s, e, Head(names), FALSE)
               m == IF set THEN InitializeBinding(c.s, e, Head(names), Undefined).s ELSE c.s
    <2>1. n \in Nat /\ names # <<>> /\ 1 \in 1..(n + 1) /\ Head(names) = names[1] /\ IsSeq(rest) /\ Len(rest) = n /\ \A i \in 1..n : rest[i] = names[i + 1] /\ i + 1 \in 1..(n + 1) /\ i + 1 # 1 BY Lengths, Tails
    <2>2. /\ IsEnv(m, e) /\ Made(s, m, e, <<names[1]>>, set) /\ Finishes_CreateMutableBinding(s, e, Head(names), FALSE) /\ (set => Finishes_InitializeBinding(c.s, e, Head(names), Undefined))
      <3>1. Head(names) \notin DOMAIN E(s, e).b BY <2>1
      <3> QED BY <2>1, <3>1, MakesOne
    <2>3. {<<names[1]>>[i] : i \in 1..Len(<<names[1]>>)} = {names[1]} OBVIOUS
    <2> HIDE DEF m
    <2>4. IsState(m) /\ DOMAIN E(m, e).b = DOMAIN E(s, e).b \cup {names[1]} BY <2>2, <2>3 DEF Made, Only
    <2>5. Distinct(rest) /\ \A i \in 1..n : rest[i] \notin DOMAIN E(m, e).b BY <2>1, <2>4 DEF Distinct
    <2>6. PICK t : t = CreateBindings(m, e, rest, strict, set) OBVIOUS
    <2>7. Finishes_CreateBindings(m, e, rest, strict, set) /\ IsEnv(t, e) /\ Made(m, t, e, rest, set) BY <2>1, <2>2, <2>4, <2>5, <2>6
    <2>8. Head(names) \notin DOMAIN E(s, e).b BY <2>1
    <2>9. Finishes_CreateBindings(s, e, names, strict, set) BY <2>1, <2>2, <2>7, <2>8, CreateBindings_Finishes DEF m, c, Inner_Finishes_CreateBindings, Inner_CreateMutableBinding, Inner_Finishes_CreateMutableBinding, Inner_InitializeBinding, Inner_Finishes_InitializeBinding
    <2>10. CreateBindings(s, e, names, strict, set) = t BY <2>1, <2>6, <2>8, <2>9, CreateBindings_Is DEF m, c, Inner_CreateBindings, Inner_CreateMutableBinding, Inner_InitializeBinding
    <2>11. {names[i] : i \in 1..Len(names)} = {names[1]} \cup {rest[i] : i \in 1..Len(rest)}
      <3>1. ASSUME NEW i \in 1..(n + 1), i # 1 PROVE i - 1 \in 1..n /\ names[i] = rest[i - 1] BY <2>1, <3>1
      <3> QED BY <2>1, <3>1
    <2>12. Made(s, t, e, names, set) BY <2>2, <2>3, <2>5, <2>7, <2>11, OnlyThen DEF Made
    <2> QED BY <2>7, <2>9, <2>10, <2>12
  <1>3. Good = Nat BY <1>1, <1>2, NatInduction
  <1> QED BY <1>3
\* A plain parameter: a name, with no default value.
IsParameter(p) == p.type = "SingleNameBinding" /\ p.strict = TRUE /\ p.Initializer = None /\ p.BindingIdentifier # None /\ p.BindingIdentifier.type = "BindingIdentifier"
NameOf(p) == p.BindingIdentifier.name
IsArgs(it) == it = [kind |-> "list", list |-> it.list, done |-> it.done] /\ IsSeq(it.list) /\ it.done \in BOOLEAN
Given(it, i) == IF ~it.done /\ i <= Len(it.list) THEN it.list[i] ELSE Undefined
Next(it) == IF it.done THEN it ELSE IF it.list = <<>> THEN Done(it) ELSE [it EXCEPT !.list = Tail(@)]
Filled(v) == [value |-> v, mutable |-> TRUE, init |-> TRUE, strict |-> FALSE, deletable |-> FALSE]
LEMMA NextIs == ASSUME NEW it, IsArgs(it)
                PROVE  IsArgs(Next(it)) /\ \A i \in Nat \ {0} : Given(Next(it), i) = Given(it, i + 1)
  <1>1. CASE it.done = TRUE BY <1>1 DEF IsArgs, Next, Given
  <1>2. CASE it.done = FALSE /\ it.list = <<>>
    <2>1. Next(it) = [kind |-> "list", list |-> it.list, done |-> TRUE] BY <1>2 DEF Next, IsArgs, Done
    <2>2. Len(it.list) = 0 BY <1>2
    <2> QED BY <1>2, <2>1, <2>2 DEF IsArgs, Given
  <1>3. CASE it.done = FALSE /\ it.list # <<>>
    <2>1. Next(it) = [kind |-> "list", list |-> Tail(it.list), done |-> FALSE] BY <1>3 DEF Next, IsArgs
    <2>2. IsSeq(Tail(it.list)) /\ Len(it.list) = Len(Tail(it.list)) + 1 /\ Len(Tail(it.list)) \in Nat /\ \A i \in 1..Len(Tail(it.list)) : Tail(it.list)[i] = it.list[i + 1] BY <1>3, Tails DEF IsArgs
    <2>3. IsArgs(Next(it)) BY <2>1, <2>2 DEF IsArgs
    <2>4. ASSUME NEW i \in Nat \ {0} PROVE Given(Next(it), i) = Given(it, i + 1)
      <3>1. CASE i <= Len(Tail(it.list))
        <4>1. i \in 1..Len(Tail(it.list)) BY <2>2, <3>1
        <4> QED BY <1>3, <2>1, <2>2, <3>1, <4>1 DEF Given
      <3>2. CASE ~(i <= Len(Tail(it.list))) BY <1>3, <2>1, <2>2, <3>2 DEF Given
      <3> QED BY <3>1, <3>2
    <2> QED BY <2>3, <2>4
  <1> QED BY <1>1, <1>2, <1>3 DEF IsArgs
LEMMA GivesNext == ASSUME NEW s, NEW it, IsArgs(it)
                   PROVE  LET r == IteratorNextForBinding(s, it) IN
                          Finishes_IteratorNextForBinding(s, it) /\ r.s = s /\ r.c = NormalCompletion(Given(it, 1)) /\ r.it = Next(it)
  <1>0. IsSeq(it.list) /\ it.kind = "list" BY DEF IsArgs
  <1>1. CASE it.done = TRUE
    <2>1. Finishes_IteratorNextForBinding(s, it) BY <1>1, IteratorNextForBinding_Finishes
    <2> QED BY <1>1, <2>1, IteratorNextForBinding_Is DEF Given, Next
  <1>2. CASE it.done = FALSE
    <2> DEFINE r == IteratorStepValue(s, it)
    <2>1. Finishes_IteratorStepValue(s, it) BY <1>0, IteratorStepValue_Finishes
    <2>2. r.s = s /\ ~IsAbrupt(r) /\ Val(r).value = Given(it, 1) /\ Val(r).iterator = Next(it)
      <3>1. CASE it.list = <<>>
        <4>1. r = Ok(s, [done |-> TRUE, value |-> Undefined, iterator |-> Done(it)]) BY <1>0, <2>1, <3>1, IteratorStepValue_Is
        <4>2. Len(it.list) = 0 BY <3>1
        <4> QED BY <1>2, <3>1, <4>1, <4>2, OkIs DEF Given, Next
      <3>2. CASE it.list # <<>>
        <4>1. r = Ok(s, [done |-> FALSE, value |-> Head(it.list), iterator |-> [it EXCEPT !.list = Tail(@)]]) BY <1>0, <2>1, <3>2, IteratorStepValue_Is
        <4>2. Head(it.list) = it.list[1] /\ 1 <= Len(it.list)
          <5>1. Head(it.list) = it.list[1] /\ Len(it.list) \in Nat /\ Len(it.list) # 0 BY <1>0, <3>2, Tails, Lengths
          <5> QED BY <5>1
        <4> QED BY <1>2, <3>2, <4>1, <4>2, OkIs DEF Given, Next
      <3> QED BY <3>1, <3>2
    <2> HIDE DEF r
    <2>3. Finishes_IteratorNextForBinding(s, it) BY <2>1, IteratorNextForBinding_Finishes DEF Inner_Finishes_IteratorStepValue
    <2>4. IteratorNextForBinding(s, it) = [s |-> r.s, c |-> NormalCompletion(Val(r).value), it |-> Val(r).iterator] BY <1>2, <2>2, <2>3, IteratorNextForBinding_Is DEF r, Inner_IteratorStepValue
    <2> QED BY <2>2, <2>3, <2>4
  <1> QED BY <1>1, <1>2 DEF IsArgs

\* One parameter takes its argument. It is given its value in one of two ways, for the spec
\* asks whether two parameters have the same name.
LEMMA GivesOne == ASSUME NEW s, NEW ctx, NEW p, NEW it, NEW e, NEW env, NEW set, env = IF set THEN NoEnv ELSE e, ctx.lex = e,
                         IsParameter(p), IsArgs(it), IsState(s), IsEnv(s, e), NameOf(p) \in DOMAIN E(s, e).b, E(s, e).b[NameOf(p)] = Fresh(set), set \in BOOLEAN
                  PROVE  LET r == IteratorBindingElement(s, ctx, p, it, env) IN
                         /\ Finishes_IteratorBindingElement(s, ctx, p, it, env)
                         /\ r.c = NormalCompletion(Empty) /\ r.it = Next(it) /\ Only(s, r.s, e) /\ E(r.s, e) = [E(s, e) EXCEPT !.b[NameOf(p)] = Filled(Given(it, 1))]
  <1> DEFINE name == NameOf(p)
             ref == RefTo(e, name)
             v == Given(it, 1)
             next == IteratorNextForBinding(s, it)
             u == SetE(s, e, [E(s, e) EXCEPT !.b[name] = Filled(v)])
  <1>0. e # NoEnv /\ e # 0 BY DEF IsEnv, IsLocal, NoEnv
  <1>1. Finishes_GetIdentifierReference(s, e, name, TRUE) /\ GetIdentifierReference(s, e, name, TRUE) = Ok(s, ref) BY <1>0, GetIdentifierReference_Finishes, GetIdentifierReference_Is DEF IsEnv, IsLocal, RefTo
  <1>2. Finishes_ResolveBindingIn(s, ctx, name, env, TRUE) /\ ResolveBindingIn(s, ctx, name, env, TRUE) = Ok(s, ref)
    BY <1>1, ResolvesTo, ResolveBindingIn_Finishes, ResolveBindingIn_Is DEF Inner_ResolveBinding, Inner_Finishes_ResolveBinding, Inner_GetIdentifierReference, Inner_Finishes_GetIdentifierReference
  <1>3. next.s = s /\ next.c = NormalCompletion(v) /\ next.it = Next(it) /\ ~IsAbrupt(next) /\ ~IsSuspended(next) /\ Val(next) = v /\ Finishes_IteratorNextForBinding(s, it)
    BY GivesNext DEF NormalCompletion, Completion, IsAbrupt, IsSuspended, Val
  <1>4. Only(s, u, e) /\ E(u, e) = [E(s, e) EXCEPT !.b[name] = Filled(v)] BY SetsEnv DEF IsEnv, IsLocal
  <1>5. ref.type = "reference" /\ ref.base.env = e /\ ref.name.value = name /\ ref.strict = TRUE /\ ~IsUnresolvableReference(ref) /\ ~IsPropertyReference(ref)
    BY DEF RefTo, Reference, EnvBase, Str, IsUnresolvableReference, IsPropertyReference
  <1>6. Finishes_BindReference(s, ref, v, env) /\ BindReference(s, ref, v, env) = Ok(u, Empty)
    <2>1. CASE set = FALSE
      <3>1. [E(s, e) EXCEPT !.b[name].value = v, !.b[name].init = TRUE] = [E(s, e) EXCEPT !.b[name] = Filled(v)] BY <2>1 DEF Fresh, Filled, IsEnv
      <3>2. Finishes_InitializeBinding(s, e, name, v) BY InitializeBinding_Finishes DEF IsEnv, IsLocal, IsDeclarativeKind
      <3>3. InitializeBinding(s, e, name, v) = Ok(u, Empty) BY <3>1, <3>2, InitializeBinding_Is DEF IsEnv, IsLocal
      <3>5. Finishes_InitializeReferencedBinding(s, ref, v) BY <1>5, <3>2, InitializeReferencedBinding_Finishes DEF Inner_Finishes_InitializeBinding
      <3>6. InitializeReferencedBinding(s, ref, v) = Ok(u, Empty) BY <1>5, <3>3, <3>5, InitializeReferencedBinding_Is DEF Inner_InitializeBinding
      <3>4. Finishes_BindReference(s, ref, v, env) BY <1>0, <2>1, <3>5, BindReference_Finishes DEF Inner_Finishes_InitializeReferencedBinding
      <3> QED BY <1>0, <2>1, <3>4, <3>5, <3>6, BindReference_Is DEF Inner_InitializeReferencedBinding
    <2>2. CASE set = TRUE
      <3>1. [E(s, e) EXCEPT !.b[name].value = v] = [E(s, e) EXCEPT !.b[name] = Filled(v)] BY <2>2 DEF Fresh, Filled, IsEnv
      <3>2. E(s, e).b[name].init = TRUE /\ E(s, e).b[name].mutable = TRUE BY <2>2 DEF Fresh
      <3>3. Finishes_SetMutableBinding(s, e, name, v, TRUE) BY SetMutableBinding_Finishes DEF IsEnv, IsLocal, IsDeclarativeKind
      <3>4. SetMutableBinding(s, e, name, v, TRUE) = Ok(u, Empty) BY <3>1, <3>2, <3>3, SetMutableBinding_Is DEF IsEnv, IsLocal
      <3>5. Finishes_PutValue(s, ref, v) BY <1>5, <3>3, PutValue_Finishes DEF Inner_Finishes_SetMutableBinding
      <3>6. PutValue(s, ref, v) = Ok(u, Empty) BY <1>5, <3>4, <3>5, PutValue_Is DEF Inner_SetMutableBinding
      <3>7. Finishes_BindReference(s, ref, v, env) BY <2>2, <3>5, BindReference_Finishes DEF Inner_Finishes_PutValue
      <3> QED BY <2>2, <3>6, <3>7, BindReference_Is DEF Inner_PutValue
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF ref, v, next, u
  <1>7. Finishes_IteratorBindThen(ref, env, Next(it), next) BY <1>3, <1>6, IteratorBindThen_Finishes DEF Inner_Finishes_BindReference
  <1>8. IteratorBindThen(ref, env, Next(it), next) = WithIt(Ok(u, Empty), Next(it)) BY <1>3, <1>6, <1>7, IteratorBindThen_Is DEF Inner_BindReference
  <1>9. Finishes_IteratorBindingElement(s, ctx, p, it, env) BY <1>2, <1>3, <1>7, OkIs, IteratorBindingElement_Finishes DEF IsParameter, NameOf, Has, next, Inner_Finishes_IteratorBindThen, Inner_ResolveBindingIn, Inner_Finishes_ResolveBindingIn, Inner_IteratorNextForBinding, Inner_Finishes_IteratorNextForBinding
  <1>10. IteratorBindingElement(s, ctx, p, it, env) = WithIt(Ok(u, Empty), Next(it)) BY <1>2, <1>3, <1>8, <1>9, OkIs, IteratorBindingElement_Is DEF IsParameter, NameOf, Has, next, Inner_IteratorBindThen, Inner_ResolveBindingIn, Inner_IteratorNextForBinding
  <1>11. LET r == WithIt(Ok(u, Empty), Next(it)) IN r.s = u /\ r.c = NormalCompletion(Empty) /\ r.it = Next(it) BY DEF WithIt, Ok
  <1> QED BY <1>4, <1>9, <1>10, <1>11 DEF v, u
Names(params) == [i \in 1..Len(params) |-> NameOf(params[i])]
AreParameters(l) == IsSeq(l) /\ (\A i \in 1..Len(l) : IsParameter(l[i])) /\ \A i, j \in 1..Len(l) : NameOf(l[i]) = NameOf(l[j]) => i = j
\* The parameters have their arguments, and nothing else has changed.
Gave(s, t, e, l, it) ==
  /\ Only(s, t, e) /\ E(t, e) = [E(s, e) EXCEPT !.b = E(t, e).b] /\ DOMAIN E(t, e).b = DOMAIN E(s, e).b
  /\ (\A i \in 1..Len(l) : E(t, e).b[NameOf(l[i])] = Filled(Given(it, i)))
  /\ \A x \in DOMAIN E(s, e).b : (\A i \in 1..Len(l) : x # NameOf(l[i])) => E(t, e).b[x] = E(s, e).b[x]
LEMMA GivesAll == ASSUME NEW set \in BOOLEAN, NEW e, NEW ctx, NEW env, env = IF set THEN NoEnv ELSE e, ctx.lex = e
                  PROVE  \A n \in Nat : \A l, s, it : AreParameters(l) /\ Len(l) = n /\ IsArgs(it) /\ IsState(s) /\ IsEnv(s, e)
                           /\ (\A i \in 1..n : NameOf(l[i]) \in DOMAIN E(s, e).b /\ E(s, e).b[NameOf(l[i])] = Fresh(set)) =>
                             LET r == IteratorBindingInitializationList(s, ctx, l, it, env) IN
                             Finishes_IteratorBindingInitializationList(s, ctx, l, it, env) /\ r.c = NormalCompletion(Empty) /\ Gave(s, r.s, e, l, it)
  <1> DEFINE P(n) == \A l, s, it : AreParameters(l) /\ Len(l) = n /\ IsArgs(it) /\ IsState(s) /\ IsEnv(s, e)
                       /\ (\A i \in 1..n : NameOf(l[i]) \in DOMAIN E(s, e).b /\ E(s, e).b[NameOf(l[i])] = Fresh(set)) =>
                         LET r == IteratorBindingInitializationList(s, ctx, l, it, env) IN
                         Finishes_IteratorBindingInitializationList(s, ctx, l, it, env) /\ r.c = NormalCompletion(Empty) /\ Gave(s, r.s, e, l, it)
             Good == {n \in Nat : P(n)}
  <1>1. 0 \in Good
    <2> SUFFICES ASSUME NEW l, NEW s, NEW it, AreParameters(l), Len(l) = 0, IsState(s), IsEnv(s, e)
                 PROVE  LET r == IteratorBindingInitializationList(s, ctx, l, it, env) IN
                        Finishes_IteratorBindingInitializationList(s, ctx, l, it, env) /\ r.c = NormalCompletion(Empty) /\ Gave(s, r.s, e, l, it) OBVIOUS
    <2> DEFINE r == IteratorBindingInitializationList(s, ctx, l, it, env)
    <2>1. l = <<>> BY Lengths DEF AreParameters
    <2>2. Finishes_IteratorBindingInitializationList(s, ctx, l, it, env) BY <2>1, IteratorBindingInitializationList_Finishes
    <2>3. r.s = s /\ r.c = NormalCompletion(Empty) BY <2>1, <2>2, IteratorBindingInitializationList_Is
    <2>4. s = [s EXCEPT !.envs = s.envs] /\ E(s, e) = [E(s, e) EXCEPT !.b = E(s, e).b] BY DEF IsState, IsEnv
    <2>5. Gave(s, s, e, l, it) BY <2>4 DEF Gave, Only
    <2> QED BY <2>2, <2>3, <2>5
  <1>2. ASSUME NEW n \in Good PROVE n + 1 \in Good
    <2> SUFFICES ASSUME NEW l, NEW s, NEW it, AreParameters(l), Len(l) = n + 1, IsArgs(it), IsState(s), IsEnv(s, e),
                        \A i \in 1..(n + 1) : NameOf(l[i]) \in DOMAIN E(s, e).b /\ E(s, e).b[NameOf(l[i])] = Fresh(set)
                 PROVE  LET r == IteratorBindingInitializationList(s, ctx, l, it, env) IN
                        Finishes_IteratorBindingInitializationList(s, ctx, l, it, env) /\ r.c = NormalCompletion(Empty) /\ Gave(s, r.s, e, l, it) OBVIOUS
    <2> DEFINE rest == Tail(l)
               a == IteratorBindingElement(s, ctx, l[1], it, env)
               r == IteratorBindingInitializationList(a.s, ctx, rest, Next(it), env)
               name == NameOf(l[1])
    <2>1. n \in Nat /\ l # <<>> /\ 1 \in 1..(n + 1) /\ Head(l) = l[1] /\ IsSeq(rest) /\ Len(rest) = n /\ \A i \in 1..n : rest[i] = l[i + 1] /\ i + 1 \in 1..(n + 1) /\ i + 1 # 1
      BY Lengths, Tails DEF AreParameters
    <2>2. /\ Finishes_IteratorBindingElement(s, ctx, l[1], it, env)
          /\ a.c = NormalCompletion(Empty) /\ a.it = Next(it) /\ Only(s, a.s, e) /\ E(a.s, e) = [E(s, e) EXCEPT !.b[name] = Filled(Given(it, 1))]
      BY <2>1, GivesOne DEF AreParameters
    <2> HIDE DEF a
    <2>3. IsState(a.s) /\ IsEnv(a.s, e) /\ DOMAIN E(a.s, e).b = DOMAIN E(s, e).b BY <2>2 DEF Only, IsEnv, IsLocal
    <2>4. AreParameters(rest) /\ (\A i \in 1..n : NameOf(rest[i]) # name) BY <2>1 DEF AreParameters
    <2>5. \A x \in DOMAIN E(s, e).b : E(a.s, e).b[x] = IF x = name THEN Filled(Given(it, 1)) ELSE E(s, e).b[x] BY <2>2 DEF IsEnv
    <2>6. \A i \in 1..n : NameOf(rest[i]) \in DOMAIN E(a.s, e).b /\ E(a.s, e).b[NameOf(rest[i])] = Fresh(set) BY <2>1, <2>3, <2>4, <2>5
    <2>7. IsArgs(Next(it)) /\ \A i \in Nat \ {0} : Given(Next(it), i) = Given(it, i + 1) BY NextIs
    <2>8. Finishes_IteratorBindingInitializationList(a.s, ctx, rest, Next(it), env) /\ r.c = NormalCompletion(Empty) /\ Gave(a.s, r.s, e, rest, Next(it))
      BY <2>1, <2>3, <2>4, <2>6, <2>7
    <2> HIDE DEF r
    <2>9. ~IsAbrupt(a) /\ ~IsSuspended(a) BY <2>2 DEF IsAbrupt, IsSuspended, NormalCompletion, Completion
    <2>10. Finishes_IteratorBindingListThen(ctx, rest, env, a) BY <2>2, <2>8, <2>9, IteratorBindingListThen_Finishes DEF Inner_Finishes_IteratorBindingInitializationList
    <2>11. IteratorBindingListThen(ctx, rest, env, a) = r BY <2>2, <2>9, <2>10, IteratorBindingListThen_Is DEF r, Inner_IteratorBindingInitializationList
    <2>12. Finishes_IteratorBindingInitializationList(s, ctx, l, it, env)
      BY <2>1, <2>2, <2>10, IteratorBindingInitializationList_Finishes DEF a, Inner_IteratorBindingElement, Inner_Finishes_IteratorBindingElement, Inner_Finishes_IteratorBindingListThen
    <2>13. IteratorBindingInitializationList(s, ctx, l, it, env) = r
      BY <2>1, <2>11, <2>12, IteratorBindingInitializationList_Is DEF a, Inner_IteratorBindingElement, Inner_IteratorBindingListThen
    <2>14. Gave(s, r.s, e, l, it)
      <3>1. Only(s, r.s, e) BY <2>2, <2>8, OnlyThen DEF Gave
      <3>2. E(r.s, e) = [E(s, e) EXCEPT !.b = E(r.s, e).b] /\ DOMAIN E(r.s, e).b = DOMAIN E(s, e).b BY <2>2, <2>3, <2>8 DEF Gave, IsEnv
      <3>3. ASSUME NEW i \in 1..Len(l) PROVE E(r.s, e).b[NameOf(l[i])] = Filled(Given(it, i))
        <4>1. CASE i = 1 BY <2>1, <2>3, <2>4, <2>5, <2>8, <4>1 DEF Gave
        <4>2. CASE i # 1
          <5>1. i - 1 \in 1..n /\ i - 1 \in Nat \ {0} /\ (i - 1) + 1 = i BY <2>1, <4>2
          <5>2. l[i] = rest[i - 1] /\ Given(Next(it), i - 1) = Given(it, i) BY <2>1, <2>7, <5>1
          <5> QED BY <2>1, <2>8, <5>1, <5>2 DEF Gave
        <4> QED BY <4>1, <4>2
      <3>4. ASSUME NEW x \in DOMAIN E(s, e).b, \A i \in 1..Len(l) : x # NameOf(l[i]) PROVE E(r.s, e).b[x] = E(s, e).b[x]
        BY <2>1, <2>3, <2>5, <2>8, <3>4 DEF Gave
      <3> QED BY <3>1, <3>2, <3>3, <3>4 DEF Gave
    <2> QED BY <2>8, <2>12, <2>13, <2>14
  <1>3. Good = Nat BY <1>1, <1>2, NatInduction
  <1> QED BY <1>3
LEMMA ParameterNames == ASSUME NEW l, AreParameters(l)
                        PROVE  BoundNamesList(l) = Names(l) /\ IsSeq(Names(l)) /\ Len(Names(l)) = Len(l) /\ Distinct(Names(l)) /\ \A i \in 1..Len(l) : Names(l)[i] = NameOf(l[i])
  <1> DEFINE q == [i \in DOMAIN List(l) |-> BoundNames(List(l)[i])]
  <1>1. Len(l) \in Nat /\ DOMAIN l = 1..Len(l) BY Lengths DEF AreParameters
  <1>2. List(l) = l
    <2>1. 0 \notin DOMAIN l BY <1>1
    <2> QED BY <2>1 DEF List, None
  <1>3. ASSUME NEW i \in 1..Len(l) PROVE Finishes_BoundNames(l[i]) /\ BoundNames(l[i]) = <<NameOf(l[i])>>
    <2> DEFINE b == l[i].BindingIdentifier
    <2>1. IsParameter(l[i]) BY <1>3 DEF AreParameters
    <2>2. Finishes_BoundNames(b) BY <2>1, BoundNames_Finishes DEF IsParameter, FunctionDeclarationTypes
    <2>3. BoundNames(b) = <<NameOf(l[i])>> BY <2>1, <2>2, BoundNames_Is DEF IsParameter, NameOf
    <2>4. Finishes_BoundNames(l[i]) BY <2>1, <2>2, BoundNames_Finishes DEF IsParameter, FunctionDeclarationTypes, Inner_Finishes_BoundNames
    <2> QED BY <2>1, <2>3, <2>4, BoundNames_Is DEF IsParameter, FunctionDeclarationTypes, Inner_BoundNames
  <1>4. IsSeq(Names(l)) /\ Len(Names(l)) = Len(l) /\ \A i \in 1..Len(l) : Names(l)[i] = NameOf(l[i])
    <2> DEFINE S == {NameOf(l[i]) : i \in 1..Len(l)}
    <2>1. Names(l) \in [1..Len(l) -> S] BY DEF Names
    <2>2. Names(l) \in Seq(S) /\ Len(Names(l)) = Len(l) BY <1>1, <2>1
    <2> QED BY <2>2 DEF Names, IsSeq
  <1>5. IsSeq(q) /\ Len(q) = Len(l) /\ \A i \in 1..Len(l) : q[i] = <<Names(l)[i]>>
    <2> DEFINE S == {BoundNames(l[i]) : i \in 1..Len(l)}
    <2>1. q \in [1..Len(l) -> S] BY <1>1, <1>2
    <2>2. q \in Seq(S) /\ Len(q) = Len(l) BY <1>1, <2>1
    <2>3. \A i \in 1..Len(l) : q[i] = BoundNames(l[i]) BY <1>1, <1>2
    <2> QED BY <1>3, <1>4, <2>2, <2>3 DEF IsSeq
  <1>6. FoldLeftSeq(q) = Names(l) BY <1>4, <1>5, FoldOnes
  <1>7. Finishes_BoundNamesList(l) BY <1>1, <1>2, <1>3, BoundNamesList_Finishes DEF Inner_Finishes_BoundNames
  <1>8. BoundNamesList(l) = FoldLeftSeq(q) BY <1>7, BoundNamesList_Is DEF Inner_BoundNames
  <1> QED BY <1>4, <1>6, <1>8 DEF Distinct, AreParameters

====
