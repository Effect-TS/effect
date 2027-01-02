---- MODULE Rules ----
\* What each kind of syntax does, in terms of its parts. All of it is proved from the
\* JavaScript spec. Proofs about functions use these, and not the spec itself.
EXTENDS Reading

Normal(r) == r.c.type = "normal"
Returned(s, v) == Abrupt(s, Completion("return", v, Empty))
LEMMA EndsNot == \A r : Normal(r) => ~IsAbrupt(r) /\ ~IsSuspended(r) BY DEF Normal, IsAbrupt, IsSuspended

\* Variables. An environment holds some, and the environment around it holds others.
IsLocal(s, e) == e \in 1..s.envs.size /\ IsDeclarativeKind(E(s, e).kind) /\ {"kind", "outer", "b"} \subseteq DOMAIN E(s, e)
Held(s, e, name, v) == IsLocal(s, e) /\ name \in DOMAIN E(s, e).b /\ E(s, e).b[name].init = TRUE /\ E(s, e).b[name].value = v /\ IsValue(v)
\* A module also holds what it imports from another.
Imported(s, e, name, v) ==
  /\ IsLocal(s, e) /\ E(s, e).kind = "module" /\ name \in DOMAIN E(s, e).b
  /\ LET from == E(s, e).b[name].value IN from.type = "import" /\ E(s, ModuleAt(s, from.module).env).kind = "module" /\ Held(s, ModuleAt(s, from.module).env, from.name, v)
\* Around all of them are the properties of the global object. Those here can never change, like undefined.
IsFixed(s, g, k, v) == HasOwn(s, g, k, v) /\ Own(s, g, k).writable = False /\ Own(s, g, k).configurable = False /\ IsValue(v)
Global(s, e, name, v) ==
  /\ e \in 1..s.envs.size /\ E(s, e).kind = "global" /\ {"kind", "declRec", "objRec"} \subseteq DOMAIN E(s, e) /\ {"kind", "withEnv", "obj"} \subseteq DOMAIN E(s, E(s, e).objRec) /\ IsLocal(s, E(s, e).declRec) /\ name \notin DOMAIN E(s, E(s, e).declRec).b
  /\ E(s, e).objRec \in 1..s.envs.size /\ E(s, E(s, e).objRec).kind = "object" /\ E(s, E(s, e).objRec).withEnv = FALSE /\ IsFixed(s, E(s, E(s, e).objRec).obj, Str(name), v)
\* M has the variables that can change while the code runs, each with its environment.
Here(M, s, e, name, v) ==
  \/ Held(s, e, name, v) /\ <<e, name>> \notin M
  \/ Imported(s, e, name, v) /\ <<e, name>> \notin M /\ <<ModuleAt(s, E(s, e).b[name].value.module).env, E(s, e).b[name].value.name>> \notin M
  \/ Global(s, e, name, v)
Outside(s, e, name) == IsLocal(s, e) /\ name \notin DOMAIN E(s, e).b
Var(M, s, e, name, v) == \E n, p : n \in Nat /\ p[0] = e /\ Here(M, s, p[n], name, v) /\ \A i \in 0..(n - 1) : Outside(s, p[i], name) /\ E(s, p[i]).outer = p[i + 1]
LEMMA VarHere == \A M, s, e, name, v : Here(M, s, e, name, v) => Var(M, s, e, name, v)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW e, NEW name, NEW v, Here(M, s, e, name, v) PROVE Var(M, s, e, name, v) OBVIOUS
  <1> DEFINE p == [i \in Nat |-> e]
  <1>1. 0 \in Nat /\ p[0] = e /\ \A i \in 0..(0 - 1) : FALSE OBVIOUS
  <1> QED BY <1>1 DEF Var
