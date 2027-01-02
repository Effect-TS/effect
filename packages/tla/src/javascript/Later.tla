---- MODULE Later ----
\* What stays as it is while code runs.
EXTENDS Calls

\* A function the language has, like Array.prototype.pop.
IsBuiltin(s, f, id) == IsIn(s, f) /\ O(s, f).class = "builtin" /\ O(s, f).slots.id = id /\ O(s, f).slots.realm = s.realmId
\* The variables of an environment stay, but for those in M. New ones are not added.
SameVars(M, s, t, i) ==
  LET a == E(s, i)
      b == E(t, i) IN
  b = a \/ /\ \E x : <<i, x>> \in M
           /\ DOMAIN b = DOMAIN a /\ (\A k \in DOMAIN a : k # "b" => b[k] = a[k])
           /\ DOMAIN b.b = DOMAIN a.b /\ \A x \in DOMAIN a.b : <<i, x>> \notin M => b.b[x] = a.b[x]
\* Code went from s to t. Objects can have changed, but no function has other code, and what can
\* never change has not.
Later(M, s, t) ==
  /\ IsState(t) /\ s.objs.size <= t.objs.size /\ s.envs.size <= t.envs.size
  /\ t = [s EXCEPT !.objs = t.objs, !.envs = t.envs, !.envsHeld = t.envsHeld]
  /\ (\A i \in 1..s.envs.size : SameVars(M, s, t, i))
  /\ (\A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(t, f, params, body, env))
  /\ (\A f, id : IsBuiltin(s, f, id) => IsBuiltin(t, f, id))
  /\ (\A g, k, v : IsFixed(s, g, k, v) => IsFixed(t, g, k, v))
LEMMA Sizes == \A s : IsState(s) => s.envs.size \in Nat /\ s.objs.size \in Nat BY DEF IsState, IsHeap
LEMMA SameVarsSelf == \A M, s, i : SameVars(M, s, s, i) BY DEF SameVars
LEMMA SameVarsThen == \A M, s, t, u, i : SameVars(M, s, t, i) /\ SameVars(M, t, u, i) => SameVars(M, s, u, i) BY DEF SameVars
LEMMA SameVarsMore == \A M, N, s, t, i : (\A x : x \in M => x \in N) /\ SameVars(M, s, t, i) => SameVars(N, s, t, i) BY DEF SameVars
LEMMA LaterSelf == \A M, s : IsState(s) => Later(M, s, s)
  <1> SUFFICES ASSUME NEW M, NEW s, IsState(s) PROVE Later(M, s, s) OBVIOUS
  <1>1. s = [s EXCEPT !.objs = s.objs, !.envs = s.envs, !.envsHeld = s.envsHeld] BY DEF IsState
  <1> QED BY <1>1, Sizes, SameVarsSelf DEF Later
LEMMA LaterMore == \A M, s, t : Later({}, s, t) => Later(M, s, t)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, Later({}, s, t) PROVE Later(M, s, t) OBVIOUS
  <1>1. ASSUME NEW i \in 1..s.envs.size PROVE SameVars(M, s, t, i) BY SameVarsMore DEF Later
  <1> QED BY <1>1 DEF Later
\* A variable that does not change is found as before, wherever only variables of M have changed.
LEMMA LaterThen == \A M, s, t, u : IsState(s) /\ Later(M, s, t) /\ Later(M, t, u) => Later(M, s, u)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW u, IsState(s), Later(M, s, t), Later(M, t, u) PROVE Later(M, s, u) OBVIOUS
  <1>1. IsState(t) /\ IsState(u) BY DEF Later
  <1>2. s.envs.size \in Nat /\ t.envs.size \in Nat /\ u.envs.size \in Nat /\ s.objs.size \in Nat /\ t.objs.size \in Nat /\ u.objs.size \in Nat BY <1>1, Sizes
  <1>3. s.objs.size <= u.objs.size /\ s.envs.size <= u.envs.size BY <1>2 DEF Later
  <1>4. u = [s EXCEPT !.objs = u.objs, !.envs = u.envs, !.envsHeld = u.envsHeld]
    <2>1. PICK a, b, c : t = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c] BY DEF Later
    <2>2. PICK a, b, c : u = [t EXCEPT !.objs = a, !.envs = b, !.envsHeld = c] BY DEF Later
    <2> QED BY <2>1, <2>2 DEF IsState
  <1>5. ASSUME NEW i \in 1..s.envs.size PROVE SameVars(M, s, u, i)
    <2>1. i \in 1..t.envs.size BY <1>2 DEF Later
    <2>2. SameVars(M, s, t, i) /\ SameVars(M, t, u, i) BY <2>1 DEF Later
    <2> QED BY <2>2, SameVarsThen
  <1>6. \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(u, f, params, body, env) BY DEF Later
  <1>7. \A f, id : IsBuiltin(s, f, id) => IsBuiltin(u, f, id) BY DEF Later
  <1>8. \A g, k, v : IsFixed(s, g, k, v) => IsFixed(u, g, k, v) BY DEF Later
  <1> QED BY <1>1, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Later
