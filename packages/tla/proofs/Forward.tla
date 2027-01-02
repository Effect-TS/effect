---- MODULE Forward ----
\* Effects and continuations that only pass on to a function they hold, or to what they hold.
EXTENDS Heaps, ReturnPayloadCode, AndThenCode, OnFailureCode, SuspendEffectCode, WithFiberCode

\* const f = ...; return f(...), where the first gives go without a change.
THEOREM HeldCalled ==
  ASSUME NEW M, NEW s, NEW g, NEW t, NEW ctx, NEW list, NEW d, NEW rest, NEW r, NEW c, NEW go, NEW args, NEW h, NEW x,
         IsState(s), At(M, s, g, t), OfCode(M, s, ctx.lex), \A k, w : At(M, s, k, w) => IsPlain(w, ctx), list # <<>>, Head(list) = d, Tail(list) = rest, rest # <<>>, Head(rest) = r, Tail(rest) = <<>>,
         IsVariable(d), VarValue(d) # None, IsAnonymousFunctionDefinition(VarValue(d)) = FALSE, Waits(t, ctx.lex, VarName(d), TRUE), Gives(t, ctx, VarValue(d), t, go),
         r.type = "ReturnStatement", r.Expression = c, c # None, c.type = "CallExpression", c.isTail = FALSE, c.CallExpression.type = "IdentifierReference", c.CallExpression.strict = TRUE, c.CallExpression.name = VarName(d), VarName(d) # N("eval"),
         \A w : Carries(M, t, ctx.lex, w, ctx.lex, {VarName(d)}) => GivesArgs(w, ctx, c.Arguments, <<>>, w, args),
         Acts(M, s, g, go, Undefined, args, h, x)
  PROVE  \E u : At(M, s, h, u) /\ AllEnd(t, ctx, list, u, x)
  <1>1. IsState(t) /\ t.objs = g /\ Later(M, t, t) BY LaterSelf, LaterMore DEF At
  <1>2. PICK w : Goes(t, ctx, d, w) /\ At(M, s, g, w) /\ Var(M, w, ctx.lex, VarName(d), go) /\ (\A e : Carries(M, t, e, w, e, {VarName(d)})) BY <1>1, VariableAt
  <1>3. PICK u : Calls(w, go, Undefined, args, Ok(u, x)) /\ Later(M, w, u) /\ u.objs = h /\ IsValue(x) BY <1>2 DEF Acts
  <1>4. GivesArgs(w, ctx, c.Arguments, <<>>, w, args) BY <1>2
  <1>5. Gives(w, ctx, c, u, x) BY <1>2, <1>3, <1>4, GivesCall
  <1>6. At(M, s, h, u) BY <1>2, <1>3, AtStays
  <1>7. IsPlain(u, ctx) BY <1>6
  <1>8. AllEnd(w, ctx, rest, u, x) BY <1>5, <1>7, ReturnEnds, FirstEnds
  <1> QED BY <1>2, <1>6, <1>8, RestEnds