LEMMA VarAround == \A M, s, e, name, v : Outside(s, e, name) /\ Var(M, s, E(s, e).outer, name, v) => Var(M, s, e, name, v)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW e, NEW name, NEW v, Outside(s, e, name), Var(M, s, E(s, e).outer, name, v) PROVE Var(M, s, e, name, v) OBVIOUS
  <1>1. PICK n, p : /\ n \in Nat /\ p[0] = E(s, e).outer /\ Here(M, s, p[n], name, v)
                            /\ \A i \in 0..(n - 1) : Outside(s, p[i], name) /\ E(s, p[i]).outer = p[i + 1] BY DEF Var
  <1> DEFINE q == [i \in Nat |-> IF i = 0 THEN e ELSE p[i - 1]]
  <1>2. n + 1 \in Nat /\ q[0] = e /\ q[n + 1] = p[n]
    <2>1. n + 1 \in Nat /\ n + 1 # 0 /\ (n + 1) - 1 = n BY <1>1
    <2> QED BY <2>1
  <1>3. ASSUME NEW i \in 0..((n + 1) - 1) PROVE Outside(s, q[i], name) /\ E(s, q[i]).outer = q[i + 1]
    <2>1. CASE i = 0 BY <1>1, <2>1
    <2>2. CASE i # 0
      <3>0. i \in Nat /\ i + 1 \in Nat /\ i + 1 # 0 /\ (i + 1) - 1 = i /\ (i - 1) + 1 = i /\ i - 1 \in 0..(n - 1) BY <1>1, <2>2
      <3>1. i - 1 \in 0..(n - 1) /\ q[i] = p[i - 1] /\ q[i + 1] = p[(i - 1) + 1] BY <2>2, <3>0
      <3> QED BY <1>1, <3>1
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF q
  <1> QED BY <1>1, <1>2, <1>3 DEF Var
RefTo(e, name) == Reference(EnvBase(e), Str(name), TRUE, Empty)
\* Where a name is found, it refers to that place, and has its value there.
Refers(s, e, name, d, v) ==
  /\ d # 0 /\ E(s, d).kind # "object" /\ Finishes_GetIdentifierReference(s, e, name, TRUE) /\ GetIdentifierReference(s, e, name, TRUE) = Ok(s, RefTo(d, name))
  /\ Finishes_GetBindingValue(s, d, name, TRUE) /\ GetBindingValue(s, d, name, TRUE) = Ok(s, v)
LEMMA HeldRead == \A s, e, name, v : Held(s, e, name, v) => Refers(s, e, name, e, v)
  <1> SUFFICES ASSUME NEW s, NEW e, NEW name, NEW v, Held(s, e, name, v) PROVE Refers(s, e, name, e, v) OBVIOUS
  <1>1. v.type # "import" /\ e # 0 BY DEF Held, IsValue, IsLocal
  <1>2. Finishes_GetBindingValue(s, e, name, TRUE) BY <1>1, GetBindingValue_Finishes DEF Held, IsLocal, IsDeclarativeKind
  <1>3. GetBindingValue(s, e, name, TRUE) = Ok(s, v) BY <1>1, <1>2, GetBindingValue_Is DEF Held, IsLocal
  <1>4. Finishes_GetIdentifierReference(s, e, name, TRUE) BY <1>1, GetIdentifierReference_Finishes DEF Held, IsLocal
  <1>5. GetIdentifierReference(s, e, name, TRUE) = Ok(s, RefTo(e, name)) BY <1>1, <1>4, GetIdentifierReference_Is DEF Held, IsLocal, RefTo
  <1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Refers, Held, IsLocal, IsDeclarativeKind
LEMMA ImportedRead == \A s, e, name, v : Imported(s, e, name, v) => Refers(s, e, name, e, v)
  <1> SUFFICES ASSUME NEW s, NEW e, NEW name, NEW v, Imported(s, e, name, v) PROVE Refers(s, e, name, e, v) OBVIOUS
  <1> DEFINE from == E(s, e).b[name].value
             m == ModuleAt(s, from.module).env
  <1>1. Finishes_GetBindingValue(s, m, from.name, TRUE) /\ GetBindingValue(s, m, from.name, TRUE) = Ok(s, v) /\ m # 0 /\ e # 0 BY HeldRead DEF Refers, Imported, Held, IsLocal
  <1>2. Finishes_GetBindingValue(s, e, name, TRUE) BY <1>1, GetBindingValue_Finishes DEF Imported, Inner_Finishes_GetBindingValue
  <1>3. GetBindingValue(s, e, name, TRUE) = Ok(s, v) BY <1>1, <1>2, GetBindingValue_Is DEF Imported, Inner_GetBindingValue
  <1>4. Finishes_GetIdentifierReference(s, e, name, TRUE) BY <1>1, GetIdentifierReference_Finishes DEF Imported, IsLocal
  <1>5. GetIdentifierReference(s, e, name, TRUE) = Ok(s, RefTo(e, name)) BY <1>1, <1>4, GetIdentifierReference_Is DEF Imported, IsLocal, RefTo
  <1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Refers, Imported