LEMMA SameFields == \A M, s, t, i, k : SameVars(M, s, t, i) /\ k \in DOMAIN E(s, i) /\ k # "b" => k \in DOMAIN E(t, i) /\ E(t, i)[k] = E(s, i)[k] BY DEF SameVars
LEMMA SameNames == \A M, s, t, i : SameVars(M, s, t, i) => DOMAIN E(t, i).b = DOMAIN E(s, i).b /\ DOMAIN E(t, i) = DOMAIN E(s, i) /\ \A x \in DOMAIN E(s, i).b : <<i, x>> \notin M => E(t, i).b[x] = E(s, i).b[x] BY DEF SameVars
LEMMA LocalSame == \A M, s, t, i : SameVars(M, s, t, i) /\ s.envs.size \in Nat /\ t.envs.size \in Nat /\ s.envs.size <= t.envs.size /\ IsLocal(s, i) =>
                     IsLocal(t, i) /\ E(t, i).kind = E(s, i).kind /\ E(t, i).outer = E(s, i).outer
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW i, SameVars(M, s, t, i), s.envs.size \in Nat, t.envs.size \in Nat, s.envs.size <= t.envs.size, IsLocal(s, i)
               PROVE  IsLocal(t, i) /\ E(t, i).kind = E(s, i).kind /\ E(t, i).outer = E(s, i).outer OBVIOUS
  <1>1. "kind" \in DOMAIN E(s, i) /\ "outer" \in DOMAIN E(s, i) /\ i \in 1..t.envs.size BY DEF IsLocal
  <1>2. E(t, i).kind = E(s, i).kind /\ E(t, i).outer = E(s, i).outer BY <1>1, SameFields
  <1>3. DOMAIN E(t, i) = DOMAIN E(s, i) BY SameNames
  <1> QED BY <1>1, <1>2, <1>3 DEF IsLocal
LEMMA HeldStays == \A M, s, t, e, name, v : SameVars(M, s, t, e) /\ s.envs.size \in Nat /\ t.envs.size \in Nat /\ s.envs.size <= t.envs.size /\ Held(s, e, name, v) /\ <<e, name>> \notin M => Held(t, e, name, v)
  BY DEF Held, IsLocal, SameVars
