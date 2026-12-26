---- MODULE Builtins ----
\* Calling the functions of the language.
EXTENDS Heaps

\* While a builtin runs, only who called what is different.
WithCallers(s, c) == [s EXCEPT !.callers = c]
LEMMA CallersSame == \A s, c : IsState(s) => LET t == WithCallers(s, c) IN
                       /\ IsState(t) /\ t.objs = s.objs /\ t.envs = s.envs /\ t.envsHeld = s.envsHeld /\ t.realmId = s.realmId /\ t.exitCode = s.exitCode /\ t.modules = s.modules
                       /\ WithCallers(t, s.callers) = s /\ (\A d : WithCallers(t, d) = WithCallers(s, d))
  BY DEF IsState, WithCallers
THEOREM BuiltinCalls ==
  ASSUME NEW s, NEW f, NEW id, NEW this, NEW args, NEW u, NEW x, IsState(s), IsBuiltin(s, f, id), LET q == PushCaller(s, f, args) IN Finishes_CallBuiltin(q, f, id, this, args, Undefined) /\ CallBuiltin(q, f, id, this, args, Undefined) = Ok(u, x),
         IsState(u), u.realmId = s.realmId
  PROVE  Calls(s, f, this, args, Ok(WithCallers(u, s.callers), x))
  <1> DEFINE q == PushCaller(s, f, args)
  <1>1. O(s, f).class = "builtin" /\ O(s, f).slots.realm = s.realmId /\ O(s, f).slots.id = id /\ IsIn(s, f) /\ ~IsExiting(s) BY DEF IsBuiltin, IsExiting, IsState
  <1>2. IsCallable(s, f) BY <1>1 DEF IsCallable, IsObject, IsIn, CallableClasses, IsCallableObject
  <1>3. q.realmId = s.realmId /\ EnterRealm(q, s.realmId) = q BY DEF PushCaller, EnterRealm, IsState
  <1> HIDE DEF q
  <1>4. InCallerRealm(s, Ok(u, x)) = Ok(WithCallers(u, s.callers), x)
    <2>1. EnterRealm(u, s.realmId) = u /\ ~IsExiting(u) BY DEF EnterRealm, IsExiting, IsState
    <2>2. Ok(u, x) = [s |-> u, c |-> NormalCompletion(x)] BY DEF Ok
    <2> QED BY <2>1, <2>2 DEF InCallerRealm, WithCallers, Ok
  <1>5. Finishes_CallObject(s, f, this, args) BY <1>1, <1>3, CallObject_Finishes DEF q, Inner_Finishes_CallBuiltin
  <1>6. CallObject(s, f, this, args) = Ok(WithCallers(u, s.callers), x) BY <1>1, <1>3, <1>4, <1>5, CallObject_Is DEF q, Inner_CallBuiltin
  <1>7. Finishes_Call(s, f, this, args) BY <1>2, <1>5, Call_Finishes DEF Inner_Finishes_CallObject
  <1>8. Call(s, f, this, args) = Ok(WithCallers(u, s.callers), x) BY <1>2, <1>6, <1>7, Call_Is DEF Inner_CallObject
  <1> QED BY <1>2, <1>7, <1>8 DEF Calls
\* In the code of a call, who called what is different too.
LEMMA AtCallers == \A M, s, h, t, c : At(M, s, h, t) => At(M, s, h, WithCallers(t, c))
  <1> SUFFICES ASSUME NEW M, NEW s, NEW h, NEW t, NEW c, At(M, s, h, t) PROVE At(M, s, h, WithCallers(t, c)) OBVIOUS
  <1> DEFINE u == WithCallers(t, c)
  <1>1. IsState(t) /\ Inside(M, s, t) /\ t.objs = h BY DEF At
  <1>2. IsState(u) /\ u.objs = t.objs /\ u.envs = t.envs /\ u.envsHeld = t.envsHeld /\ u.realmId = t.realmId BY <1>1, CallersSame
  <1>3. u = [s EXCEPT !.objs = u.objs, !.envs = u.envs, !.envsHeld = u.envsHeld, !.callers = u.callers]
    <2>1. PICK a, b, d, g : t = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = d, !.callers = g] BY <1>1 DEF Inside
    <2>2. u = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = d, !.callers = c] BY <1>1, <2>1 DEF WithCallers, IsState
    <2> QED BY <1>2, <2>1, <2>2 DEF IsState
  <1> HIDE DEF u
  <1>4. \A v : O(u, v) = O(t, v) /\ (IsIn(u, v) <=> IsIn(t, v)) BY <1>2 DEF O, IsIn
  <1>5. \A i \in 1..s.envs.size : SameVars(M, s, u, i) BY <1>1, <1>2 DEF Inside, SameVars, E
  <1>6. \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(u, f, params, body, env) BY <1>1, <1>2, <1>4 DEF Inside, IsFunction
  <1>7. \A f, id : IsBuiltin(s, f, id) => IsBuiltin(u, f, id) BY <1>1, <1>2, <1>4 DEF Inside, IsBuiltin
  <1>8. \A g, k, v : IsFixed(s, g, k, v) => IsFixed(u, g, k, v) BY <1>1, <1>4 DEF Inside, IsFixed, HasOwn, IsPlainObject, Stores, Own
  <1> QED BY <1>1, <1>2, <1>3, <1>5, <1>6, <1>7, <1>8 DEF At, Inside, u