\* e is the global environment, and a name that is no variable of it is a property of the object o.
AtGlobal(s, e, name, o) ==
  /\ e \in 1..s.envs.size /\ E(s, e).kind = "global" /\ {"kind", "declRec", "objRec"} \subseteq DOMAIN E(s, e) /\ {"kind", "withEnv", "obj"} \subseteq DOMAIN E(s, E(s, e).objRec) /\ IsLocal(s, E(s, e).declRec) /\ name \notin DOMAIN E(s, E(s, e).declRec).b
  /\ E(s, e).objRec \in 1..s.envs.size /\ E(s, E(s, e).objRec).kind = "object" /\ E(s, E(s, e).objRec).withEnv = FALSE /\ E(s, E(s, e).objRec).obj = o
LEMMA PropertyRead == \A s, e, name, v, w : AtGlobal(s, e, name, w) /\ HasOwn(s, w, Str(name), v) /\ IsValue(v) => Refers(s, e, name, e, v)
  <1> SUFFICES ASSUME NEW s, NEW e, NEW name, NEW v, NEW w, AtGlobal(s, e, name, w), HasOwn(s, w, Str(name), v), IsValue(v) PROVE Refers(s, e, name, e, v) OBVIOUS
  <1> DEFINE d == E(s, e).declRec
             o == E(s, e).objRec
             g == E(s, o).obj
             k == Str(name)
  <1>1. e # 0 /\ E(s, e).kind = "global" /\ name \notin DOMAIN E(s, d).b /\ E(s, o).kind = "object" /\ E(s, o).withEnv = FALSE /\ HasOwn(s, g, k, v) /\ IsValue(v) BY DEF AtGlobal
  <1> HIDE DEF d, o, g, k
  <1>2. Finishes_HasProperty(s, g, k) /\ HasProperty(s, g, k) = Ok(s, True)
    <2>1. Inner_Finishes_GetOwnProperty(s, g, k) /\ Inner_GetOwnProperty(s, g, k) = Ok(s, Own(s, g, k)) /\ Own(s, g, k) # Absent BY <1>1, OwnGot DEF HasOwn, IsPlainObject, Stores, Own
    <2>2. Finishes_OrdinaryHasProperty(s, g, k) BY <2>1, OkIs, OrdinaryHasProperty_Finishes
    <2>3. OrdinaryHasProperty(s, g, k) = Ok(s, True) BY <2>1, <2>2, OkIs, OrdinaryHasProperty_Is
    <2>4. Finishes_HasProperty(s, g, k) BY <1>1, <2>2, HasProperty_Finishes DEF HasOwn, IsPlainObject, Stores, Inner_Finishes_OrdinaryHasProperty
    <2> QED BY <1>1, <2>3, <2>4, HasProperty_Is DEF HasOwn, IsPlainObject, Stores, Inner_OrdinaryHasProperty
  <1>3. Finishes_HasBinding(s, o, name) /\ HasBinding(s, o, name) = Ok(s, True)
    <2>1. Finishes_HasBinding(s, o, name) BY <1>1, <1>2, OkIs, HasBinding_Finishes DEF k, g, IsDeclarativeKind, Inner_Finishes_HasProperty
    <2> QED BY <1>1, <1>2, <2>1, OkIs, HasBinding_Is DEF k, g, IsDeclarativeKind, Inner_HasProperty
  <1>4. Finishes_HasBinding(s, e, name) /\ HasBinding(s, e, name) = Ok(s, True)
    <2>1. Finishes_HasBinding(s, e, name) BY <1>1, <1>3, HasBinding_Finishes DEF o, d, IsDeclarativeKind, Inner_Finishes_HasBinding
    <2> QED BY <1>1, <1>3, <2>1, HasBinding_Is DEF o, d, IsDeclarativeKind, Inner_HasBinding
  <1>5. Finishes_GetIdentifierReference(s, e, name, TRUE) /\ GetIdentifierReference(s, e, name, TRUE) = Ok(s, RefTo(e, name))
    <2>1. Finishes_GetIdentifierReference(s, e, name, TRUE) BY <1>1, <1>4, OkIs, GetIdentifierReference_Finishes DEF IsDeclarativeKind, Inner_HasBinding, Inner_Finishes_HasBinding
    <2> QED BY <1>1, <1>4, <2>1, OkIs, GetIdentifierReference_Is DEF IsDeclarativeKind, RefTo, Inner_HasBinding
  <1>6. Finishes_GetV(s, g, k, g) /\ GetV(s, g, k, g) = Ok(s, v) BY <1>1, ReadsHere, ReadsIs
  <1>7. Finishes_GetBindingValue(s, o, name, TRUE) /\ GetBindingValue(s, o, name, TRUE) = Ok(s, v)
    <2>1. Finishes_Get(s, g, k) /\ Get(s, g, k) = Ok(s, v)
      <3>1. Finishes_Get(s, g, k) BY <1>6, Get_Finishes DEF Inner_Finishes_GetV
      <3> QED BY <1>6, <3>1, Get_Is DEF Inner_GetV
    <2>2. Finishes_GetBindingValue(s, o, name, TRUE) BY <1>1, <1>2, <2>1, OkIs, GetBindingValue_Finishes DEF k, g, IsDeclarativeKind, True, False, Inner_HasProperty, Inner_Finishes_HasProperty, Inner_Finishes_Get
    <2> QED BY <1>1, <1>2, <2>1, <2>2, OkIs, GetBindingValue_Is DEF k, g, IsDeclarativeKind, True, False, Inner_HasProperty, Inner_Get
  <1>8. Finishes_GetBindingValue(s, e, name, TRUE) /\ GetBindingValue(s, e, name, TRUE) = Ok(s, v)
    <2>1. Finishes_GetBindingValue(s, e, name, TRUE) BY <1>1, <1>7, GetBindingValue_Finishes DEF o, d, IsDeclarativeKind, Inner_Finishes_GetBindingValue
    <2> QED BY <1>1, <1>7, <2>1, GetBindingValue_Is DEF o, d, IsDeclarativeKind, Inner_GetBindingValue
  <1> QED BY <1>1, <1>5, <1>8 DEF Refers