LEMMA VarSame == ASSUME NEW M, NEW s, NEW t, NEW e, NEW name, NEW v, IsState(s), IsState(t), s.envs.size <= t.envs.size, \A i \in 1..s.envs.size : SameVars(M, s, t, i), t.modules = s.modules,
                        \A g, k, x : IsFixed(s, g, k, x) => IsFixed(t, g, k, x), Var(M, s, e, name, v)
                 PROVE  Var(M, t, e, name, v)
  <1>1. s.envs.size \in Nat /\ t.envs.size \in Nat BY Sizes
  <1>2. \A d, n, x : Held(s, d, n, x) /\ <<d, n>> \notin M => Held(t, d, n, x)
    <2>1. \A d, n, x : Held(s, d, n, x) => SameVars(M, s, t, d) BY DEF Held, IsLocal
    <2> QED BY <1>1, <2>1, HeldStays
  <1>3. \A m : ModuleAt(t, m) = ModuleAt(s, m) BY DEF ModuleAt
  <1>4. ASSUME NEW d, NEW n, NEW x, Here(M, s, d, n, x) PROVE Here(M, t, d, n, x)
    <2>1. CASE Held(s, d, n, x) /\ <<d, n>> \notin M BY <1>2, <2>1 DEF Here
    <2>2. CASE Imported(s, d, n, x) /\ <<d, n>> \notin M /\ <<ModuleAt(s, E(s, d).b[n].value.module).env, E(s, d).b[n].value.name>> \notin M
      <3>1. d \in 1..s.envs.size /\ n \in DOMAIN E(s, d).b /\ IsLocal(s, d) BY <2>2 DEF Imported, IsLocal
      <3>2. SameVars(M, s, t, d) /\ d \in 1..t.envs.size BY <1>1, <3>1
      <3>3. E(t, d).b[n] = E(s, d).b[n] /\ E(t, d).kind = E(s, d).kind /\ n \in DOMAIN E(t, d).b /\ IsLocal(t, d) BY <1>1, <2>2, <3>1, <3>2, SameNames, LocalSame
      <3>4. PICK m : m = ModuleAt(s, E(s, d).b[n].value.module).env /\ IsLocal(s, m) BY <2>2 DEF Imported, Held
      <3>5. E(t, m).kind = E(s, m).kind
        <4>1. SameVars(M, s, t, m) BY <3>4 DEF IsLocal
        <4> QED BY <1>1, <3>4, <4>1, LocalSame
      <3> QED BY <1>2, <1>3, <2>2, <3>1, <3>2, <3>3, <3>4, <3>5 DEF Here, Imported
    <2>3. CASE Global(s, d, n, x)
      <3>1. d \in 1..s.envs.size /\ E(s, d).declRec \in 1..s.envs.size /\ E(s, d).objRec \in 1..s.envs.size BY <2>3 DEF Global, IsLocal
      <3>2. SameVars(M, s, t, d) /\ SameVars(M, s, t, E(s, d).declRec) /\ SameVars(M, s, t, E(s, d).objRec) BY <3>1
      <3>3. IsLocal(t, E(s, d).declRec) /\ DOMAIN E(t, E(s, d).declRec).b = DOMAIN E(s, E(s, d).declRec).b BY <1>1, <2>3, <3>2, LocalSame, SameNames DEF Global
      <3>4. DOMAIN E(t, d) = DOMAIN E(s, d) /\ DOMAIN E(t, E(s, d).objRec) = DOMAIN E(s, E(s, d).objRec) BY <3>2, SameNames
      <3>5. E(t, d).kind = E(s, d).kind /\ E(t, d).declRec = E(s, d).declRec /\ E(t, d).objRec = E(s, d).objRec BY <2>3, <3>2, SameFields DEF Global
      <3>6. E(t, E(s, d).objRec).kind = E(s, E(s, d).objRec).kind /\ E(t, E(s, d).objRec).withEnv = E(s, E(s, d).objRec).withEnv /\ E(t, E(s, d).objRec).obj = E(s, E(s, d).objRec).obj BY <2>3, <3>2, SameFields DEF Global
      <3> QED BY <1>1, <2>3, <3>1, <3>3, <3>4, <3>5, <3>6 DEF Here, Global
    <2> QED BY <1>4, <2>1, <2>2, <2>3 DEF Here
  <1>5. ASSUME NEW d, NEW n, Outside(s, d, n) PROVE Outside(t, d, n) /\ E(t, d).outer = E(s, d).outer
    <2>1. SameVars(M, s, t, d) /\ IsLocal(s, d) BY <1>5 DEF Outside, IsLocal
    <2> QED BY <1>1, <1>5, <2>1, LocalSame, SameNames DEF Outside
  <1>6. PICK n, p : n \in Nat /\ p[0] = e /\ Here(M, s, p[n], name, v) /\ \A i \in 0..(n - 1) : Outside(s, p[i], name) /\ E(s, p[i]).outer = p[i + 1] BY DEF Var
  <1>7. Here(M, t, p[n], name, v) /\ \A i \in 0..(n - 1) : Outside(t, p[i], name) /\ E(t, p[i]).outer = p[i + 1] BY <1>4, <1>5, <1>6
  <1> QED BY <1>6, <1>7 DEF Var