LEMMA LaterCallers == ASSUME NEW M, NEW t, NEW c, NEW v, IsState(t), Later(M, WithCallers(t, c), v) PROVE Later(M, t, WithCallers(v, t.callers))
  <1> DEFINE q == WithCallers(t, c)
             u == WithCallers(v, t.callers)
  <1>1. IsState(q) /\ q.objs = t.objs /\ q.envs = t.envs /\ q.envsHeld = t.envsHeld /\ q.realmId = t.realmId BY CallersSame
  <1>2. IsState(v) /\ IsState(u) /\ u.objs = v.objs /\ u.envs = v.envs /\ u.envsHeld = v.envsHeld /\ u.realmId = v.realmId BY CallersSame DEF Later
  <1>3. u = [t EXCEPT !.objs = u.objs, !.envs = u.envs, !.envsHeld = u.envsHeld] /\ v.realmId = q.realmId
    <2>1. PICK a, b, d : v = [q EXCEPT !.objs = a, !.envs = b, !.envsHeld = d] BY DEF Later
    <2>2. u = [t EXCEPT !.objs = a, !.envs = b, !.envsHeld = d] BY <1>1, <2>1 DEF WithCallers, IsState
    <2>3. v.realmId = q.realmId BY <1>1, <2>1 DEF IsState
    <2> QED BY <1>2, <2>1, <2>2, <2>3 DEF IsState
  <1>4. (\A w : O(u, w) = O(v, w) /\ (IsIn(u, w) <=> IsIn(v, w))) /\ (\A w : O(q, w) = O(t, w) /\ (IsIn(q, w) <=> IsIn(t, w))) BY <1>1, <1>2 DEF O, IsIn
  <1> HIDE DEF q, u
  <1>5. t.envs.size <= u.envs.size /\ t.objs.size <= u.objs.size BY <1>1, <1>2 DEF Later, q
  <1>6. \A i \in 1..t.envs.size : SameVars(M, t, u, i)
    <2>1. \A i \in 1..t.envs.size : SameVars(M, q, v, i) BY <1>1 DEF Later, q
    <2> QED BY <1>1, <1>2, <2>1 DEF SameVars, E
  <1>7. \A f, params, body, env : IsFunction(t, f, params, body, env) => IsFunction(u, f, params, body, env)
    <2>1. \A f, params, body, env : IsFunction(q, f, params, body, env) => IsFunction(v, f, params, body, env) BY DEF Later, q
    <2> QED BY <1>1, <1>2, <1>4, <2>1 DEF IsFunction
  <1>8. \A f, id : IsBuiltin(t, f, id) => IsBuiltin(u, f, id)
    <2>1. \A f, id : IsBuiltin(q, f, id) => IsBuiltin(v, f, id) BY DEF Later, q
    <2> QED BY <1>1, <1>2, <1>4, <2>1 DEF IsBuiltin
  <1>9. \A g, k, w : IsFixed(t, g, k, w) => IsFixed(u, g, k, w)
    <2>1. \A g, k, w : IsFixed(q, g, k, w) => IsFixed(v, g, k, w) BY DEF Later, q
    <2> QED BY <1>4, <2>1 DEF IsFixed, HasOwn, IsPlainObject, Stores, Own
  <1> QED BY <1>2, <1>3, <1>5, <1>6, <1>7, <1>8, <1>9 DEF Later, u