LEMMA GlobalRead == \A s, e, name, v : Global(s, e, name, v) => Refers(s, e, name, e, v) BY PropertyRead DEF Global, AtGlobal, IsFixed
\* A name that the environments on the way do not have is found where the way ends.
LEMMA FoundAt == ASSUME NEW s, NEW e, NEW name, NEW n \in Nat, NEW p, NEW r, p[0] = e, \A i \in 0..(n - 1) : Outside(s, p[i], name) /\ E(s, p[i]).outer = p[i + 1],
                        Finishes_GetIdentifierReference(s, p[n], name, TRUE), GetIdentifierReference(s, p[n], name, TRUE) = r
                 PROVE  Finishes_GetIdentifierReference(s, e, name, TRUE) /\ GetIdentifierReference(s, e, name, TRUE) = r
  <1> DEFINE Found(i) == Finishes_GetIdentifierReference(s, p[i], name, TRUE) /\ GetIdentifierReference(s, p[i], name, TRUE) = r
             Good == {k \in Nat : k <= n => Found(n - k)}
  <1>2. 0 \in Good
    <2>1. n - 0 = n /\ 0 \in Nat OBVIOUS
    <2> QED BY <2>1
  <1>3. ASSUME NEW k \in Good PROVE k + 1 \in Good
    <2> SUFFICES ASSUME k + 1 <= n PROVE Found(n - (k + 1)) OBVIOUS
    <2> DEFINE i == n - (k + 1)
    <2>0. k \in Nat OBVIOUS
    <2>1. i \in 0..(n - 1) /\ i + 1 = n - k /\ k <= n BY <2>0
    <2>2. Outside(s, p[i], name) /\ E(s, p[i]).outer = p[i + 1] /\ Found(i + 1) BY <2>1
    <2> QED BY <2>2, GetIdentifierReference_Finishes, GetIdentifierReference_Is DEF Outside, IsLocal, Inner_GetIdentifierReference, Inner_Finishes_GetIdentifierReference
  <1>4. Good = Nat BY <1>2, <1>3, NatInduction
  <1>5. Found(0)
    <2>1. n \in Good /\ n <= n /\ n - n = 0 BY <1>4
    <2> QED BY <2>1
  <1> QED BY <1>5
