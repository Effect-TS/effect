---- MODULE YieldWith ----
EXTENDS Heaps, YieldWithCode
\* fiber.yieldWith(value) keeps the value in _yielded, changes nothing else, and gives Yield.
THEOREM YieldWithIs ==
  ASSUME NEW s, NEW f, NEW env, NEW fiber, NEW v, NEW yield, IsState(s), IsFunction(s, f, YieldWith.UniqueFormalParameters, YieldWith.FunctionBody, env),
         IsValue(v), HasField(s, fiber, Name__yielded), Var({}, s, env, Name_Yield, yield)
  PROVE  Calls(s, f, fiber, <<v>>, Ok(SetField(s, fiber, Name__yielded, v), yield))
  <1> DEFINE k == Name__yielded
             list == YieldWith_body_from_1
  <1>1. IsFunction(s, f, YieldWith_parameter_from_1, YieldWith_body, env) /\ YieldWith_body.FunctionStatementList = list /\ IsValue(fiber) /\ IsSeq(<<v>>) /\ Arg(<<v>>, 1) = v
    BY YieldWith_Syntax, OneArgument DEF HasField, IsIn, Arg
  <1>0. Within({}, s) BY DEF Within
  <1>2. PICK t, ctx : /\ Starting({}, s, f, fiber, <<v>>, YieldWith_parameter_from_1, env, {}, {}, t, ctx)
                      /\ \A u, x : Inside({}, s, u) /\ AllEnd(t, ctx, list, u, x) => Calls(s, f, fiber, <<v>>, Ok(After(s, u), x))
    BY <1>0, <1>1, YieldWith_Code, FunctionRuns
  <1>3. /\ Inside({}, s, t) /\ IsState(t) /\ t.objs = s.objs /\ t.envsHeld = s.envsHeld /\ This(t, ctx.lex, fiber) /\ IsFunction(t, ctx.fn, YieldWith_parameter_from_1, YieldWith_body, env)
        /\ Var({}, t, ctx.lex, Name_value, v) /\ Var({}, t, ctx.lex, Name_Yield, yield) /\ HasField(t, fiber, k)
    BY <1>1, <1>2, YieldWith_Code, YieldWith_Names, SameObjects DEF Starting, Inside
  <1> DEFINE u == SetField(t, fiber, k, v)
  <1>4. IsState(u) /\ Inside({}, s, u) /\ Later({}, t, u) /\ u.envsHeld = s.envsHeld /\ Writes(t, fiber, Str(k), v, u)
    BY <1>3, YieldWith_Names, FieldWritten, InsideNext
  <1> HIDE DEF u
  <1>5. Goes(t, ctx, YieldWith_body_1, u)
    <2>1. Points(t, ctx, YieldWith_body_1_of_to, t, fiber, Str(k)) BY <1>3, YieldWith_Syntax, GivesThis, PointsName
    <2>2. Gives(t, ctx, YieldWith_body_1_of_value, t, v) BY <1>3, YieldWith_Syntax, GivesName
    <2>3. Gives(t, ctx, YieldWith_body_1_of, u, v) BY <1>4, <2>1, <2>2, YieldWith_Syntax, GivesWritten
    <2> QED BY <2>3, YieldWith_Syntax, ExpressionGoes
  <1>6. Ends(u, ctx, YieldWith_body_2, u, yield)
    <2>1. Var({}, u, ctx.lex, Name_Yield, yield) /\ IsPlain(u, ctx) BY <1>3, <1>4, VarStays, FunctionIsPlain DEF Later
    <2> QED BY <2>1, YieldWith_Syntax, GivesName, ReturnEnds
  <1>7. AllEnd(t, ctx, list, u, yield) BY <1>5, <1>6, YieldWith_Syntax, FirstEnds, RestEnds
  <1>8. After(s, u) = SetField(s, fiber, k, v) BY <1>3, <1>4, WroteOnly DEF u
  <1> QED BY <1>2, <1>4, <1>7, <1>8
\* yieldWith, as those who call it use it.
IsYieldWith(M, s, f, env, yield) == IsFunction(s, f, YieldWith.UniqueFormalParameters, YieldWith.FunctionBody, env) /\ Var(M, s, env, Name_Yield, yield)
THEOREM YieldWithActs ==
  ASSUME NEW M, NEW s, NEW f, NEW env, NEW fiber, NEW v, NEW yield, NEW w, IsState(s), IsYieldWith(M, s, f, env, yield), IsState(w), HasField(w, fiber, Name__yielded), IsValue(v)
  PROVE  Acts(M, s, w.objs, f, fiber, <<v>>, SetField(w, fiber, Name__yielded, v).objs, yield)
  <1>1. ASSUME NEW t, At(M, s, w.objs, t) PROVE \E u : Calls(t, f, fiber, <<v>>, Ok(u, yield)) /\ Later(M, t, u) /\ u.objs = SetField(w, fiber, Name__yielded, v).objs
    <2>1. IsState(t) /\ t.objs = w.objs BY <1>1 DEF At
    <2>2. IsFunction(t, f, YieldWith.UniqueFormalParameters, YieldWith.FunctionBody, env) /\ Var({}, t, env, Name_Yield, yield) BY <1>1, Deeper, VarAny DEF IsYieldWith
    <2>3. HasField(t, fiber, Name__yielded) BY <2>1, SameObjects
    <2>4. PICK u : u = SetField(t, fiber, Name__yielded, v) OBVIOUS
    <2>5. Calls(t, f, fiber, <<v>>, Ok(u, yield)) BY <2>1, <2>2, <2>3, <2>4, YieldWithIs
    <2>6. Later(M, t, u) BY <2>1, <2>3, <2>4, YieldWith_Names, FieldWritten, LaterMore
    <2>7. u.objs = SetField(w, fiber, Name__yielded, v).objs
      <3>1. SetField(t, fiber, Name__yielded, v) = [t EXCEPT !.objs = SetField(w, fiber, Name__yielded, v).objs] BY <2>1, SameObjects
      <3> QED BY <2>1, <2>4, <3>1 DEF IsState
    <2> QED BY <2>5, <2>6, <2>7
  <1>2. IsValue(yield) BY VarFound DEF IsYieldWith
  <1> QED BY <1>1, <1>2 DEF Acts
====
