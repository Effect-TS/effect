---- MODULE Heaps ----
\* What code does to the objects. Variables and environments come and go while the code of a call
\* made in s runs, so this is said for all its states with the objects h.
EXTENDS Writing

At(M, s, h, t) == IsState(t) /\ Inside(M, s, t) /\ t.objs = h
\* o[k] is x.
Sees(M, s, h, o, k, x) == \A t : At(M, s, h, t) => Reads(t, o, k, x)
\* Calling f gives x and leaves the objects g.
Acts(M, s, h, f, this, args, g, x) == IsValue(x) /\ \A t : At(M, s, h, t) => \E u : Calls(t, f, this, args, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = g
\* o[k] = x leaves the objects g.
Puts(M, s, h, o, k, x, g) == \A t : At(M, s, h, t) => \E u : Writes(t, o, k, x, u) /\ Later(M, t, u) /\ u.objs = g
LEMMA AtRealm == \A M, s, h, t : IsState(s) /\ At(M, s, h, t) => t.realmId = s.realmId
  <1> SUFFICES ASSUME NEW M, NEW s, NEW h, NEW t, IsState(s), At(M, s, h, t) PROVE t.realmId = s.realmId OBVIOUS
  <1>1. PICK a, b, c, d : t = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = d] BY DEF At, Inside
  <1> QED BY <1>1 DEF IsState
LEMMA AtStays == \A M, s, h, t, u : IsState(s) /\ At(M, s, h, t) /\ Later(M, t, u) => At(M, s, u.objs, u)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW h, NEW t, NEW u, IsState(s), At(M, s, h, t), Later(M, t, u) PROVE At(M, s, u.objs, u) OBVIOUS
  <1>1. Inside(M, s, u) BY InsideThen DEF At
  <1> QED BY <1>1 DEF At, Later
\* A variable of the running code gets a value. The caller has none of them.
LEMMA AtBinds == \A M, s, h, t, u, e, x, v : IsState(s) /\ At(M, s, h, t) /\ Binds(t, u, e, x, v) /\ IsBinding(E(t, e).b[x]) /\ e \notin 1..s.envs.size => At(M, s, h, u)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW h, NEW t, NEW u, NEW e, NEW x, NEW v, IsState(s), At(M, s, h, t), Binds(t, u, e, x, v), IsBinding(E(t, e).b[x]), e \notin 1..s.envs.size PROVE At(M, s, h, u) OBVIOUS
  <1>1. IsState(t) /\ Inside(M, s, t) /\ t.objs = h BY DEF At
  <1>2. IsState(u) /\ u.objs = t.objs /\ u.envsHeld = t.envsHeld /\ Later({<<e, x>>}, t, u) BY <1>1, BindsIs
  <1>3. s.envs.size \in Nat /\ t.envs.size \in Nat /\ u.envs.size \in Nat /\ s.envs.size < t.envs.size /\ t.envs.size <= u.envs.size BY <1>1, <1>2, Sizes DEF Inside, Later
  <1>4. ASSUME NEW i \in 1..s.envs.size PROVE SameVars(M, s, u, i)
    <2>1. i # e /\ i \in 1..t.envs.size BY <1>3
    <2>2. E(u, i) = E(t, i) BY <2>1 DEF Binds, Only
    <2>3. SameVars(M, s, t, i) BY <1>1 DEF Inside
    <2> QED BY <2>2, <2>3 DEF SameVars
  <1>5. u = [s EXCEPT !.objs = u.objs, !.envs = u.envs, !.envsHeld = u.envsHeld, !.callers = u.callers]
    <2>1. PICK a, b, c, d : t = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = d] BY <1>1 DEF Inside
    <2>2. PICK a, b, c : u = [t EXCEPT !.objs = a, !.envs = b, !.envsHeld = c] BY <1>2 DEF Later
    <2> QED BY <2>1, <2>2 DEF IsState
  <1>6. \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(u, f, params, body, env) BY <1>1, <1>2 DEF Later, Inside
  <1>7. \A f, id : IsBuiltin(s, f, id) => IsBuiltin(u, f, id) BY <1>1, <1>2 DEF Later, Inside
  <1>8. \A g, k, w : IsFixed(s, g, k, w) => IsFixed(u, g, k, w) BY <1>1, <1>2 DEF Later, Inside
  <1>9. s.objs.size <= u.objs.size /\ s.envs.size < u.envs.size BY <1>1, <1>2, <1>3 DEF Inside
  <1> QED BY <1>1, <1>2, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9 DEF At, Inside