\* What flatMap and andThen put on the stack: payload is called with the value, and what it gives goes on.
IsAndThen(s, f, env) == IsFunction(s, f, AndThen.FormalParameters, AndThen.FunctionBody, env)
THEOREM AndThenActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW frame, NEW args, NEW value, NEW go, NEW h, NEW x, IsState(s), Within(M, s), IsAndThen(s, f, env), IsSeq(args), Arg(args, 1) = value, IsValue(value),
         Sees(M, s, g, frame, Str(Name_payload), go), Acts(M, s, g, go, Undefined, <<value>>, h, x)
  PROVE  Acts(M, s, g, f, frame, args, h, x)
  <1> DEFINE list == AndThen_body_from_1
             params == AndThen_parameter_from_1
             read == AndThen_body_1_BindingList_1_Initializer
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, frame, args, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, AndThen_body, env) /\ AndThen_body.FunctionStatementList = list BY <1>1, Deeper, AndThen_Syntax DEF At, IsAndThen
    <2>2. Sees(M, t, g, frame, Str(Name_payload), go) /\ Acts(M, t, g, go, Undefined, <<value>>, h, x) BY <1>1, Deeper
    <2>3. IsValue(frame) BY <1>1, ReadsOfObject DEF Sees, IsIn
    <2>4. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ OfCode(M, t, ctx.lex) /\ This(b, ctx.lex, frame) /\ (\A y \in {Name_f} : Waits(b, ctx.lex, y, TRUE))
                        /\ (\A i \in 1..Len(params) : IsValue(Arg(args, i)) => Var(M, b, ctx.lex, NameOf(params[i]), Arg(args, i)))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, frame, args, Ok(After(t, u), v))) BY <2>1, <2>3, AndThen_Code, FunctionAt
    <2>5. Waits(b, ctx.lex, Name_f, TRUE) /\ Var(M, b, ctx.lex, Name_value, value) BY <2>4, AndThen_Code
    <2>6. Gives(b, ctx, read, b, go)
      <3>1. Points(b, ctx, read, b, frame, Str(Name_payload)) BY <2>4, AndThen_Syntax, GivesThis, PointsName
      <3>2. Reads(b, frame, Str(Name_payload), go) BY <2>2, <2>4 DEF Sees
      <3> QED BY <3>1, <3>2, GivesProperty
    <2>7. ASSUME NEW w, Carries(M, b, ctx.lex, w, ctx.lex, {Name_f}) PROVE GivesArgs(w, ctx, AndThen_body_2_of_arg_from_1, <<>>, w, <<value>>)
      <3>1. Gives(w, ctx, AndThen_body_2_of_arg_1, w, value) BY <2>5, <2>7, AndThen_Names, AndThen_Syntax, GivesName DEF Carries
      <3> QED BY <3>1, AndThen_Syntax, ArgsOne
    <2>8. \A k, w : At(M, t, k, w) => IsPlain(w, ctx) BY <2>1, <2>4, Deeper, FunctionIsPlain
    <2>9. Name_f # N("eval") BY DEF Name_f, N
    <2>10. PICK u : At(M, t, h, u) /\ AllEnd(b, ctx, list, u, x) BY <2>1, <2>2, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, AndThen_Syntax, HeldCalled
    <2> QED BY <2>1, <2>4, <2>10, AfterAt
  <1> QED BY <1>1 DEF Acts