LEMMA ThisSame == ASSUME NEW M, NEW s, NEW t, NEW e, NEW v, IsState(s), IsState(t), s.envs.size <= t.envs.size, \A i \in 1..s.envs.size : SameVars(M, s, t, i), This(s, e, v) PROVE This(t, e, v)
  <1>1. s.envs.size \in Nat /\ t.envs.size \in Nat BY Sizes
  <1>2. ASSUME NEW d, IsLocal(s, d) PROVE IsLocal(t, d) /\ SameVars(M, s, t, d) /\ E(t, d).kind = E(s, d).kind /\ E(t, d).outer = E(s, d).outer /\ DOMAIN E(t, d) = DOMAIN E(s, d)
    <2>1. SameVars(M, s, t, d) BY <1>2 DEF IsLocal
    <2> QED BY <1>1, <1>2, <2>1, LocalSame, SameNames
  <1>3. ASSUME NEW d, OwnThis(s, d, v) PROVE OwnThis(t, d, v)
    <2>1. IsLocal(s, d) /\ "this" \in DOMAIN E(s, d) /\ "thisStatus" \in DOMAIN E(s, d) BY <1>3 DEF OwnThis
    <2>2. E(t, d).this = E(s, d).this /\ E(t, d).thisStatus = E(s, d).thisStatus BY <1>2, <2>1, SameFields
    <2> QED BY <1>2, <1>3, <2>1, <2>2 DEF OwnThis
  <1>4. ASSUME NEW d, NoThis(s, d) PROVE NoThis(t, d) /\ E(t, d).outer = E(s, d).outer
    <2>1. IsLocal(s, d) BY <1>4 DEF NoThis
    <2>2. "thisStatus" \in DOMAIN E(s, d) => E(t, d).thisStatus = E(s, d).thisStatus BY <1>2, <2>1, SameFields
    <2> QED BY <1>2, <1>4, <2>1, <2>2 DEF NoThis
  <1>5. PICK n, p : n \in Nat /\ p[0] = e /\ OwnThis(s, p[n], v) /\ \A i \in 0..(n - 1) : NoThis(s, p[i]) /\ E(s, p[i]).outer = p[i + 1] BY DEF This
  <1>6. OwnThis(t, p[n], v) /\ \A i \in 0..(n - 1) : NoThis(t, p[i]) /\ E(t, p[i]).outer = p[i + 1] BY <1>3, <1>4, <1>5
  <1> QED BY <1>5, <1>6 DEF This
LEMMA VarStays == \A M, s, t, e, name, v : IsState(s) /\ Later(M, s, t) /\ Var(M, s, e, name, v) => Var(M, t, e, name, v)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW e, NEW name, NEW v, IsState(s), Later(M, s, t), Var(M, s, e, name, v) PROVE Var(M, t, e, name, v) OBVIOUS
  <1>1. t.modules = s.modules
    <2>1. PICK a, b, c : t = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c] BY DEF Later
    <2> QED BY <2>1 DEF IsState
  <1> QED BY <1>1, VarSame DEF Later
LEMMA ThisStays == \A M, s, t, e, v : IsState(s) /\ Later(M, s, t) /\ This(s, e, v) => This(t, e, v)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW e, NEW v, IsState(s), Later(M, s, t), This(s, e, v) PROVE This(t, e, v) OBVIOUS
  <1>1. IsState(t) /\ s.envs.size <= t.envs.size /\ \A i \in 1..s.envs.size : SameVars(M, s, t, i) BY DEF Later
  <1> QED BY <1>1, ThisSame
\* Only objects changed, and only what can.
LEMMA ObjectsLater == ASSUME NEW s, NEW t, IsState(s), IsState(t), s.objs.size <= t.objs.size, t = [s EXCEPT !.objs = t.objs],
                             \A v : IsIn(s, v) /\ O(s, v).class \in {"function", "builtin"} => O(t, v) = O(s, v), \A g, k, x : IsFixed(s, g, k, x) => IsFixed(t, g, k, x)
                      PROVE  Later({}, s, t)
  <1>1. t.envs = s.envs /\ t.envsHeld = s.envsHeld /\ t.realmId = s.realmId BY DEF IsState
  <1>2. s.envs.size \in Nat /\ s.objs.size \in Nat /\ t.objs.size \in Nat BY Sizes
  <1>3. t = [s EXCEPT !.objs = t.objs, !.envs = t.envs, !.envsHeld = t.envsHeld] BY <1>1 DEF IsState
  <1>4. ASSUME NEW i \in 1..s.envs.size PROVE SameVars({}, s, t, i) BY <1>1 DEF SameVars, E
  <1>5. \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(t, f, params, body, env) BY <1>1, <1>2 DEF IsFunction, IsIn
  <1>6. \A f, id : IsBuiltin(s, f, id) => IsBuiltin(t, f, id) BY <1>1, <1>2 DEF IsBuiltin, IsIn
  <1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Later
