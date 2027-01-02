---- MODULE Lets ----
\* Variables that code of a call declares with let, and assigns to.
EXTENDS Heaps

\* The variable x, as code in the environment e finds it, is in the environment d. It has a value and can get another.
Let(M, t, e, x, d) ==
  /\ IsEnv(t, d) /\ Local(M, d) /\ x \in DOMAIN E(t, d).b /\ IsBinding(E(t, d).b[x]) /\ E(t, d).b[x].init = TRUE /\ E(t, d).b[x].mutable = TRUE
  /\ \E n, p : n \in Nat /\ p[0] = e /\ p[n] = d /\ \A i \in 0..(n - 1) : Outside(t, p[i], x) /\ E(t, p[i]).outer = p[i + 1]
LEMMA LetHere == \A M, t, x, d : IsEnv(t, d) /\ Local(M, d) /\ x \in DOMAIN E(t, d).b /\ IsBinding(E(t, d).b[x]) /\ E(t, d).b[x].init = TRUE /\ E(t, d).b[x].mutable = TRUE => Let(M, t, d, x, d)
  <1> SUFFICES ASSUME NEW M, NEW t, NEW x, NEW d, IsEnv(t, d), Local(M, d), x \in DOMAIN E(t, d).b, IsBinding(E(t, d).b[x]), E(t, d).b[x].init = TRUE, E(t, d).b[x].mutable = TRUE PROVE Let(M, t, d, x, d) OBVIOUS
  <1> DEFINE p == [i \in Nat |-> d]
  <1>1. 0 \in Nat /\ p[0] = d /\ \A i \in 0..(0 - 1) : FALSE OBVIOUS
  <1> QED BY <1>1 DEF Let
\* Code of a block inside finds it too.
LEMMA LetInside == \A M, t, e, x, d : Outside(t, e, x) /\ Let(M, t, E(t, e).outer, x, d) => Let(M, t, e, x, d)
  <1> SUFFICES ASSUME NEW M, NEW t, NEW e, NEW x, NEW d, Outside(t, e, x), Let(M, t, E(t, e).outer, x, d) PROVE Let(M, t, e, x, d) OBVIOUS
  <1>1. PICK n, p : n \in Nat /\ p[0] = E(t, e).outer /\ p[n] = d /\ \A i \in 0..(n - 1) : Outside(t, p[i], x) /\ E(t, p[i]).outer = p[i + 1] BY DEF Let
  <1> DEFINE q == [i \in Nat |-> IF i = 0 THEN e ELSE p[i - 1]]
  <1>2. n + 1 \in Nat /\ q[0] = e /\ q[n + 1] = p[n]
    <2>1. n + 1 \in Nat /\ n + 1 # 0 /\ (n + 1) - 1 = n BY <1>1
    <2> QED BY <2>1
  <1>3. ASSUME NEW i \in 0..((n + 1) - 1) PROVE Outside(t, q[i], x) /\ E(t, q[i]).outer = q[i + 1]
    <2>1. CASE i = 0 BY <1>1, <2>1
    <2>2. CASE i # 0
      <3>0. i \in Nat /\ i + 1 \in Nat /\ i + 1 # 0 /\ (i + 1) - 1 = i /\ (i - 1) + 1 = i /\ i - 1 \in 0..(n - 1) BY <1>1, <2>2
      <3>1. i - 1 \in 0..(n - 1) /\ q[i] = p[i - 1] /\ q[i + 1] = p[(i - 1) + 1] BY <2>2, <3>0
      <3> QED BY <1>1, <3>1
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF q
  <1> QED BY <1>1, <1>2, <1>3 DEF Let
\* It stays while the environments on the way keep their names, and its own keeps what kind of variable it is.
LEMMA LetSame ==
  ASSUME NEW M, NEW t, NEW u, NEW e, NEW x, NEW d, Let(M, t, e, x, d), \A i : IsLocal(t, i) => IsLocal(u, i) /\ E(u, i).outer = E(t, i).outer /\ (Outside(t, i, x) => x \notin DOMAIN E(u, i).b),
         IsEnv(u, d), x \in DOMAIN E(u, d).b, IsBinding(E(u, d).b[x]), E(u, d).b[x].init = TRUE, E(u, d).b[x].mutable = TRUE
  PROVE  Let(M, u, e, x, d)
  <1>1. PICK n, p : n \in Nat /\ p[0] = e /\ p[n] = d /\ \A i \in 0..(n - 1) : Outside(t, p[i], x) /\ E(t, p[i]).outer = p[i + 1] BY DEF Let
  <1>2. \A i \in 0..(n - 1) : Outside(u, p[i], x) /\ E(u, p[i]).outer = p[i + 1] BY <1>1 DEF Outside
  <1> QED BY <1>1, <1>2 DEF Let