\* f.call(this, x) calls f with that this and x.
LEMMA RestOfTwo == \A a, b : Len(<<a, b>>) = 2 /\ <<a, b>>[1] = a /\ SubSeq(<<a, b>>, 2, 2) = <<b>>
  <1> SUFFICES ASSUME NEW a, NEW b PROVE Len(<<a, b>>) = 2 /\ <<a, b>>[1] = a /\ SubSeq(<<a, b>>, 2, 2) = <<b>> OBVIOUS
  <1> DEFINE S == {a, b}
             l == <<a, b>>
  <1>1. l \in Seq(S) /\ Len(l) = 2 /\ l[1] = a /\ l[2] = b OBVIOUS
  <1>2. SubSeq(l, 2, 2) \in Seq(S) /\ Len(SubSeq(l, 2, 2)) = 1 /\ SubSeq(l, 2, 2)[1] = b BY <1>1
  <1>3. <<b>> \in Seq(S) /\ Len(<<b>>) = 1 /\ <<b>>[1] = b OBVIOUS
  <1>4. \A i \in 1..1 : i = 1 OBVIOUS
  <1> QED BY <1>1, <1>2, <1>3, <1>4, SameSeq DEF IsSeq
THEOREM CallActs ==
  ASSUME NEW M, NEW s, NEW h, NEW g, NEW call, NEW f, NEW this, NEW a, NEW x, IsState(s), IsBuiltin(s, call, <<"Function", "call">>), Acts(M, s, h, f, this, <<a>>, g, x)
  PROVE  Acts(M, s, h, call, f, <<this, a>>, g, x)
  <1> DEFINE args == <<this, a>>
             id == <<"Function", "call">>
  <1>0. args[1] = this /\ Len(args) = 2 /\ Rest(args, 2) = <<a>> /\ Arg(args, 1) = this BY RestOfTwo DEF Arg, Rest
  <1>1. ASSUME NEW t, At(M, s, h, t) PROVE \E u : Calls(t, call, f, args, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = g
    <2> DEFINE q == PushCaller(t, call, args)
    <2>1. q = WithCallers(t, [f |-> call, args |-> args, next |-> t.callers]) BY DEF PushCaller, WithCallers
    <2>12. At(M, s, h, WithCallers(t, [f |-> call, args |-> args, next |-> t.callers])) BY <1>1, AtCallers
    <2>13. IsState(t) /\ Inside(M, s, t) BY <1>1 DEF At
    <2>14. IsBuiltin(t, call, id) BY <2>13 DEF Inside
    <2> HIDE DEF q, args
    <2>2. IsState(t) /\ At(M, s, h, q) /\ IsBuiltin(t, call, id) BY <2>1, <2>12, <2>13, <2>14 DEF args
    <2>3. PICK v : Calls(q, f, this, <<a>>, Ok(v, x)) /\ Later(M, q, v) /\ v.objs = g BY <2>2 DEF Acts
    <2>4. Finishes_FunctionBuiltin(q, call, "call", f, args, Undefined) /\ FunctionBuiltin(q, call, "call", f, args, Undefined) = Ok(v, x)
      <3>1. Finishes_FunctionBuiltin(q, call, "call", f, args, Undefined) BY <1>0, <2>3, FunctionBuiltin_Finishes DEF Calls, Inner_Finishes_Call
      <3> QED BY <1>0, <2>3, <3>1, FunctionBuiltin_Is DEF Calls, Inner_Call
    <2>5. id[1] = "Function" /\ id[2] = "call" OBVIOUS
    <2>6. Finishes_CallBuiltin(q, call, id, f, args, Undefined) BY <2>4, <2>5, CallBuiltin_Finishes DEF Inner_Finishes_FunctionBuiltin
    <2>7. CallBuiltin(q, call, id, f, args, Undefined) = Ok(v, x) BY <2>4, <2>5, <2>6, CallBuiltin_Is DEF Inner_FunctionBuiltin
    <2>8. IsState(v) /\ v.realmId = t.realmId
      <3>1. PICK b, c, d : v = [q EXCEPT !.objs = b, !.envs = c, !.envsHeld = d] BY <2>3 DEF Later
      <3>2. IsState(q) /\ q.realmId = t.realmId BY <2>1, <2>2, CallersSame DEF At
      <3> QED BY <2>3, <3>1, <3>2 DEF Later, IsState
    <2>9. Calls(t, call, f, args, Ok(WithCallers(v, t.callers), x)) BY <2>2, <2>6, <2>7, <2>8, BuiltinCalls DEF q
    <2>10. Later(M, t, WithCallers(v, t.callers)) BY <2>1, <2>2, <2>3, LaterCallers DEF q
    <2>11. WithCallers(v, t.callers).objs = g BY <2>3, <2>8, CallersSame
    <2> QED BY <2>9, <2>10, <2>11
  <1> QED BY <1>1 DEF Acts
====