\* The same for the failures that matchCauseEffect handles.
IsOnFailure(s, f, env) == IsFunction(s, f, OnFailure.UniqueFormalParameters, OnFailure.FunctionBody, env)
THEOREM OnFailureActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW frame, NEW args, NEW cause, NEW go, NEW h, NEW x, IsState(s), Within(M, s), IsOnFailure(s, f, env), IsSeq(args), Arg(args, 1) = cause, IsValue(cause),
         Sees(M, s, g, frame, Str(Name_onFailure), go), Acts(M, s, g, go, Undefined, <<cause>>, h, x)
  PROVE  Acts(M, s, g, f, frame, args, h, x)
  <1> DEFINE list == OnFailure_body_from_1
             params == OnFailure_parameter_from_1
             read == OnFailure_body_1_BindingList_1_Initializer
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, frame, args, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, OnFailure_body, env) /\ OnFailure_body.FunctionStatementList = list BY <1>1, Deeper, OnFailure_Syntax DEF At, IsOnFailure
    <2>2. Sees(M, t, g, frame, Str(Name_onFailure), go) /\ Acts(M, t, g, go, Undefined, <<cause>>, h, x) BY <1>1, Deeper
    <2>3. IsValue(frame) BY <1>1, ReadsOfObject DEF Sees, IsIn
    <2>4. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ OfCode(M, t, ctx.lex) /\ This(b, ctx.lex, frame) /\ (\A y \in {Name_f} : Waits(b, ctx.lex, y, TRUE))
                        /\ (\A i \in 1..Len(params) : IsValue(Arg(args, i)) => Var(M, b, ctx.lex, NameOf(params[i]), Arg(args, i)))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, frame, args, Ok(After(t, u), v))) BY <2>1, <2>3, OnFailure_Code, FunctionAt
    <2>5. Waits(b, ctx.lex, Name_f, TRUE) /\ Var(M, b, ctx.lex, Name_cause, cause) BY <2>4, OnFailure_Code
    <2>6. Gives(b, ctx, read, b, go)
      <3>1. Points(b, ctx, read, b, frame, Str(Name_onFailure)) BY <2>4, OnFailure_Syntax, GivesThis, PointsName
      <3>2. Reads(b, frame, Str(Name_onFailure), go) BY <2>2, <2>4 DEF Sees
      <3> QED BY <3>1, <3>2, GivesProperty
    <2>7. ASSUME NEW w, Carries(M, b, ctx.lex, w, ctx.lex, {Name_f}) PROVE GivesArgs(w, ctx, OnFailure_body_2_of_arg_from_1, <<>>, w, <<cause>>)
      <3>1. Gives(w, ctx, OnFailure_body_2_of_arg_1, w, cause) BY <2>5, <2>7, OnFailure_Names, OnFailure_Syntax, GivesName DEF Carries
      <3> QED BY <3>1, OnFailure_Syntax, ArgsOne
    <2>8. \A k, w : At(M, t, k, w) => IsPlain(w, ctx) BY <2>1, <2>4, Deeper, FunctionIsPlain
    <2>9. Name_f # N("eval") BY DEF Name_f, N
    <2>10. PICK u : At(M, t, h, u) /\ AllEnd(b, ctx, list, u, x) BY <2>1, <2>2, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, OnFailure_Syntax, HeldCalled
    <2> QED BY <2>1, <2>4, <2>10, AfterAt
  <1> QED BY <1>1 DEF Acts
\* What as puts on the stack: payload goes on, whatever the value is.
IsReturnPayload(s, f, env) == IsFunction(s, f, ReturnPayload.FormalParameters, ReturnPayload.FunctionBody, env)
THEOREM ReturnPayloadActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW frame, NEW args, NEW x, IsState(s), Within(M, s), IsReturnPayload(s, f, env), IsSeq(args), IsValue(x), Sees(M, s, g, frame, Str(Name_payload), x)
  PROVE  Acts(M, s, g, f, frame, args, g, x)
  <1> DEFINE list == ReturnPayload_body_from_1
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, frame, args, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = g
    <2>1. IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, <<>>, ReturnPayload_body, env) /\ ReturnPayload_body.FunctionStatementList = list BY <1>1, Deeper, ReturnPayload_Syntax DEF At, IsReturnPayload
    <2>2. Reads(t, frame, Str(Name_payload), x) /\ IsValue(frame) BY <1>1, ReadsOfObject DEF Sees, IsIn
    <2>3. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ This(b, ctx.lex, frame)
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, frame, args, Ok(After(t, u), v))) BY <2>1, <2>2, ReturnPayload_Code, FunctionAt
    <2>4. Gives(b, ctx, ReturnPayload_body_1_of, b, x)
      <3>1. Points(b, ctx, ReturnPayload_body_1_of, b, frame, Str(Name_payload)) BY <2>3, ReturnPayload_Syntax, GivesThis, PointsName
      <3>2. Reads(b, frame, Str(Name_payload), x)
        <4>1. Sees(M, t, g, frame, Str(Name_payload), x) BY <1>1, Deeper
        <4> QED BY <2>3, <4>1 DEF Sees
      <3> QED BY <3>1, <3>2, GivesProperty
    <2>5. IsPlain(b, ctx) BY <2>1, <2>3, Deeper, FunctionIsPlain
    <2>6. AllEnd(b, ctx, list, b, x) BY <2>4, <2>5, ReturnPayload_Syntax, ReturnEnds, FirstEnds
    <2> QED BY <2>1, <2>3, <2>6, AfterAt
  <1> QED BY <1>1 DEF Acts