LEMMA LetLater == ASSUME NEW M, NEW t, NEW u, NEW e, NEW x, NEW d, IsState(t), Later(M, t, u), Let(M, t, e, x, d) PROVE Let(M, u, e, x, d)
  <1>1. IsEnv(u, d) /\ E(u, d) = E(t, d) BY LocalStays DEF Let
  <1>2. t.envs.size \in Nat /\ u.envs.size \in Nat /\ t.envs.size <= u.envs.size BY Sizes DEF Later
  <1>3. ASSUME NEW i, IsLocal(t, i) PROVE IsLocal(u, i) /\ E(u, i).outer = E(t, i).outer /\ DOMAIN E(u, i).b = DOMAIN E(t, i).b
    <2>1. SameVars(M, t, u, i) /\ i \in 1..t.envs.size /\ i \in 1..u.envs.size BY <1>2, <1>3 DEF Later, IsLocal
    <2>2. E(u, i).kind = E(t, i).kind /\ E(u, i).outer = E(t, i).outer /\ DOMAIN E(u, i) = DOMAIN E(t, i) /\ DOMAIN E(u, i).b = DOMAIN E(t, i).b BY <1>3, <2>1 DEF SameVars, IsLocal
    <2> QED BY <1>3, <2>1, <2>2 DEF IsLocal
  <1> QED BY <1>1, <1>3, LetSame DEF Let, Outside