\* An environment of the running code.
OfCode(M, s, e) == Local(M, e) /\ e \notin 1..s.envs.size
\* What names mean goes from one state to another, but for the names in X.
Carries(M, t, d, u, e, X) == (\A v : This(t, d, v) => This(u, e, v)) /\ \A x, v : x \notin X /\ Var(M, t, d, x, v) => Var(M, u, e, x, v)
LEMMA CarriesLater == \A M, t, u, e : IsState(t) /\ Later(M, t, u) => Carries(M, t, e, u, e, {}) BY VarStays, ThisStays DEF Carries
\* const x = e and let x = e.
THEOREM VariableAt ==
  ASSUME NEW M, NEW s, NEW h, NEW g, NEW t, NEW u, NEW ctx, NEW n, NEW v, NEW k \in BOOLEAN, IsState(s), At(M, s, h, t), OfCode(M, s, ctx.lex), IsVariable(n), VarValue(n) # None, IsAnonymousFunctionDefinition(VarValue(n)) = FALSE,
         Waits(t, ctx.lex, VarName(n), k), Gives(t, ctx, VarValue(n), u, v), Later(M, t, u), u.objs = g
  PROVE  \E w : /\ Goes(t, ctx, n, w) /\ At(M, s, g, w) /\ Var(M, w, ctx.lex, VarName(n), v) /\ (\A d : Carries(M, t, d, w, d, {VarName(n)}))
                /\ \A y, q : y # VarName(n) /\ Waits(t, ctx.lex, y, q) => Waits(w, ctx.lex, y, q)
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
  <1> QED BY <1>3, <1>4, <1>5, <1>6, <1>9
\* Running l from b in c is running n from t in ctx.
RunsAs(b, c, l, t, ctx, n) == (\A u : AllGo(b, c, l, u) => Goes(t, ctx, n, u)) /\ \A u, v : AllEnd(b, c, l, u, v) => Ends(t, ctx, n, u, v)
\* The block n, which declares the constants C and the variables L, has started in b, with c for ctx.
Entered(M, s, h, t, ctx, n, C, L, b, c) ==
  /\ At(M, s, h, b) /\ Later({}, t, b) /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Carries(M, t, ctx.lex, b, c.lex, C \cup L)
  /\ IsEnv(b, c.lex) /\ E(b, c.lex).outer = ctx.lex /\ DOMAIN E(b, c.lex).b = C \cup L
  /\ (\A x \in C : Waits(b, c.lex, x, TRUE)) /\ (\A x \in L : Waits(b, c.lex, x, FALSE)) /\ RunsIn(b, c, n.StatementList, t, ctx, n)
THEOREM BlockAt ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW n, NEW C, NEW L, IsState(s), Within(M, s), At(M, s, h, t), IsContext(ctx), n.type = "Block", n.StatementList # <<>>, IsCode(n.StatementList, C, L)
  PROVE  \E b, c : /\ At(M, s, h, b) /\ Later({}, t, b) /\ b.envsHeld = t.envsHeld /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Carries(M, t, ctx.lex, b, c.lex, C \cup L)
                   /\ (\A x \in C : Waits(b, c.lex, x, TRUE)) /\ (\A x \in L : Waits(b, c.lex, x, FALSE)) /\ RunsAs(b, c, n.StatementList, t, ctx, n) /\ Entered(M, s, h, t, ctx, n, C, L, b, c)
  <1>1. IsState(t) /\ Inside(M, s, t) /\ t.objs = h BY DEF At
  <1>2. PICK b, c : /\ Opens(t, ctx, C, L, b, c) /\ (\A u : AllGo(b, c, n.StatementList, u) => Goes(t, ctx, n, u))
                    /\ (\A u, v : AllEnd(b, c, n.StatementList, u, v) => Ends(t, ctx, n, u, v)) /\ RunsIn(b, c, n.StatementList, t, ctx, n) BY <1>1, BlockRuns
  <1>3. Later({}, t, b) /\ b.objs = h BY <1>1, <1>2 DEF Opens
  <1>4. At(M, s, h, b) BY <1>3, LaterMore, AtStays
  <1>5. OfCode(M, s, c.lex)
    <2>1. c.lex = t.envs.size + 1 /\ s.envs.size < t.envs.size /\ t.envs.size \in Nat /\ s.envs.size \in Nat BY <1>1, <1>2, Sizes DEF Opens, Inside
    <2>2. c.lex \notin 1..s.envs.size BY <2>1
    <2> QED BY <2>2 DEF OfCode, Local, Within
  <1>6. Carries(M, t, ctx.lex, b, c.lex, C \cup L) BY <1>2 DEF Opens, Carries
  <1>7. Entered(M, s, h, t, ctx, n, C, L, b, c) BY <1>2, <1>3, <1>4, <1>5, <1>6 DEF Opens, Entered
  <1> QED BY <1>2, <1>3, <1>4, <1>5, <1>6, <1>7 DEF Opens, RunsAs