THEOREM VarFound == ASSUME NEW M, NEW s, NEW e, NEW name, NEW v, Var(M, s, e, name, v) PROVE IsValue(v) /\ \E d : Refers(s, e, name, d, v)
  <1>1. PICK n, p : n \in Nat /\ p[0] = e /\ Here(M, s, p[n], name, v) /\ \A i \in 0..(n - 1) : Outside(s, p[i], name) /\ E(s, p[i]).outer = p[i + 1] BY DEF Var
  <1>2. Refers(s, p[n], name, p[n], v) /\ IsValue(v) BY <1>1, HeldRead, ImportedRead, GlobalRead DEF Here, Held, Imported, Global, IsFixed
  <1>3. Finishes_GetIdentifierReference(s, e, name, TRUE) /\ GetIdentifierReference(s, e, name, TRUE) = Ok(s, RefTo(p[n], name)) BY <1>1, <1>2, FoundAt DEF Refers
  <1> QED BY <1>2, <1>3 DEF Refers
\* An expression refers to something, or gives a value. Its value is then read from there.
LEMMA PlainIs == \A s, v : IsValue(v) => Finishes_GetValue(s, v) /\ GetValue(s, v) = Ok(s, v)
  <1> SUFFICES ASSUME NEW s, NEW v, IsValue(v) PROVE Finishes_GetValue(s, v) /\ GetValue(s, v) = Ok(s, v) OBVIOUS
  <1>1. v.type # "reference" BY DEF IsValue
  <1>2. Finishes_GetValue(s, v) BY <1>1, GetValue_Finishes
  <1> QED BY <1>1, <1>2, GetValue_Is
LEMMA ResolvesTo == \A s, ctx, name, r : Finishes_GetIdentifierReference(s, ctx.lex, name, TRUE) /\ GetIdentifierReference(s, ctx.lex, name, TRUE) = r =>
                      Finishes_ResolveBinding(s, ctx, name, TRUE) /\ ResolveBinding(s, ctx, name, TRUE) = r
  BY ResolveBinding_Finishes, ResolveBinding_Is DEF Inner_GetIdentifierReference, Inner_Finishes_GetIdentifierReference
LEMMA RefersResolves == \A s, ctx, name, d, v : Refers(s, ctx.lex, name, d, v) => Finishes_ResolveBinding(s, ctx, name, TRUE) /\ ResolveBinding(s, ctx, name, TRUE) = Ok(s, RefTo(d, name))
  BY ResolvesTo DEF Refers
LEMMA RefersValue == \A s, e, name, d, v : Refers(s, e, name, d, v) => Finishes_GetValue(s, RefTo(d, name)) /\ GetValue(s, RefTo(d, name)) = Ok(s, v)
  <1> SUFFICES ASSUME NEW s, NEW e, NEW name, NEW d, NEW v, Refers(s, e, name, d, v) PROVE Finishes_GetValue(s, RefTo(d, name)) /\ GetValue(s, RefTo(d, name)) = Ok(s, v) OBVIOUS
  <1> DEFINE ref == RefTo(d, name)
  <1>1. /\ ref.type = "reference" /\ ref.name.value = name /\ ref.strict = TRUE /\ ref.base.env = d
        /\ ~IsUnresolvableReference(ref) /\ ~IsPropertyReference(ref) BY DEF RefTo, Reference, EnvBase, Str, IsUnresolvableReference, IsPropertyReference
  <1>2. Finishes_GetValue(s, ref) BY <1>1, GetValue_Finishes DEF Refers, Inner_Finishes_GetBindingValue
  <1> QED BY <1>1, <1>2, GetValue_Is DEF Refers, Inner_GetBindingValue