THEOREM FieldLater == ASSUME NEW s, NEW v, NEW name, NEW x, IsState(s), IsName(name), HasField(s, v, name), IsValue(x) PROVE Later({}, s, SetField(s, v, name, x))
  <1> DEFINE t == SetField(s, v, name, x)
  <1>1. IsState(t) /\ t.objs.size = s.objs.size /\ t = [s EXCEPT !.objs = t.objs] /\ \A w : IsIn(s, w) /\ O(s, w).class # "ordinary" => O(t, w) = O(s, w) BY SetsField
  <1>2. s.objs.size \in Nat BY Sizes
  <1>3. ASSUME NEW g, NEW k, NEW y, IsFixed(s, g, k, y) PROVE IsFixed(t, g, k, y)
    <2>1. CASE k # Str(name)
      <3>1. SameFor(s, t, k) BY <2>1, SetFieldSame
      <3> HIDE DEF t
      <3> QED BY <1>1, <1>2, <1>3, <3>1 DEF SameFor, IsFixed, HasOwn, IsPlainObject, Stores, IsIn
    <2>2. CASE k = Str(name)
      <3>1. g.id # v.id
        <4>1. PropBucket(Str(name)) = NamedBucket BY DEF PropBucket, IsName
        <4>2. Own(s, v, Str(name)) = Property(s, v, name) BY <4>1 DEF Own, OrdinaryGetOwnProperty, HasProp, HasField, Property
        <4>3. Own(s, v, k).writable = True BY <2>2, <4>2 DEF HasField
        <4> QED BY <1>3, <4>3 DEF IsFixed, Own, O, True, False
      <3>2. IsIn(s, g) /\ O(t, g) = O(s, g) BY <1>3, <3>1, SetsObject DEF IsFixed, HasOwn, IsPlainObject, Stores, HasField, SetField
      <3> HIDE DEF t
      <3> QED BY <1>1, <1>2, <1>3, <3>2 DEF IsFixed, HasOwn, IsPlainObject, Stores, IsIn, Own
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF t
  <1>4. \A w : IsIn(s, w) /\ O(s, w).class \in {"function", "builtin"} => O(t, w) = O(s, w) BY <1>1
  <1> QED BY <1>1, <1>2, <1>3, <1>4, ObjectsLater DEF t
\* Code of a call made in s has reached t. M has variables of s only.
Within(M, s) == \A e, x : <<e, x>> \in M => e \in 1..s.envs.size
Inside(M, s, t) ==
  /\ IsState(t) /\ s.objs.size <= t.objs.size /\ s.envs.size < t.envs.size
  /\ t = [s EXCEPT !.objs = t.objs, !.envs = t.envs, !.envsHeld = t.envsHeld, !.callers = t.callers]
  /\ (\A i \in 1..s.envs.size : SameVars(M, s, t, i))
  /\ (\A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(t, f, params, body, env))
  /\ (\A f, id : IsBuiltin(s, f, id) => IsBuiltin(t, f, id))
  /\ (\A g, k, v : IsFixed(s, g, k, v) => IsFixed(t, g, k, v))