\* A call of a function of the program.
THEOREM FunctionAt ==
  ASSUME NEW M, NEW s, NEW f, NEW this, NEW args, NEW params, NEW body, NEW env, NEW C, NEW L, IsState(s), Within(M, s), IsFunction(s, f, params, body, env), IsFunctionCode(params, body, C, L), IsSeq(args), IsValue(this)
  PROVE  \E t, ctx :
           /\ At(M, s, s.objs, t) /\ At({}, s, s.objs, t) /\ t.envsHeld = s.envsHeld /\ IsContext(ctx) /\ ctx.fn = f /\ OfCode(M, s, ctx.lex)
           /\ This(t, ctx.lex, this) /\ (\A x \in C : Waits(t, ctx.lex, x, TRUE)) /\ (\A x \in L : Waits(t, ctx.lex, x, FALSE))
           /\ (\A i \in 1..Len(params) : IsValue(Arg(args, i)) => Var(M, t, ctx.lex, NameOf(params[i]), Arg(args, i)))
           /\ (\A x, v : x \notin C \cup L /\ (\A i \in 1..Len(params) : x # NameOf(params[i])) /\ Var(M, s, env, x, v) => Var(M, t, ctx.lex, x, v))
           /\ IsEnv(t, ctx.lex) /\ E(t, ctx.lex).outer = env /\ DOMAIN E(t, ctx.lex).b = {NameOf(params[i]) : i \in 1..Len(params)} \cup C \cup L
           /\ (\A u, g : At(M, s, g, u) /\ AllGo(t, ctx, body.FunctionStatementList, u) => Calls(s, f, this, args, Ok(After(s, u), Undefined)))
           /\ (\A u, g, v : At(M, s, g, u) /\ AllEnd(t, ctx, body.FunctionStatementList, u, v) => Calls(s, f, this, args, Ok(After(s, u), v)))
  <1>1. PICK t, ctx : /\ Starting(M, s, f, this, args, params, env, C, L, t, ctx)
                     /\ (\A u : Inside(M, s, u) /\ AllGo(t, ctx, body.FunctionStatementList, u) => Calls(s, f, this, args, Ok(After(s, u), Undefined)))
                     /\ \A u, v : Inside(M, s, u) /\ AllEnd(t, ctx, body.FunctionStatementList, u, v) => Calls(s, f, this, args, Ok(After(s, u), v)) BY FunctionRuns
  <1>2. At(M, s, s.objs, t) /\ At({}, s, s.objs, t) BY <1>1, InsideMore DEF Starting, At, Inside
  <1>3. OfCode(M, s, ctx.lex) BY <1>1 DEF Starting, OfCode
  <1> QED BY <1>1, <1>2, <1>3 DEF Starting, At
\* What the caller has after it.
LEMMA AfterAt == \A M, s, g, u : IsState(s) /\ At(M, s, g, u) => Later(M, s, After(s, u)) /\ After(s, u).objs = g BY AfterLater DEF At
\* What is read depends on the objects only.
LEMMA SeesSame == \A M, s, w, o, k, x : IsState(w) /\ Reads(w, o, k, x) => Sees(M, s, w.objs, o, k, x) BY SameReads DEF Sees, At
\* A call made in the code of a call: its states are states of the outer one too.
LEMMA InsideInside == \A M, s, t, u : IsState(s) /\ Inside(M, s, t) /\ Inside(M, t, u) => Inside(M, s, u)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW u, IsState(s), Inside(M, s, t), Inside(M, t, u) PROVE Inside(M, s, u) OBVIOUS
  <1>1. IsState(t) /\ IsState(u) BY DEF Inside
  <1>2. s.envs.size \in Nat /\ t.envs.size \in Nat /\ u.envs.size \in Nat /\ s.objs.size \in Nat /\ t.objs.size \in Nat /\ u.objs.size \in Nat BY <1>1, Sizes
  <1>3. s.objs.size <= u.objs.size /\ s.envs.size < u.envs.size BY <1>2 DEF Inside
  <1>4. u = [s EXCEPT !.objs = u.objs, !.envs = u.envs, !.envsHeld = u.envsHeld, !.callers = u.callers]
    <2>1. PICK a, b, c, d : t = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = d] BY DEF Inside
    <2>2. PICK a, b, c, d : u = [t EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = d] BY DEF Inside
    <2> QED BY <2>1, <2>2 DEF IsState
  <1>5. ASSUME NEW i \in 1..s.envs.size PROVE SameVars(M, s, u, i)
    <2>1. i \in 1..t.envs.size BY <1>2 DEF Inside
    <2>2. SameVars(M, s, t, i) /\ SameVars(M, t, u, i) BY <2>1 DEF Inside
    <2> QED BY <2>2, SameVarsThen
  <1>6. \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(u, f, params, body, env) BY DEF Inside
  <1>7. \A f, id : IsBuiltin(s, f, id) => IsBuiltin(u, f, id) BY DEF Inside
  <1>8. \A g, k, v : IsFixed(s, g, k, v) => IsFixed(u, g, k, v) BY DEF Inside
  <1> QED BY <1>1, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Inside
LEMMA AtAt == \A M, s, t, u, h, g : IsState(s) /\ At(M, s, h, t) /\ At(M, t, g, u) => At(M, s, g, u) BY InsideInside DEF At
\* So what holds in the outer call holds in the inner one.
THEOREM Deeper == ASSUME NEW M, NEW s, NEW k, NEW t, IsState(s), At(M, s, k, t)
                  PROVE  /\ Within(M, s) => Within(M, t)
                         /\ \A h, o, p, x : Sees(M, s, h, o, p, x) => Sees(M, t, h, o, p, x)
                         /\ \A h, f, this, args, g, x : Acts(M, s, h, f, this, args, g, x) => Acts(M, t, h, f, this, args, g, x)
                         /\ \A h, o, p, x, g : Puts(M, s, h, o, p, x, g) => Puts(M, t, h, o, p, x, g)
                         /\ \A e, x, v : Var(M, s, e, x, v) => Var(M, t, e, x, v)
                         /\ \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(t, f, params, body, env)
  <1>1. IsState(t) /\ Inside(M, s, t) BY DEF At
  <1>2. s.envs.size \in Nat /\ t.envs.size \in Nat /\ s.envs.size < t.envs.size BY <1>1, Sizes DEF Inside
  <1>3. Within(M, s) => Within(M, t) BY <1>2 DEF Within
  <1>4. \A h, o, p, x : Sees(M, s, h, o, p, x) => Sees(M, t, h, o, p, x) BY AtAt DEF Sees
  <1>5. \A h, f, this, args, g, x : Acts(M, s, h, f, this, args, g, x) => Acts(M, t, h, f, this, args, g, x) BY AtAt DEF Acts
  <1>6. \A h, o, p, x, g : Puts(M, s, h, o, p, x, g) => Puts(M, t, h, o, p, x, g) BY AtAt DEF Puts
  <1>7. ASSUME NEW e, NEW x, NEW v, Var(M, s, e, x, v) PROVE Var(M, t, e, x, v)
    <2>1. t.modules = s.modules
      <3>1. PICK a, b, c, d : t = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = d] BY <1>1 DEF Inside
      <3> QED BY <3>1 DEF IsState
    <2>2. s.envs.size <= t.envs.size /\ (\A i \in 1..s.envs.size : SameVars(M, s, t, i)) /\ \A g, k_, v_ : IsFixed(s, g, k_, v_) => IsFixed(t, g, k_, v_) BY <1>1, <1>2 DEF Inside
    <2> QED BY <1>1, <1>7, <2>1, <2>2, VarSame
  <1>8. \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(t, f, params, body, env) BY <1>1 DEF Inside
  <1> QED BY <1>3, <1>4, <1>5, <1>6, <1>7, <1>8
====