\* this. A function has its own, if it is not an arrow function. Blocks and arrow functions
\* have that of the environment around them.
OwnThis(s, e, v) == IsLocal(s, e) /\ {"this", "thisStatus"} \subseteq DOMAIN E(s, e) /\ E(s, e).kind = "function" /\ E(s, e).thisStatus = "initialized" /\ E(s, e).this = v /\ IsValue(v)
NoThis(s, e) == IsLocal(s, e) /\ (E(s, e).kind \in {"declarative", "catch"} \/ (E(s, e).kind = "function" /\ "thisStatus" \in DOMAIN E(s, e) /\ E(s, e).thisStatus = "lexical"))
This(s, e, v) == \E n, p : n \in Nat /\ p[0] = e /\ OwnThis(s, p[n], v) /\ \A i \in 0..(n - 1) : NoThis(s, p[i]) /\ E(s, p[i]).outer = p[i + 1]
LEMMA ThisHere == \A s, e, v : OwnThis(s, e, v) => This(s, e, v)
  <1> SUFFICES ASSUME NEW s, NEW e, NEW v, OwnThis(s, e, v) PROVE This(s, e, v) OBVIOUS
  <1> DEFINE p == [i \in Nat |-> e]
  <1>1. 0 \in Nat /\ p[0] = e /\ \A i \in 0..(0 - 1) : FALSE OBVIOUS
  <1> QED BY <1>1 DEF This
LEMMA ThisAround == \A s, e, v : NoThis(s, e) /\ This(s, E(s, e).outer, v) => This(s, e, v)
  <1> SUFFICES ASSUME NEW s, NEW e, NEW v, NoThis(s, e), This(s, E(s, e).outer, v) PROVE This(s, e, v) OBVIOUS
  <1>1. PICK n, p : n \in Nat /\ p[0] = E(s, e).outer /\ OwnThis(s, p[n], v) /\ \A i \in 0..(n - 1) : NoThis(s, p[i]) /\ E(s, p[i]).outer = p[i + 1] BY DEF This
  <1> DEFINE q == [i \in Nat |-> IF i = 0 THEN e ELSE p[i - 1]]
  <1>2. n + 1 \in Nat /\ q[0] = e /\ q[n + 1] = p[n]
    <2>1. n + 1 \in Nat /\ n + 1 # 0 /\ (n + 1) - 1 = n BY <1>1
    <2> QED BY <2>1
  <1>3. ASSUME NEW i \in 0..((n + 1) - 1) PROVE NoThis(s, q[i]) /\ E(s, q[i]).outer = q[i + 1]
    <2>1. CASE i = 0 BY <1>1, <2>1
    <2>2. CASE i # 0
      <3>0. i \in Nat /\ i + 1 \in Nat /\ i + 1 # 0 /\ (i + 1) - 1 = i /\ (i - 1) + 1 = i /\ i - 1 \in 0..(n - 1) BY <1>1, <2>2
      <3>1. i - 1 \in 0..(n - 1) /\ q[i] = p[i - 1] /\ q[i + 1] = p[(i - 1) + 1] BY <2>2, <3>0
      <3> QED BY <1>1, <3>1
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF q
  <1> QED BY <1>1, <1>2, <1>3 DEF This
LEMMA ThisFound == ASSUME NEW s, NEW e, NEW v, This(s, e, v)
                   PROVE  Finishes_GetThisEnvironment(s, e) /\ GetThisBinding(s, GetThisEnvironment(s, e)) = Ok(s, v)
  <1>1. PICK n, p : n \in Nat /\ p[0] = e /\ OwnThis(s, p[n], v) /\ \A i \in 0..(n - 1) : NoThis(s, p[i]) /\ E(s, p[i]).outer = p[i + 1] BY DEF This
  <1> DEFINE Found(i) == Finishes_GetThisEnvironment(s, p[i]) /\ GetThisEnvironment(s, p[i]) = p[n]
             Good == {k \in Nat : k <= n => Found(n - k)}
  <1>2. 0 \in Good
    <2>1. HasThisBinding(s, p[n]) BY <1>1 DEF OwnThis, HasThisBinding
    <2>2. Found(n) BY <2>1, GetThisEnvironment_Finishes, GetThisEnvironment_Is
    <2> QED BY <1>1, <2>2
  <1>3. ASSUME NEW k \in Good PROVE k + 1 \in Good
    <2> SUFFICES ASSUME k + 1 <= n PROVE Found(n - (k + 1)) OBVIOUS
    <2> DEFINE i == n - (k + 1)
    <2>0. k \in Nat /\ n \in Nat BY <1>1
    <2>1. i \in 0..(n - 1) /\ i + 1 = n - k /\ k <= n BY <2>0
    <2>2. NoThis(s, p[i]) /\ E(s, p[i]).outer = p[i + 1] /\ Found(i + 1) BY <1>1, <2>1
    <2>3. ~HasThisBinding(s, p[i]) BY <2>2 DEF NoThis, HasThisBinding
    <2> HIDE DEF i
    <2>4. Finishes_GetThisEnvironment(s, p[i]) BY <2>2, <2>3, GetThisEnvironment_Finishes DEF Inner_Finishes_GetThisEnvironment
    <2>5. GetThisEnvironment(s, p[i]) = p[n] BY <2>2, <2>3, <2>4, GetThisEnvironment_Is DEF Inner_GetThisEnvironment
    <2> QED BY <2>4, <2>5 DEF i
  <1>4. Good = Nat BY <1>2, <1>3, NatInduction
  <1>5. Found(0)
    <2>1. n \in Good /\ n <= n /\ n - n = 0 BY <1>1, <1>4
    <2> QED BY <2>1
  <1>6. GetThisBinding(s, p[n]) = Ok(s, v) BY <1>1 DEF OwnThis, GetThisBinding
  <1> QED BY <1>1, <1>5, <1>6