\* suspend(evaluate): the run loop calls evaluate, and what it gives is the effect that goes on.
IsSuspend(M, s, f, env, args) == IsFunction(s, f, SuspendEffect.UniqueFormalParameters, SuspendEffect.FunctionBody, env) /\ Var(M, s, env, Name_args, args) /\ IsPropertyKey(args)
THEOREM SuspendActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW held, NEW effect, NEW args, NEW go, NEW h, NEW x, IsState(s), Within(M, s), IsSuspend(M, s, f, env, held), IsSeq(args),
         Sees(M, s, g, effect, held, go), Acts(M, s, g, go, Undefined, <<>>, h, x)
  PROVE  Acts(M, s, g, f, effect, args, h, x)
  <1> DEFINE list == SuspendEffect_body_from_1
             params == SuspendEffect_parameter_from_1
             read == SuspendEffect_body_1_BindingList_1_Initializer
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, effect, args, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, SuspendEffect_body, env) /\ SuspendEffect_body.FunctionStatementList = list /\ Var(M, t, env, Name_args, held) /\ IsPropertyKey(held)
      BY <1>1, Deeper, SuspendEffect_Syntax DEF At, IsSuspend
    <2>2. Sees(M, t, g, effect, held, go) /\ Acts(M, t, g, go, Undefined, <<>>, h, x) BY <1>1, Deeper
    <2>3. IsValue(effect) BY <1>1, ReadsOfObject DEF Sees, IsIn
    <2>4. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ OfCode(M, t, ctx.lex) /\ This(b, ctx.lex, effect) /\ (\A y \in {Name_thunk} : Waits(b, ctx.lex, y, TRUE))
                        /\ (\A y, v : y \notin {Name_thunk} \cup {} /\ (\A i \in 1..Len(params) : y # NameOf(params[i])) /\ Var(M, t, env, y, v) => Var(M, b, ctx.lex, y, v))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, effect, args, Ok(After(t, u), v))) BY <2>1, <2>3, SuspendEffect_Code, FunctionAt
    <2>5. Waits(b, ctx.lex, Name_thunk, TRUE) /\ Var(M, b, ctx.lex, Name_args, held) BY <2>1, <2>4, SuspendEffect_Code, SuspendEffect_Names
    <2>6. Gives(b, ctx, read, b, go)
      <3>1. Gives(b, ctx, SuspendEffect_body_1_BindingList_1_Initializer_object, b, effect) /\ Gives(b, ctx, SuspendEffect_body_1_BindingList_1_Initializer_of, b, held) BY <2>4, <2>5, SuspendEffect_Syntax, GivesName, GivesThis
      <3>2. Points(b, ctx, read, b, effect, held) BY <2>1, <3>1, SuspendEffect_Syntax, PointsKey
      <3>3. Reads(b, effect, held, go) BY <2>2, <2>4 DEF Sees
      <3> QED BY <3>2, <3>3, GivesProperty
    <2>7. \A w : GivesArgs(w, ctx, <<>>, <<>>, w, <<>>) BY ArgsNone
    <2>8. \A k, w : At(M, t, k, w) => IsPlain(w, ctx) BY <2>1, <2>4, Deeper, FunctionIsPlain
    <2>9. Name_thunk # N("eval") BY DEF Name_thunk, N
    <2>10. PICK u : At(M, t, h, u) /\ AllEnd(b, ctx, list, u, x) BY <2>1, <2>2, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, SuspendEffect_Syntax, HeldCalled
    <2> QED BY <2>1, <2>4, <2>10, AfterAt
  <1> QED BY <1>1 DEF Acts
\* withFiber(evaluate): the same with the fiber, and with the effect as this.
IsWithFiber(M, s, f, env, args) == IsFunction(s, f, WithFiber.UniqueFormalParameters, WithFiber.FunctionBody, env) /\ Var(M, s, env, Name_args, args) /\ IsPropertyKey(args)
THEOREM WithFiberActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW held, NEW effect, NEW args, NEW fiber, NEW go, NEW h, NEW x, IsState(s), Within(M, s), IsWithFiber(M, s, f, env, held), IsSeq(args), Arg(args, 1) = fiber, IsValue(fiber),
         Sees(M, s, g, effect, held, go), Acts(M, s, g, go, effect, <<fiber>>, h, x)
  PROVE  Acts(M, s, g, f, effect, args, h, x)
  <1> DEFINE list == WithFiber_body_from_1
             params == WithFiber_parameter_from_1
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, effect, args, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, WithFiber_body, env) /\ WithFiber_body.FunctionStatementList = list /\ Var(M, t, env, Name_args, held) /\ IsPropertyKey(held)
      BY <1>1, Deeper, WithFiber_Syntax DEF At, IsWithFiber
    <2>2. Sees(M, t, g, effect, held, go) /\ Acts(M, t, g, go, effect, <<fiber>>, h, x) BY <1>1, Deeper
    <2>3. IsValue(effect) BY <1>1, ReadsOfObject DEF Sees, IsIn
    <2>4. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ This(b, ctx.lex, effect) /\ (\A i \in 1..Len(params) : IsValue(Arg(args, i)) => Var(M, b, ctx.lex, NameOf(params[i]), Arg(args, i)))
                        /\ (\A y, v : y \notin {} \cup {} /\ (\A i \in 1..Len(params) : y # NameOf(params[i])) /\ Var(M, t, env, y, v) => Var(M, b, ctx.lex, y, v))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, effect, args, Ok(After(t, u), v))) BY <2>1, <2>3, WithFiber_Code, FunctionAt
    <2>5. Var(M, b, ctx.lex, Name_fiber, fiber) /\ Var(M, b, ctx.lex, Name_args, held) BY <2>1, <2>4, WithFiber_Code, WithFiber_Names
    <2>6. PICK u : Calls(b, go, effect, <<fiber>>, Ok(u, x)) /\ Later(M, b, u) /\ u.objs = h /\ IsValue(x) BY <2>2, <2>4 DEF Acts
    <2>7. Gives(b, ctx, WithFiber_body_1_of, u, x)
      <3>1. Gives(b, ctx, WithFiber_body_1_of_callee_object, b, effect) /\ Gives(b, ctx, WithFiber_body_1_of_callee_of, b, held) /\ Gives(b, ctx, WithFiber_body_1_of_arg_1, b, fiber) BY <2>4, <2>5, WithFiber_Syntax, GivesName, GivesThis
      <3>2. Points(b, ctx, WithFiber_body_1_of_callee, b, effect, held) BY <2>1, <3>1, WithFiber_Syntax, PointsKey
      <3>3. Reads(b, effect, held, go) BY <2>2, <2>4 DEF Sees
      <3>4. GivesArgs(b, ctx, WithFiber_body_1_of_arg_from_1, <<>>, b, <<fiber>>) BY <3>1, WithFiber_Syntax, ArgsOne
      <3> QED BY <2>6, <3>2, <3>3, <3>4, WithFiber_Syntax, GivesMethod
    <2>8. At(M, t, h, u) BY <2>1, <2>4, <2>6, AtStays
    <2>9. IsPlain(u, ctx) BY <2>1, <2>4, <2>8, Deeper, FunctionIsPlain
    <2>10. AllEnd(b, ctx, list, u, x) BY <2>7, <2>9, WithFiber_Syntax, ReturnEnds, FirstEnds
    <2> QED BY <2>1, <2>4, <2>8, <2>10, AfterAt
  <1> QED BY <1>1 DEF Acts
====