LEMMA LetBinds == ASSUME NEW M, NEW t, NEW u, NEW a, NEW y, NEW v, NEW e, NEW x, NEW d, IsState(t), Binds(t, u, a, y, v), IsBinding(E(t, a).b[y]), Let(M, t, e, x, d) PROVE Let(M, u, e, x, d)
  <1>1. /\ E(u, a) = [E(t, a) EXCEPT !.b = E(u, a).b] /\ DOMAIN E(u, a).b = DOMAIN E(t, a).b /\ (\A z \in DOMAIN E(t, a).b : z # y => E(u, a).b[z] = E(t, a).b[z])
        /\ E(u, a).b[y] = [E(t, a).b[y] EXCEPT !.value = v, !.init = TRUE] BY DEF Binds, IsEnv
  <1>2. t.envs.size = u.envs.size /\ (\A i \in 1..t.envs.size : i # a => E(u, i) = E(t, i)) /\ IsEnv(u, a) /\ IsEnv(t, a) BY DEF Binds, Only
  <1>3. ASSUME NEW i, IsLocal(t, i) PROVE IsLocal(u, i) /\ E(u, i).outer = E(t, i).outer /\ DOMAIN E(u, i).b = DOMAIN E(t, i).b
    <2>1. CASE i = a BY <1>1, <1>2, <2>1 DEF IsEnv, IsLocal
    <2>2. CASE i # a BY <1>2, <1>3, <2>2 DEF IsLocal
    <2> QED BY <2>1, <2>2
  <1>4. IsEnv(u, d) /\ x \in DOMAIN E(u, d).b /\ IsBinding(E(u, d).b[x]) /\ E(u, d).b[x].init = TRUE /\ E(u, d).b[x].mutable = TRUE
    <2>1. CASE d # a
      <3>1. d \in 1..t.envs.size BY DEF Let, IsEnv, IsLocal
      <3> QED BY <1>2, <2>1, <3>1 DEF Let, IsEnv, IsLocal
    <2>2. CASE d = a /\ x # y BY <1>1, <1>2, <2>2 DEF Let
    <2>3. CASE d = a /\ x = y
      <3>1. PICK z : z = E(t, a).b[y] /\ IsBinding(z) /\ z.mutable = TRUE BY <2>3 DEF Let
      <3>2. E(u, d).b[x] = [z EXCEPT !.value = v, !.init = TRUE] BY <1>1, <2>3, <3>1
      <3>3. IsBinding(E(u, d).b[x]) /\ E(u, d).b[x].init = TRUE /\ E(u, d).b[x].mutable = TRUE BY <3>1, <3>2 DEF IsBinding
      <3> QED BY <1>1, <1>2, <2>3, <3>3 DEF Let
    <2> QED BY <2>1, <2>2, <2>3
  <1> QED BY <1>3, <1>4, LetSame DEF Outside
\* What code reads there.
LEMMA LetVar == ASSUME NEW M, NEW t, NEW e, NEW x, NEW d, Let(M, t, e, x, d), IsValue(E(t, d).b[x].value) PROVE Var(M, t, e, x, E(t, d).b[x].value)
  <1>1. Here(M, t, d, x, E(t, d).b[x].value) BY DEF Let, Here, Held, Local, IsEnv
  <1> QED BY <1>1 DEF Let, Var
\* A name that is no variable, such as globalThis, is a property of the global object o.
Reaches(t, e, x, o) == \E n, p : n \in Nat /\ p[0] = e /\ AtGlobal(t, p[n], x, o) /\ \A i \in 0..(n - 1) : Outside(t, p[i], x) /\ E(t, p[i]).outer = p[i + 1]
\* Only what variables hold has changed from t to u in the environments of t.
SameShape(t, u) ==
  \A i \in 1..t.envs.size : LET a == E(t, i)
                                b == E(u, i) IN i \in 1..u.envs.size /\ DOMAIN b = DOMAIN a /\ (\A k \in DOMAIN a : k # "b" => b[k] = a[k]) /\ ("b" \in DOMAIN a => DOMAIN b.b = DOMAIN a.b)
LEMMA LaterShape == \A M, t, u : IsState(t) /\ Later(M, t, u) => SameShape(t, u)
  <1> SUFFICES ASSUME NEW M, NEW t, NEW u, IsState(t), Later(M, t, u), NEW i \in 1..t.envs.size
               PROVE  i \in 1..u.envs.size /\ DOMAIN E(u, i) = DOMAIN E(t, i) /\ (\A k \in DOMAIN E(t, i) : k # "b" => E(u, i)[k] = E(t, i)[k]) /\ ("b" \in DOMAIN E(t, i) => DOMAIN E(u, i).b = DOMAIN E(t, i).b) BY DEF SameShape
  <1>1. SameVars(M, t, u, i) BY DEF Later
  <1>2. i \in 1..u.envs.size
    <2>1. t.envs.size \in Nat /\ u.envs.size \in Nat /\ t.envs.size <= u.envs.size BY Sizes DEF Later
    <2> QED BY <2>1
  <1> QED BY <1>1, <1>2 DEF SameVars
LEMMA BindsShape == \A t, u, e, x, v : Binds(t, u, e, x, v) => SameShape(t, u)
  <1> SUFFICES ASSUME NEW t, NEW u, NEW e, NEW x, NEW v, Binds(t, u, e, x, v), NEW i \in 1..t.envs.size
               PROVE  i \in 1..u.envs.size /\ DOMAIN E(u, i) = DOMAIN E(t, i) /\ (\A k \in DOMAIN E(t, i) : k # "b" => E(u, i)[k] = E(t, i)[k]) /\ ("b" \in DOMAIN E(t, i) => DOMAIN E(u, i).b = DOMAIN E(t, i).b) BY DEF SameShape
  <1>1. CASE i # e BY <1>1 DEF Binds, Only
  <1>2. CASE i = e
    <2>1. PICK a, b : a = E(t, e) /\ b = [a.b EXCEPT ![x] = [@ EXCEPT !.value = v, !.init = TRUE]] /\ E(u, e) = [a EXCEPT !.b = b] BY DEF Binds, IsEnv
    <2> QED BY <1>2, <2>1 DEF Binds, Only
  <1> QED BY <1>1, <1>2
LEMMA ReachesSame == \A t, u, e, x, o : SameShape(t, u) /\ Reaches(t, e, x, o) => Reaches(u, e, x, o)
  <1> SUFFICES ASSUME NEW t, NEW u, NEW e, NEW x, NEW o, SameShape(t, u), Reaches(t, e, x, o) PROVE Reaches(u, e, x, o) OBVIOUS
  <1>1. PICK n, p : n \in Nat /\ p[0] = e /\ AtGlobal(t, p[n], x, o) /\ \A i \in 0..(n - 1) : Outside(t, p[i], x) /\ E(t, p[i]).outer = p[i + 1] BY DEF Reaches
  <1>2. \A i : IsLocal(t, i) => IsLocal(u, i) /\ E(u, i).outer = E(t, i).outer /\ DOMAIN E(u, i).b = DOMAIN E(t, i).b BY DEF IsLocal, SameShape
  <1>3. \A i \in 0..(n - 1) : Outside(u, p[i], x) /\ E(u, p[i]).outer = p[i + 1] BY <1>1, <1>2 DEF Outside
  <1>4. AtGlobal(u, p[n], x, o)
    <2>1. PICK g, d, r : g = p[n] /\ d = E(t, g).declRec /\ r = E(t, g).objRec OBVIOUS
    <2>2. /\ g \in 1..t.envs.size /\ E(t, g).kind = "global" /\ {"kind", "declRec", "objRec"} \subseteq DOMAIN E(t, g) /\ {"kind", "withEnv", "obj"} \subseteq DOMAIN E(t, r) /\ IsLocal(t, d) /\ x \notin DOMAIN E(t, d).b
          /\ r \in 1..t.envs.size /\ E(t, r).kind = "object" /\ E(t, r).withEnv = FALSE /\ E(t, r).obj = o BY <1>1, <2>1 DEF AtGlobal
    <2>3. g \in 1..u.envs.size /\ E(u, g).kind = "global" /\ {"kind", "declRec", "objRec"} \subseteq DOMAIN E(u, g) /\ E(u, g).declRec = d /\ E(u, g).objRec = r BY <2>1, <2>2 DEF SameShape
    <2>4. r \in 1..u.envs.size /\ {"kind", "withEnv", "obj"} \subseteq DOMAIN E(u, r) /\ E(u, r).kind = "object" /\ E(u, r).withEnv = FALSE /\ E(u, r).obj = o BY <2>2 DEF SameShape
    <2>5. IsLocal(u, d) /\ x \notin DOMAIN E(u, d).b BY <1>2, <2>2
    <2> QED BY <2>1, <2>3, <2>4, <2>5 DEF AtGlobal
  <1> QED BY <1>1, <1>3, <1>4 DEF Reaches
LEMMA ReachesInside == \A t, e, x, o : Outside(t, e, x) /\ Reaches(t, E(t, e).outer, x, o) => Reaches(t, e, x, o)
  <1> SUFFICES ASSUME NEW t, NEW e, NEW x, NEW o, Outside(t, e, x), Reaches(t, E(t, e).outer, x, o) PROVE Reaches(t, e, x, o) OBVIOUS
  <1>1. PICK n, p : n \in Nat /\ p[0] = E(t, e).outer /\ AtGlobal(t, p[n], x, o) /\ \A i \in 0..(n - 1) : Outside(t, p[i], x) /\ E(t, p[i]).outer = p[i + 1] BY DEF Reaches
  <1> DEFINE q == [i \in Nat |-> IF i = 0 THEN e ELSE p[i - 1]]
  <1>2. n + 1 \in Nat /\ q[0] = e /\ q[n + 1] = p[n]
    <2>1. n + 1 \in Nat /\ n + 1 # 0 /\ (n + 1) - 1 = n BY <1>1
    <2> QED BY <2>1
  <1>3. ASSUME NEW i \in 0..((n + 1) - 1) PROVE Outside(t, q[i], x) /\ E(t, q[i]).outer = q[i + 1]
    <2>1. CASE i = 0 BY <1>1, <2>1
    <2>2. CASE i # 0
      <3>0. i \in Nat /\ i + 1 \in Nat /\ i + 1 # 0 /\ (i + 1) - 1 = i /\ (i - 1) + 1 = i /\ i - 1 \in 0..(n - 1) BY <1>1, <2>2
      <3>1. i - 1 \in 0..(n - 1) /\ q[i] = p[i - 1] /\ q[i + 1] = p[(i - 1) + 1] BY <2>2, <3>0
      <3> QED BY <1>1, <3>1
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF q
  <1> QED BY <1>1, <1>2, <1>3 DEF Reaches
LEMMA ReachesRefers == ASSUME NEW t, NEW e, NEW x, NEW o, NEW v, Reaches(t, e, x, o), HasOwn(t, o, Str(x), v), IsValue(v) PROVE \E d : Refers(t, e, x, d, v)
  <1>1. PICK m, p : m \in Nat /\ p[0] = e /\ AtGlobal(t, p[m], x, o) /\ \A i \in 0..(m - 1) : Outside(t, p[i], x) /\ E(t, p[i]).outer = p[i + 1] BY DEF Reaches
  <1>2. Refers(t, p[m], x, p[m], v) BY <1>1, PropertyRead
  <1>3. Finishes_GetIdentifierReference(t, e, x, TRUE) /\ GetIdentifierReference(t, e, x, TRUE) = Ok(t, RefTo(p[m], x)) BY <1>1, <1>2, FoundAt DEF Refers
  <1> QED BY <1>2, <1>3 DEF Refers
THEOREM GivesGlobal == \A t, ctx, n, o, v : n.type = "IdentifierReference" /\ n.strict = TRUE /\ Reaches(t, ctx.lex, n.name, o) /\ HasOwn(t, o, Str(n.name), v) /\ IsValue(v) => Gives(t, ctx, n, t, v)
  <1> SUFFICES ASSUME NEW t, NEW ctx, NEW n, NEW o, NEW v, NEW x, x = n.name, n.type = "IdentifierReference", n.strict = TRUE, Reaches(t, ctx.lex, x, o), HasOwn(t, o, Str(x), v), IsValue(v) PROVE Gives(t, ctx, n, t, v) OBVIOUS
  <1>1. PICK m, p : m \in Nat /\ p[0] = ctx.lex /\ AtGlobal(t, p[m], x, o) /\ \A i \in 0..(m - 1) : Outside(t, p[i], x) /\ E(t, p[i]).outer = p[i + 1] BY DEF Reaches
  <1>2. Refers(t, p[m], x, p[m], v) BY <1>1, PropertyRead
  <1>3. Finishes_GetIdentifierReference(t, ctx.lex, x, TRUE) /\ GetIdentifierReference(t, ctx.lex, x, TRUE) = Ok(t, RefTo(p[m], x)) BY <1>1, <1>2, FoundAt DEF Refers
  <1>4. Refers(t, ctx.lex, x, p[m], v) BY <1>2, <1>3 DEF Refers
  <1>5. Finishes_ResolveBinding(t, ctx, x, TRUE) /\ ResolveBinding(t, ctx, x, TRUE) = Ok(t, RefTo(p[m], x)) BY <1>4, RefersResolves
  <1>6. Finishes_Evaluate(t, ctx, n) BY <1>5, Evaluate_Finishes DEF Inner_Finishes_ResolveBinding
  <1>7. Evaluate(t, ctx, n) = Ok(t, RefTo(p[m], x)) BY <1>5, <1>6, Evaluate_Is DEF Inner_ResolveBinding
  <1>8. Finishes_GetValue(t, RefTo(p[m], x)) /\ GetValue(t, RefTo(p[m], x)) = Ok(t, v) BY <1>4, RefersValue
  <1> QED BY <1>6, <1>7, <1>8, GivesAt
LEMMA SameShapeThen == \A t, u, w : SameShape(t, u) /\ SameShape(u, w) => SameShape(t, w) BY DEF SameShape
\* What code in the environment e of t finds, code in the environment a of u finds too, but for the names X.
Shows(M, t, e, u, a, X) ==
  Carries(M, t, e, u, a, X) /\ (\A y, d : y \notin X /\ Let(M, t, e, y, d) => Let(M, u, a, y, d)) /\ \A y, o : y \notin X /\ Reaches(t, e, y, o) => Reaches(u, a, y, o)
LEMMA LaterShows == \A M, t, u, e : IsState(t) /\ Later(M, t, u) => Shows(M, t, e, u, e, {}) BY CarriesLater, LetLater, LaterShape, ReachesSame DEF Shows
\* A block shows what is around it, but for what it declares.
InScope(M, s, h, t, ctx, n, C, L, b, c) ==
  /\ At(M, s, h, b) /\ Later(M, t, b) /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Shows(M, t, ctx.lex, b, c.lex, C \cup L) /\ (\A e : Shows(M, t, e, b, e, {}))
  /\ (\A x \in C : Waits(b, c.lex, x, TRUE)) /\ (\A x \in L : Waits(b, c.lex, x, FALSE)) /\ RunsIn(b, c, n.StatementList, t, ctx, n)
THEOREM ScopeAt ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW n, NEW C, NEW L, IsState(s), Within(M, s), At(M, s, h, t), IsContext(ctx), n.type = "Block", n.StatementList # <<>>, IsCode(n.StatementList, C, L)
  PROVE  \E b, c : InScope(M, s, h, t, ctx, n, C, L, b, c)
  <1>0. PICK b, c : Entered(M, s, h, t, ctx, n, C, L, b, c) BY BlockAt
  <1>1. /\ At(M, s, h, b) /\ Later({}, t, b) /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Carries(M, t, ctx.lex, b, c.lex, C \cup L)
        /\ IsEnv(b, c.lex) /\ E(b, c.lex).outer = ctx.lex /\ DOMAIN E(b, c.lex).b = C \cup L
        /\ (\A x \in C : Waits(b, c.lex, x, TRUE)) /\ (\A x \in L : Waits(b, c.lex, x, FALSE)) /\ RunsIn(b, c, n.StatementList, t, ctx, n) BY <1>0 DEF Entered
  <1>2. IsState(t) /\ Later(M, t, b) BY <1>1, LaterMore DEF At
  <1>3. \A e : Shows(M, t, e, b, e, {}) BY <1>2, LaterShows
  <1>4. ASSUME NEW y, NEW d, y \notin C \cup L, Let(M, t, ctx.lex, y, d) PROVE Let(M, b, c.lex, y, d)
    <2>1. Let(M, b, ctx.lex, y, d) BY <1>2, <1>4, LetLater
    <2>2. Outside(b, c.lex, y) BY <1>1, <1>4 DEF Outside, IsEnv
    <2> QED BY <1>1, <2>1, <2>2, LetInside
  <1>5. ASSUME NEW y, NEW o, y \notin C \cup L, Reaches(t, ctx.lex, y, o) PROVE Reaches(b, c.lex, y, o)
    <2>1. Reaches(b, ctx.lex, y, o) BY <1>2, <1>5, LaterShape, ReachesSame
    <2>2. Outside(b, c.lex, y) BY <1>1, <1>5 DEF Outside, IsEnv
    <2> QED BY <1>1, <2>1, <2>2, ReachesInside
  <1>6. Shows(M, t, ctx.lex, b, c.lex, C \cup L) BY <1>1, <1>4, <1>5 DEF Shows
  <1> QED BY <1>1, <1>2, <1>3, <1>6 DEF InScope
\* const x = e or let x = e, and what stays: all variables but x, and where the others are.
THEOREM DeclareAt ==
  ASSUME NEW M, NEW s, NEW h, NEW g, NEW t, NEW u, NEW ctx, NEW n, NEW v, NEW k \in BOOLEAN, IsState(s), At(M, s, h, t), OfCode(M, s, ctx.lex), IsVariable(n), VarValue(n) # None, IsAnonymousFunctionDefinition(VarValue(n)) = FALSE,
         Waits(t, ctx.lex, VarName(n), k), Gives(t, ctx, VarValue(n), u, v), Later(M, t, u), u.objs = g
  PROVE  \E w : /\ Goes(t, ctx, n, w) /\ At(M, s, g, w) /\ Var(M, w, ctx.lex, VarName(n), v) /\ (\A e : Shows(M, t, e, w, e, {VarName(n)}))
                /\ (\A y, q : y # VarName(n) /\ Waits(t, ctx.lex, y, q) => Waits(w, ctx.lex, y, q)) /\ (k = FALSE => Let(M, w, ctx.lex, VarName(n), ctx.lex))
  <1> DEFINE e == ctx.lex
             x == VarName(n)
  <1>1. IsState(t) /\ IsState(u) /\ At(M, s, g, u) BY AtStays DEF At, Later
  <1>2. IsEnv(t, e) /\ Local(M, e) BY DEF Waits, OfCode
  <1>3. \A y, q : Waits(t, e, y, q) => Waits(u, e, y, q) BY <1>1, <1>2, LocalStays
  <1>4. PICK w : Goes(t, ctx, n, w) /\ Binds(u, w, e, x, v) /\ IsBinding(E(u, e).b[x]) BY <1>1, <1>3, VariableGoes
  <1>5. At(M, s, g, w) BY <1>1, <1>4, AtBinds DEF OfCode
  <1>6. /\ Var(M, w, e, x, v) /\ (\A d, y, q : y # x /\ Var(M, u, d, y, q) => Var(M, w, d, y, q)) /\ (\A d, q : This(u, d, q) => This(w, d, q))
        /\ \A y, q : y # x /\ Waits(u, e, y, q) => Waits(w, e, y, q) BY <1>1, <1>2, <1>4, BindsIs
  <1>7. \A d, y, q : y \notin {x} /\ Var(M, t, d, y, q) => Var(M, w, d, y, q) BY <1>1, <1>6, VarStays
  <1>8. \A d, q : This(t, d, q) => This(w, d, q) BY <1>1, <1>6, ThisStays
  <1>9. \A d : Carries(M, t, d, w, d, {x}) BY <1>7, <1>8 DEF Carries
  <1>10. ASSUME NEW a, NEW y, NEW d, Let(M, t, a, y, d) PROVE Let(M, w, a, y, d)
    <2>1. Let(M, u, a, y, d) BY <1>1, <1>10, LetLater
    <2> QED BY <1>1, <1>4, <2>1, LetBinds
  <1>11. ASSUME k = FALSE PROVE Let(M, w, e, x, e)
    <2>1. E(u, e).b[x] = PendingOf(FALSE) /\ IsEnv(w, e) /\ x \in DOMAIN E(w, e).b BY <1>3, <1>4, <1>11, BindsIs DEF Waits, Binds, IsEnv
    <2>2. E(w, e).b[x] = [E(u, e).b[x] EXCEPT !.value = v, !.init = TRUE] BY <1>4, <2>1 DEF Binds, IsEnv
    <2>3. IsBinding(E(w, e).b[x]) /\ E(w, e).b[x].init = TRUE /\ E(w, e).b[x].mutable = TRUE BY <2>1, <2>2 DEF PendingOf, IsBinding
    <2> QED BY <1>2, <2>1, <2>3, LetHere
  <1>12. SameShape(t, w) BY <1>1, <1>4, LaterShape, BindsShape, SameShapeThen
  <1>13. \A d : Shows(M, t, d, w, d, {x}) BY <1>9, <1>10, <1>12, ReachesSame DEF Shows
  <1> QED BY <1>3, <1>4, <1>5, <1>6, <1>11, <1>13

\* x = v, when x is a variable declared with let.
LEMMA LetRefers == ASSUME NEW M, NEW t, NEW e, NEW x, NEW d, Let(M, t, e, x, d) PROVE Finishes_GetIdentifierReference(t, e, x, TRUE) /\ GetIdentifierReference(t, e, x, TRUE) = Ok(t, RefTo(d, x))
  <1>1. d # 0 /\ IsLocal(t, d) /\ x \in DOMAIN E(t, d).b BY DEF Let, IsEnv, IsLocal
  <1>2. Finishes_GetIdentifierReference(t, d, x, TRUE) BY <1>1, GetIdentifierReference_Finishes DEF IsLocal
  <1>3. GetIdentifierReference(t, d, x, TRUE) = Ok(t, RefTo(d, x)) BY <1>1, <1>2, GetIdentifierReference_Is DEF IsLocal, RefTo
  <1>4. PICK n, p : n \in Nat /\ p[0] = e /\ p[n] = d /\ \A i \in 0..(n - 1) : Outside(t, p[i], x) /\ E(t, p[i]).outer = p[i + 1] BY DEF Let
  <1> QED BY <1>2, <1>3, <1>4, FoundAt
LEMMA LetPut == ASSUME NEW M, NEW t, NEW e, NEW x, NEW d, NEW v, IsState(t), Let(M, t, e, x, d), IsValue(v)
                PROVE  \E u : Finishes_PutValue(t, RefTo(d, x), v) /\ PutValue(t, RefTo(d, x), v) = Ok(u, Empty) /\ Binds(t, u, d, x, v)
  <1> DEFINE ref == RefTo(d, x)
             r == [E(t, d) EXCEPT !.b[x].value = v]
             u == SetE(t, d, r)
  <1>1. IsEnv(t, d) /\ d \in 1..t.envs.size /\ IsDeclarativeKind(E(t, d).kind) /\ x \in DOMAIN E(t, d).b BY DEF Let, IsEnv, IsLocal
  <1>0. E(t, d).b[x].init = TRUE /\ E(t, d).b[x].mutable = TRUE BY DEF Let
  <1>2. Finishes_SetMutableBinding(t, d, x, v, TRUE) BY <1>0, <1>1, SetMutableBinding_Finishes DEF IsDeclarativeKind
  <1>3. SetMutableBinding(t, d, x, v, TRUE) = Ok(u, Empty) BY <1>0, <1>1, <1>2, SetMutableBinding_Is
  <1>4. /\ ref.type = "reference" /\ ref.name.value = x /\ ref.strict = TRUE /\ ref.base.env = d /\ ~IsUnresolvableReference(ref) /\ ~IsPropertyReference(ref)
    BY DEF RefTo, Reference, EnvBase, Str, IsUnresolvableReference, IsPropertyReference
  <1>5. Only(t, u, d) /\ E(u, d) = r BY <1>1, SetsEnv
  <1>6. r = [E(t, d) EXCEPT !.b[x] = [E(t, d).b[x] EXCEPT !.value = v, !.init = TRUE]]
    <2>1. PICK z : z = E(t, d).b[x] /\ IsBinding(z) /\ z.init = TRUE BY DEF Let
    <2>2. [z EXCEPT !.value = v] = [z EXCEPT !.value = v, !.init = TRUE] BY <2>1 DEF IsBinding
    <2> QED BY <1>1, <2>1, <2>2 DEF IsEnv
  <1>7. DOMAIN r = DOMAIN E(t, d) /\ r.kind = E(t, d).kind /\ r = [y \in DOMAIN r |-> r[y]] BY <1>1 DEF IsEnv
  <1> HIDE DEF r, u, ref
  <1>8. IsEnv(u, d) BY <1>1, <1>5, <1>7 DEF IsEnv, IsLocal, Only
  <1>9. Binds(t, u, d, x, v) BY <1>1, <1>5, <1>6, <1>8 DEF Binds
  <1>10. Finishes_PutValue(t, ref, v) BY <1>2, <1>4, PutValue_Finishes DEF Inner_Finishes_SetMutableBinding
  <1>11. PutValue(t, ref, v) = Ok(u, Empty) BY <1>3, <1>4, <1>10, PutValue_Is DEF Inner_SetMutableBinding
  <1> QED BY <1>9, <1>10, <1>11 DEF ref
THEOREM AssignAt ==
  ASSUME NEW M, NEW s, NEW h, NEW g, NEW t, NEW u, NEW ctx, NEW n, NEW x, NEW d, NEW v, IsState(s), At(M, s, h, t), OfCode(M, s, d), Let(M, t, ctx.lex, x, d),
         n.type = "AssignmentExpression", n.AssignmentOperator = "=", n.LeftHandSideExpression.type = "IdentifierReference", n.LeftHandSideExpression.strict = TRUE, n.LeftHandSideExpression.name = x,
         IsAnonymousFunctionDefinition(n.AssignmentExpression) = FALSE, Gives(t, ctx, n.AssignmentExpression, u, v), Later(M, t, u), u.objs = g
  PROVE  \E w : /\ Gives(t, ctx, n, w, v) /\ At(M, s, g, w) /\ (\A e : Shows(M, t, e, w, e, {x})) /\ (\A e, y, q : y # x /\ Local(M, e) /\ Waits(t, e, y, q) => Waits(w, e, y, q))
                /\ (\A a : Let(M, t, a, x, d) => Var(M, w, a, x, v)) /\ \A a, c : Let(M, t, a, x, c) => Let(M, w, a, x, c)
  <1> DEFINE to == n.LeftHandSideExpression
             ref == RefTo(d, x)
  <1>1. IsState(t) /\ IsState(u) /\ At(M, s, g, u) /\ IsValue(v) BY AtStays, GivesRun DEF At, Later
  <1>2. \A a, y, c : Let(M, t, a, y, c) => Let(M, u, a, y, c) BY <1>1, LetLater
  <1>3. PICK w : Finishes_PutValue(u, ref, v) /\ PutValue(u, ref, v) = Ok(w, Empty) /\ Binds(u, w, d, x, v) BY <1>1, <1>2, LetPut
  <1>4. IsBinding(E(u, d).b[x]) /\ Local(M, d)
    <2>1. Let(M, u, ctx.lex, x, d) BY <1>2
    <2> QED BY <2>1 DEF Let
  <1>5. At(M, s, g, w) BY <1>1, <1>3, <1>4, AtBinds DEF OfCode
  <1>6. \A a, y, c : Let(M, t, a, y, c) => Let(M, w, a, y, c) BY <1>1, <1>2, <1>3, <1>4, LetBinds
  <1>7. ASSUME NEW a, Let(M, t, a, x, d) PROVE Var(M, w, a, x, v)
    <2>1. Let(M, w, a, x, d) BY <1>6, <1>7
    <2>2. E(w, d).b[x].value = v
      <3>1. E(w, d).b[x] = [E(u, d).b[x] EXCEPT !.value = v, !.init = TRUE] BY <1>3 DEF Binds, IsEnv
      <3> QED BY <1>4, <3>1 DEF IsBinding
    <2> QED BY <1>1, <2>1, <2>2, LetVar
  <1>8. ASSUME NEW e PROVE Carries(M, t, e, w, e, {x})
    <2>1. (\A y, q : y # x /\ Var(M, u, e, y, q) => Var(M, w, e, y, q)) /\ (\A q : This(u, e, q) => This(w, e, q)) BY <1>1, <1>3, <1>4, BindsIs
    <2>2. (\A y, q : Var(M, t, e, y, q) => Var(M, u, e, y, q)) /\ (\A q : This(t, e, q) => This(u, e, q)) BY <1>1, VarStays, ThisStays
    <2> QED BY <2>1, <2>2 DEF Carries
  <1>9. ASSUME NEW e, NEW y, NEW q, y # x, Local(M, e), Waits(t, e, y, q) PROVE Waits(w, e, y, q)
    <2>1. Waits(u, e, y, q) BY <1>1, <1>9, LocalStays DEF Waits
    <2>2. CASE e = d BY <1>1, <1>3, <1>4, <1>9, <2>1, <2>2, BindsIs
    <2>3. CASE e # d
      <3>1. e \in 1..u.envs.size BY <2>1 DEF Waits, IsEnv, IsLocal
      <3>2. E(w, e) = E(u, e) /\ w.envs.size = u.envs.size BY <1>3, <2>3, <3>1 DEF Binds, Only
      <3> QED BY <2>1, <3>1, <3>2 DEF Waits, IsEnv, IsLocal
    <2> QED BY <2>2, <2>3
  <1>10. Finishes_Evaluate(t, ctx, to) /\ Evaluate(t, ctx, to) = Ok(t, ref)
    <2>1. Finishes_ResolveBinding(t, ctx, x, TRUE) /\ ResolveBinding(t, ctx, x, TRUE) = Ok(t, ref) BY LetRefers, ResolvesTo
    <2>2. Finishes_Evaluate(t, ctx, to) BY <2>1, Evaluate_Finishes DEF Inner_Finishes_ResolveBinding
    <2> QED BY <2>1, <2>2, Evaluate_Is DEF Inner_ResolveBinding
  <1>11. Finishes_EvaluateAssigned(t, ctx, n) /\ EvaluateAssigned(t, ctx, n) = Ok(u, v) BY GivesRun, EvaluateAssigned_Finishes, EvaluateAssigned_Is
  <1>12. ref.type = "reference" BY DEF RefTo, Reference
  <1>13. ~IsAssignmentPattern(to) BY DEF IsAssignmentPattern
  <1> HIDE DEF ref
  <1>14. Finishes_PutValueThen(ref, Ok(u, v)) BY <1>3, OkIs, PutValueThen_Finishes DEF Inner_Finishes_PutValue
  <1>15. PutValueThen(ref, Ok(u, v)) = Ok(w, v) BY <1>3, <1>14, OkIs, PutValueThen_Is DEF Inner_PutValue
  <1>16. Finishes_AssignmentTargetThen(ctx, n, Ok(t, ref)) BY <1>11, <1>12, <1>14, OkIs, AssignmentTargetThen_Finishes DEF Inner_EvaluateAssigned, Inner_Finishes_EvaluateAssigned, Inner_Finishes_PutValueThen
  <1>17. AssignmentTargetThen(ctx, n, Ok(t, ref)) = Ok(w, v) BY <1>11, <1>12, <1>15, <1>16, OkIs, AssignmentTargetThen_Is DEF Inner_EvaluateAssigned, Inner_PutValueThen
  <1>18. Finishes_EvaluateAssignment(t, ctx, n) BY <1>10, <1>13, <1>16, EvaluateAssignment_Finishes DEF Inner_Evaluate, Inner_Finishes_Evaluate, Inner_Finishes_AssignmentTargetThen
  <1>19. EvaluateAssignment(t, ctx, n) = Ok(w, v) BY <1>10, <1>13, <1>17, <1>18, EvaluateAssignment_Is DEF Inner_Evaluate, Inner_AssignmentTargetThen
  <1>20. Finishes_Evaluate(t, ctx, n) BY <1>18, Evaluate_Finishes DEF Inner_Finishes_EvaluateAssignment
  <1>21. Evaluate(t, ctx, n) = Ok(w, v) BY <1>19, <1>20, Evaluate_Is DEF Inner_EvaluateAssignment
  <1>22. Gives(t, ctx, n, w, v) BY <1>1, <1>20, <1>21, GivesPlain
  <1>23. SameShape(t, w) BY <1>1, <1>3, LaterShape, BindsShape, SameShapeThen
  <1>24. \A e : Shows(M, t, e, w, e, {x}) BY <1>6, <1>8, <1>23, ReachesSame DEF Shows
  <1> QED BY <1>5, <1>6, <1>7, <1>9, <1>22, <1>24
====