\* x.name, as what is read or written.
FieldOf(v, name) == Reference(v, Str(name), TRUE, Empty)
\* x.name = y, where x has the field.
\* Statements.
THEOREM IfIs == \A s, ctx, n :
     LET x == EvaluateValue(s, ctx, n.Expression) IN
     n.type = "IfStatement" /\ Finishes_EvaluateValue(s, ctx, n.Expression) /\ Normal(x) =>
       /\ ToBooleanValue(Val(x)) = TRUE /\ Finishes_EvaluateStatement(x.s, ctx, n.Statement_a) =>
            Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = UpdateEmptyThen(Undefined, EvaluateStatement(x.s, ctx, n.Statement_a))
       /\ ToBooleanValue(Val(x)) = FALSE /\ n.Statement_b = None => Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = Ok(x.s, Undefined)
       /\ ToBooleanValue(Val(x)) = FALSE /\ n.Statement_b # None /\ Finishes_EvaluateStatement(x.s, ctx, n.Statement_b) =>
            Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = UpdateEmptyThen(Undefined, EvaluateStatement(x.s, ctx, n.Statement_b))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW x, x = EvaluateValue(s, ctx, n.Expression), n.type = "IfStatement", Finishes_EvaluateValue(s, ctx, n.Expression), Normal(x),
                      \/ (ToBooleanValue(Val(x)) = TRUE /\ Finishes_EvaluateStatement(x.s, ctx, n.Statement_a))
                      \/ (ToBooleanValue(Val(x)) = FALSE /\ n.Statement_b = None)
                      \/ (ToBooleanValue(Val(x)) = FALSE /\ n.Statement_b # None /\ Finishes_EvaluateStatement(x.s, ctx, n.Statement_b))
               PROVE  /\ Finishes_EvaluateStatement(s, ctx, n)
                      /\ EvaluateStatement(s, ctx, n) = IF ToBooleanValue(Val(x)) THEN UpdateEmptyThen(Undefined, EvaluateStatement(x.s, ctx, n.Statement_a))
                                                         ELSE IF n.Statement_b # None THEN UpdateEmptyThen(Undefined, EvaluateStatement(x.s, ctx, n.Statement_b)) ELSE Ok(x.s, Undefined) OBVIOUS
  <1>1. Finishes_IfThen(ctx, n, x) BY EndsNot, IfThen_Finishes DEF Has, Inner_Finishes_EvaluateStatement
  <1>2. Finishes_EvaluateStatement(s, ctx, n) BY <1>1, EvaluateStatement_Finishes DEF Inner_EvaluateValue, Inner_Finishes_EvaluateValue, Inner_Finishes_IfThen, LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes
  <1>3. EvaluateStatement(s, ctx, n) = IfThen(ctx, n, x) BY <1>2, EvaluateStatement_Is DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_IfThen, Inner_EvaluateValue
  <1> QED BY <1>1, <1>2, <1>3, EndsNot, IfThen_Is DEF Has, Inner_EvaluateStatement
THEOREM ExpressionIs == \A s, ctx, n : n.type = "ExpressionStatement" /\ Finishes_EvaluateValue(s, ctx, n.Expression) =>
                          Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = EvaluateValue(s, ctx, n.Expression)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, n.type = "ExpressionStatement", Finishes_EvaluateValue(s, ctx, n.Expression)
               PROVE Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = EvaluateValue(s, ctx, n.Expression) OBVIOUS
  <1>1. Finishes_EvaluateStatement(s, ctx, n) BY EvaluateStatement_Finishes DEF Inner_Finishes_EvaluateValue, LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes
  <1> QED BY <1>1, EvaluateStatement_Is DEF Inner_EvaluateValue
\* What a call returns is awaited in an async generator, of which Effect has none.
IsPlain(s, ctx) == FunctionKindOf(s, ctx) # "asyncGenerator"
THEOREM ReturnIs == \A s, ctx, n :
     LET x == EvaluateValue(s, ctx, n.Expression) IN
     n.type = "ReturnStatement" /\ n.Expression # None /\ Finishes_EvaluateValue(s, ctx, n.Expression) /\ Normal(x) /\ IsPlain(x.s, ctx) =>
       Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = Returned(x.s, Val(x))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW x, x = EvaluateValue(s, ctx, n.Expression), n.type = "ReturnStatement", n.Expression # None,
                      Finishes_EvaluateValue(s, ctx, n.Expression), Normal(x), IsPlain(x.s, ctx)
               PROVE  Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = Returned(x.s, Val(x)) OBVIOUS
  <1>1. Finishes_EvaluateStatement(s, ctx, n) BY EvaluateStatement_Finishes DEF Inner_Finishes_EvaluateValue, LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes
  <1>2. ReturnThen(ctx, x) = Returned(x.s, Val(x)) BY EndsNot DEF ReturnThen, ReturnValueThen, IsPlain, Returned
  <1>3. n.type \notin LexicalDeclarationTypes /\ n.type \notin FunctionDeclarationTypes /\ n.type \notin BreakableStatementTypes
    BY DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes
  <1> QED BY <1>1, <1>2, <1>3, EvaluateStatement_Is DEF Inner_EvaluateValue, Has
\* Statements one after another. When one does not end normally, the rest do not run.
THEOREM ListIs == \A s, ctx, list, last :
     LET x == EvaluateStatement(s, ctx, Head(list))
         next == IF Val(x) = Empty THEN last ELSE Val(x) IN
     list # <<>> /\ Finishes_EvaluateStatement(s, ctx, Head(list)) /\ ~IsSuspended(x) /\ (Normal(x) => Finishes_StatementListFrom(x.s, ctx, Tail(list), next)) =>
       /\ Finishes_StatementListFrom(s, ctx, list, last)
       /\ StatementListFrom(s, ctx, list, last) = IF Normal(x) THEN StatementListFrom(x.s, ctx, Tail(list), next) ELSE Abrupt(x.s, UpdateEmpty(x.c, last))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW list, NEW last, list # <<>>, NEW x, x = EvaluateStatement(s, ctx, Head(list)), Finishes_EvaluateStatement(s, ctx, Head(list)),
                      NEW next, next = (IF Val(x) = Empty THEN last ELSE Val(x)), ~IsSuspended(x), Normal(x) => Finishes_StatementListFrom(x.s, ctx, Tail(list), next)
               PROVE  /\ Finishes_StatementListFrom(s, ctx, list, last)
                      /\ StatementListFrom(s, ctx, list, last) = IF Normal(x) THEN StatementListFrom(x.s, ctx, Tail(list), next) ELSE Abrupt(x.s, UpdateEmpty(x.c, last)) OBVIOUS
  <1>1. Normal(x) <=> ~IsAbrupt(x) BY DEF Normal, IsAbrupt
  <1>2. Finishes_StatementThen(ctx, Tail(list), last, x) BY <1>1, StatementThen_Finishes DEF Inner_Finishes_StatementListFrom
  <1>3. Finishes_StatementListFrom(s, ctx, list, last) BY <1>2, StatementListFrom_Finishes DEF Inner_Finishes_EvaluateStatement, Inner_EvaluateStatement, Inner_Finishes_StatementThen
  <1>4. StatementListFrom(s, ctx, list, last) = StatementThen(ctx, Tail(list), last, x) BY <1>3, StatementListFrom_Is DEF Inner_EvaluateStatement, Inner_StatementThen
  <1> QED BY <1>1, <1>2, <1>3, <1>4, StatementThen_Is DEF Inner_StatementListFrom
====