LEMMA InsideThen == \A M, s, t, u : IsState(s) /\ Inside(M, s, t) /\ Later(M, t, u) => Inside(M, s, u)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW u, IsState(s), Inside(M, s, t), Later(M, t, u) PROVE Inside(M, s, u) OBVIOUS
  <1>1. IsState(t) /\ IsState(u) BY DEF Later, Inside
  <1>2. s.envs.size \in Nat /\ t.envs.size \in Nat /\ u.envs.size \in Nat /\ s.objs.size \in Nat /\ t.objs.size \in Nat /\ u.objs.size \in Nat BY <1>1, Sizes
  <1>3. s.objs.size <= u.objs.size /\ s.envs.size < u.envs.size BY <1>2 DEF Later, Inside
  <1>4. u = [s EXCEPT !.objs = u.objs, !.envs = u.envs, !.envsHeld = u.envsHeld, !.callers = u.callers]
    <2>1. PICK a, b, c, d : t = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = d] BY DEF Inside
    <2>2. PICK a, b, c : u = [t EXCEPT !.objs = a, !.envs = b, !.envsHeld = c] BY DEF Later
    <2> QED BY <2>1, <2>2 DEF IsState
  <1>5. ASSUME NEW i \in 1..s.envs.size PROVE SameVars(M, s, u, i)
    <2>1. i \in 1..t.envs.size BY <1>2 DEF Inside
    <2>2. SameVars(M, s, t, i) /\ SameVars(M, t, u, i) BY <2>1 DEF Later, Inside
    <2> QED BY <2>2, SameVarsThen
  <1>6. \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(u, f, params, body, env) BY DEF Later, Inside
  <1>7. \A f, id : IsBuiltin(s, f, id) => IsBuiltin(u, f, id) BY DEF Later, Inside
  <1>8. \A g, k, v : IsFixed(s, g, k, v) => IsFixed(u, g, k, v) BY DEF Later, Inside
  <1> QED BY <1>1, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Inside
\* What a call leaves when its code ends in u.
THEOREM AfterLater == ASSUME NEW M, NEW s, NEW u, IsState(s), Inside(M, s, u)
                      PROVE  Later(M, s, After(s, u)) /\ After(s, u).objs = u.objs /\ After(s, u).envsHeld = u.envsHeld
  <1> DEFINE r == After(s, u)
             g == HeapTruncate(u.envs, s.envs.size)
  <1>1. IsState(u) /\ s.envs.size \in Nat /\ u.envs.size \in Nat /\ s.envs.size \in 0..u.envs.size /\ u.envsHeld \in 0..u.envs.size
    <2>1. IsState(u) BY DEF Inside
    <2>2. s.envs.size \in Nat /\ u.envs.size \in Nat BY <2>1, Sizes
    <2> QED BY <2>1, <2>2 DEF Inside, IsState
  <1>2. IsHeap(g) /\ g.size = s.envs.size /\ \A j \in 1..s.envs.size : HeapGet(g, j) = HeapGet(u.envs, j) BY <1>1, HeapTruncates DEF IsState
  <1>3. PICK h : h = r.envs OBVIOUS
  <1>4. /\ IsHeap(h) /\ s.envs.size <= h.size /\ u.envsHeld \in 0..h.size /\ (\A j \in 1..s.envs.size : HeapGet(h, j) = HeapGet(u.envs, j))
        /\ r = [u EXCEPT !.envs = h, !.callers = s.callers]
    <2>1. CASE u.envsHeld > s.envs.size
      <3>1. r = [u EXCEPT !.callers = s.callers] BY <2>1 DEF After
      <3>2. h = u.envs BY <1>1, <1>3, <3>1 DEF IsState
      <3> QED BY <1>1, <3>1, <3>2 DEF IsState
    <2>2. CASE ~(u.envsHeld > s.envs.size)
      <3> HIDE DEF g
      <3>1. r = [[u EXCEPT !.envs = g] EXCEPT !.callers = s.callers] BY <2>2 DEF After, g
      <3>2. h = g /\ r = [u EXCEPT !.envs = g, !.callers = s.callers] BY <1>1, <1>3, <3>1 DEF IsState
      <3> QED BY <1>1, <1>2, <2>2, <3>2
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF r, g
  <1>5. r.objs = u.objs /\ r.envs = h /\ r.envsHeld = u.envsHeld /\ r.realmId = u.realmId /\ r.exitCode = u.exitCode /\ r.modules = u.modules BY <1>1, <1>4 DEF IsState
  <1>6. IsState(r)
    <2>1. DOMAIN r = DOMAIN u /\ r = [x \in DOMAIN r |-> r[x]] BY <1>1, <1>4 DEF IsState
    <2> QED BY <1>1, <1>4, <1>5, <2>1 DEF IsState
  <1>7. r = [s EXCEPT !.objs = r.objs, !.envs = r.envs, !.envsHeld = r.envsHeld]
    <2>1. PICK a, b, c, d : u = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = d] BY DEF Inside
    <2>2. r = [s EXCEPT !.objs = a, !.envs = h, !.envsHeld = c] BY <1>4, <2>1 DEF IsState
    <2>3. r.objs = a /\ r.envsHeld = c BY <2>2 DEF IsState
    <2> QED BY <1>5, <2>2, <2>3
  <1>8. \A i \in 1..s.envs.size : E(r, i) = E(u, i) BY <1>4, <1>5 DEF E
  <1>9. ASSUME NEW i \in 1..s.envs.size PROVE SameVars(M, s, r, i) BY <1>8 DEF Inside, SameVars
  <1>10. s.objs.size <= r.objs.size /\ s.envs.size <= r.envs.size /\ r.realmId = s.realmId
    <2>1. PICK a, b, c, d : u = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = d] BY DEF Inside
    <2>2. u.realmId = s.realmId BY <2>1 DEF IsState
    <2> QED BY <1>4, <1>5, <2>2 DEF Inside
  <1>11. \A v : O(r, v) = O(u, v) /\ (IsIn(r, v) <=> IsIn(u, v)) BY <1>5 DEF O, IsIn
  <1>12. \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(r, f, params, body, env) BY <1>5, <1>11 DEF Inside, IsFunction
  <1>13. \A f, id : IsBuiltin(s, f, id) => IsBuiltin(r, f, id) BY <1>5, <1>11 DEF Inside, IsBuiltin
  <1>14. \A x, k, v : IsFixed(s, x, k, v) => IsFixed(r, x, k, v) BY <1>11 DEF Inside, IsFixed, HasOwn, IsPlainObject, Stores, Own
  <1>15. Later(M, s, r) BY <1>6, <1>7, <1>9, <1>10, <1>12, <1>13, <1>14 DEF Later
  <1> QED BY <1>5, <1>15 DEF r
\* When no variable changed and nothing new is held, a call leaves the objects it changed and no more.
THEOREM AfterPlain == ASSUME NEW s, NEW u, IsState(s), Inside({}, s, u), u.envsHeld = s.envsHeld PROVE After(s, u) = [s EXCEPT !.objs = u.objs]
  <1> DEFINE g == HeapTruncate(u.envs, s.envs.size)
  <1>1. IsState(u) /\ s.envs.size \in Nat /\ u.envs.size \in Nat /\ s.envs.size \in 0..u.envs.size /\ s.envsHeld \in 0..s.envs.size
    <2>1. IsState(u) BY DEF Inside
    <2>2. s.envs.size \in Nat /\ u.envs.size \in Nat BY <2>1, Sizes
    <2> QED BY <2>1, <2>2 DEF Inside, IsState
  <1>2. IsHeap(g) /\ g.size = s.envs.size /\ \A j \in 1..s.envs.size : HeapGet(g, j) = HeapGet(u.envs, j) BY <1>1, HeapTruncates DEF IsState
  <1>3. \A j \in 1..s.envs.size : HeapGet(u.envs, j) = HeapGet(s.envs, j) BY DEF Inside, SameVars, E
  <1>4. g = s.envs BY <1>2, <1>3, SameHeap DEF IsState
  <1>5. After(s, u) = [[u EXCEPT !.envs = s.envs] EXCEPT !.callers = s.callers] BY <1>1, <1>4 DEF After
  <1>6. PICK a, b, c, d : u = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = d] BY DEF Inside
  <1>7. u.objs = a /\ c = s.envsHeld BY <1>6 DEF IsState
  <1> QED BY <1>5, <1>6, <1>7 DEF IsState
LEMMA InsideMore == \A M, s, t : Inside({}, s, t) => Inside(M, s, t)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, Inside({}, s, t) PROVE Inside(M, s, t) OBVIOUS
  <1>1. ASSUME NEW i \in 1..s.envs.size PROVE SameVars(M, s, t, i) BY SameVarsMore DEF Inside
  <1> QED BY <1>1 DEF Inside
====
