---- MODULE Sync ----
\* sync(thunk) and withFiberSucceed(evaluate): the run loop calls the function, and its value goes on.
EXTENDS HandOn, WithFiberSucceedCode

\* What evaluate can use: itself, and the names args, contA and exitSucceed.
IsSync(M, s, f, env, args, contA, exitSucceed) ==
  IsFunction(s, f, SyncEffect.UniqueFormalParameters, SyncEffect.FunctionBody, env) /\ Var(M, s, env, Name_args, args) /\ Var(M, s, env, Name_contA, contA) /\ Var(M, s, env, Name_exitSucceed, exitSucceed) /\ IsPropertyKey(args) /\ IsPropertyKey(contA)
LEMMA SyncHandsOn == IsHandOn(SyncEffect_body_from_3, SyncEffect_body_3_BindingList_1_Initializer_callee_object)
  <1>1. /\ SyncEffect_body_4_of_then_arg_2 = SyncEffect_body_3_BindingList_1_Initializer_callee_object /\ SyncEffect_body_4_of_else_callee_object = SyncEffect_body_3_BindingList_1_Initializer_callee_object
    BY DEF SyncEffect_body_4_of_then_arg_2, SyncEffect_body_4_of_else_callee_object, SyncEffect_body_3_BindingList_1_Initializer_callee_object
  <1> QED BY <1>1, SyncEffect_Syntax DEF IsHandOn, MethodOf, Ident
THEOREM SyncActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW args, NEW contA, NEW exitSucceed, NEW effect, NEW given, NEW fiber, NEW thunk, NEW g1, NEW value, NEW getCont, NEW g2, NEW cont, NEW h, NEW x,
         IsState(s), Within(M, s), IsSync(M, s, f, env, args, contA, exitSucceed), IsSeq(given), Arg(given, 1) = fiber, IsValue(fiber),
         Sees(M, s, g, effect, args, thunk), Acts(M, s, g, thunk, Undefined, <<>>, g1, value),
         Sees(M, s, g1, fiber, Str(Name_getCont), getCont), Acts(M, s, g1, getCont, fiber, <<contA>>, g2, cont), HandsOver(M, s, g2, cont, contA, exitSucceed, value, fiber, h, x)
  PROVE  Acts(M, s, g, f, effect, given, h, x)
  <1> DEFINE list == SyncEffect_body_from_1
             params == SyncEffect_parameter_from_1
             read == SyncEffect_body_1_BindingList_1_Initializer
             call == SyncEffect_body_2_BindingList_1_Initializer
             p == SyncEffect_body_3_BindingList_1_Initializer_callee_object
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, effect, given, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. /\ IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, SyncEffect_body, env) /\ SyncEffect_body.FunctionStatementList = list
          /\ Var(M, t, env, Name_args, args) /\ Var(M, t, env, Name_contA, contA) /\ Var(M, t, env, Name_exitSucceed, exitSucceed) /\ IsPropertyKey(args) /\ IsPropertyKey(contA)
      BY <1>1, Deeper, SyncEffect_Syntax DEF At, IsSync
    <2>2. /\ Sees(M, t, g, effect, args, thunk) /\ Acts(M, t, g, thunk, Undefined, <<>>, g1, value)
          /\ Sees(M, t, g1, fiber, Str(Name_getCont), getCont) /\ Acts(M, t, g1, getCont, fiber, <<contA>>, g2, cont) BY <1>1, Deeper
    <2>3. HandsOver(M, t, g2, cont, contA, exitSucceed, value, fiber, h, x) BY <1>1, HandsOverDeeper
    <2>4. IsValue(effect) BY <1>1, ReadsOfObject DEF Sees, IsIn
    <2>5. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ OfCode(M, t, ctx.lex) /\ This(b, ctx.lex, effect) /\ (\A y \in {Name_thunk, Name_value, Name_cont} : Waits(b, ctx.lex, y, TRUE))
                        /\ (\A i \in 1..Len(params) : IsValue(Arg(given, i)) => Var(M, b, ctx.lex, NameOf(params[i]), Arg(given, i)))
                        /\ (\A y, v : y \notin {Name_thunk, Name_value, Name_cont} \cup {} /\ (\A i \in 1..Len(params) : y # NameOf(params[i])) /\ Var(M, t, env, y, v) => Var(M, b, ctx.lex, y, v))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, effect, given, Ok(After(t, u), v))) BY <2>1, <2>4, SyncEffect_Code, FunctionAt
    <2>6. /\ Waits(b, ctx.lex, Name_thunk, TRUE) /\ Waits(b, ctx.lex, Name_value, TRUE) /\ Waits(b, ctx.lex, Name_cont, TRUE) /\ Var(M, b, ctx.lex, Name_fiber, fiber)
          /\ Var(M, b, ctx.lex, Name_args, args) /\ Var(M, b, ctx.lex, Name_contA, contA) /\ Var(M, b, ctx.lex, Name_exitSucceed, exitSucceed) BY <2>1, <2>5, SyncEffect_Code, SyncEffect_Names
    <2>7. \A k, w : At(M, t, k, w) => IsPlain(w, ctx) BY <2>1, <2>5, Deeper, FunctionIsPlain
    \* const thunk = this[args]
    <2>8. Gives(b, ctx, read, b, thunk)
      <3>1. Gives(b, ctx, SyncEffect_body_1_BindingList_1_Initializer_object, b, effect) /\ Gives(b, ctx, SyncEffect_body_1_BindingList_1_Initializer_of, b, args) BY <2>5, <2>6, SyncEffect_Syntax, GivesName, GivesThis
      <3>2. Points(b, ctx, read, b, effect, args) BY <2>1, <3>1, SyncEffect_Syntax, PointsKey
      <3>3. Reads(b, effect, args, thunk) BY <2>2, <2>5 DEF Sees
      <3> QED BY <3>2, <3>3, GivesProperty
    <2>9. PICK c : /\ Goes(b, ctx, SyncEffect_body_1, c) /\ At(M, t, g, c) /\ Var(M, c, ctx.lex, Name_thunk, thunk) /\ (\A d : Carries(M, b, d, c, d, {Name_thunk}))
                   /\ Waits(c, ctx.lex, Name_value, TRUE) /\ Waits(c, ctx.lex, Name_cont, TRUE)
      <3>1. Later(M, b, b) /\ b.objs = g BY <2>5, LaterSelf DEF At
      <3>2. /\ IsVariable(SyncEffect_body_1) /\ VarValue(SyncEffect_body_1) = read /\ read # None /\ IsAnonymousFunctionDefinition(read) = FALSE /\ VarName(SyncEffect_body_1) = Name_thunk
            /\ Name_value # Name_thunk /\ Name_cont # Name_thunk
        BY SyncEffect_Syntax, SyncEffect_Names
      <3> QED BY <2>1, <2>5, <2>6, <2>8, <3>1, <3>2, VariableAt
    \* const value = thunk()
    <2>10. PICK u : Gives(c, ctx, call, u, value) /\ Later(M, c, u) /\ u.objs = g1
      <3>1. PICK u : Calls(c, thunk, Undefined, <<>>, Ok(u, value)) /\ Later(M, c, u) /\ u.objs = g1 /\ IsValue(value) BY <2>2, <2>9 DEF Acts
      <3>2. GivesArgs(c, ctx, <<>>, <<>>, c, <<>>) BY ArgsNone
      <3>3. Name_thunk # N("eval") BY DEF Name_thunk, N
      <3>4. Gives(c, ctx, call, u, value) BY <2>9, <3>1, <3>2, <3>3, SyncEffect_Syntax, GivesCall
      <3> QED BY <3>1, <3>4
    <2>11. PICK d : /\ Goes(c, ctx, SyncEffect_body_2, d) /\ At(M, t, g1, d) /\ Var(M, d, ctx.lex, Name_value, value) /\ (\A e : Carries(M, c, e, d, e, {Name_value})) /\ Waits(d, ctx.lex, Name_cont, TRUE)
      <3>1. /\ IsVariable(SyncEffect_body_2) /\ VarValue(SyncEffect_body_2) = call /\ call # None /\ IsAnonymousFunctionDefinition(call) = FALSE /\ VarName(SyncEffect_body_2) = Name_value /\ Name_cont # Name_value
        BY SyncEffect_Syntax, SyncEffect_Names
      <3> QED BY <2>1, <2>5, <2>9, <2>10, <3>1, VariableAt
    <2>12. Var(M, d, ctx.lex, Name_fiber, fiber) /\ Var(M, d, ctx.lex, Name_contA, contA) /\ Var(M, d, ctx.lex, Name_exitSucceed, exitSucceed)
      <3>1. Carries(M, b, ctx.lex, c, ctx.lex, {Name_thunk}) /\ Carries(M, c, ctx.lex, d, ctx.lex, {Name_value}) BY <2>9, <2>11
      <3>2. Name_fiber \notin {Name_thunk, Name_value} /\ Name_contA \notin {Name_thunk, Name_value} /\ Name_exitSucceed \notin {Name_thunk, Name_value} BY SyncEffect_Names
      <3> QED BY <2>6, <3>1, <3>2 DEF Carries
    <2>13. ASSUME NEW w, Carries(M, d, ctx.lex, w, ctx.lex, {Name_cont}) PROVE Gives(w, ctx, p, w, fiber) BY <2>12, <2>13, SyncEffect_Syntax, SyncEffect_Names, GivesName DEF Carries
    <2>14. Name_cont # Name_contA /\ Name_cont # Name_value /\ Name_cont # Name_exitSucceed BY SyncEffect_Names
    <2>15. PICK u : At(M, t, h, u) /\ AllEnd(d, ctx, SyncEffect_body_from_3, u, x) BY <2>1, <2>2, <2>3, <2>5, <2>7, <2>11, <2>12, <2>13, <2>14, SyncHandsOn, HandOnEnds
    <2>16. AllEnd(b, ctx, list, u, x)
      <3>1. AllEnd(c, ctx, SyncEffect_body_from_2, u, x) BY <2>11, <2>15, SyncEffect_Syntax, RestEnds
      <3> QED BY <2>9, <3>1, SyncEffect_Syntax, RestEnds
    <2> QED BY <2>1, <2>5, <2>15, <2>16, AfterAt
  <1>2. IsValue(x) BY DEF HandsOver, Acts
  <1> QED BY <1>1, <1>2 DEF Acts

IsWithFiberSucceed(M, s, f, env, args, contA, exitSucceed) ==
  IsFunction(s, f, WithFiberSucceed.UniqueFormalParameters, WithFiberSucceed.FunctionBody, env) /\ Var(M, s, env, Name_args, args) /\ Var(M, s, env, Name_contA, contA) /\ Var(M, s, env, Name_exitSucceed, exitSucceed) /\ IsPropertyKey(args) /\ IsPropertyKey(contA)
LEMMA WithFiberSucceedHandsOn == IsHandOn(WithFiberSucceed_body_from_2, WithFiberSucceed_body_2_BindingList_1_Initializer_callee_object)
  <1>1. /\ WithFiberSucceed_body_3_of_then_arg_2 = WithFiberSucceed_body_2_BindingList_1_Initializer_callee_object /\ WithFiberSucceed_body_3_of_else_callee_object = WithFiberSucceed_body_2_BindingList_1_Initializer_callee_object
    BY DEF WithFiberSucceed_body_3_of_then_arg_2, WithFiberSucceed_body_3_of_else_callee_object, WithFiberSucceed_body_2_BindingList_1_Initializer_callee_object
  <1> QED BY <1>1, WithFiberSucceed_Syntax DEF IsHandOn, MethodOf, Ident
THEOREM WithFiberSucceedActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW args, NEW contA, NEW exitSucceed, NEW effect, NEW given, NEW fiber, NEW evaluate, NEW g1, NEW value, NEW getCont, NEW g2, NEW cont, NEW h, NEW x,
         IsState(s), Within(M, s), IsWithFiberSucceed(M, s, f, env, args, contA, exitSucceed), IsSeq(given), Arg(given, 1) = fiber, IsValue(fiber),
         Sees(M, s, g, effect, args, evaluate), Acts(M, s, g, evaluate, effect, <<fiber>>, g1, value),
         Sees(M, s, g1, fiber, Str(Name_getCont), getCont), Acts(M, s, g1, getCont, fiber, <<contA>>, g2, cont), HandsOver(M, s, g2, cont, contA, exitSucceed, value, fiber, h, x)
  PROVE  Acts(M, s, g, f, effect, given, h, x)
  <1> DEFINE list == WithFiberSucceed_body_from_1
             params == WithFiberSucceed_parameter_from_1
             call == WithFiberSucceed_body_1_BindingList_1_Initializer
             p == WithFiberSucceed_body_2_BindingList_1_Initializer_callee_object
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, effect, given, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. /\ IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, WithFiberSucceed_body, env) /\ WithFiberSucceed_body.FunctionStatementList = list
          /\ Var(M, t, env, Name_args, args) /\ Var(M, t, env, Name_contA, contA) /\ Var(M, t, env, Name_exitSucceed, exitSucceed) /\ IsPropertyKey(args) /\ IsPropertyKey(contA)
      BY <1>1, Deeper, WithFiberSucceed_Syntax DEF At, IsWithFiberSucceed
    <2>2. /\ Sees(M, t, g, effect, args, evaluate) /\ Acts(M, t, g, evaluate, effect, <<fiber>>, g1, value)
          /\ Sees(M, t, g1, fiber, Str(Name_getCont), getCont) /\ Acts(M, t, g1, getCont, fiber, <<contA>>, g2, cont) BY <1>1, Deeper
    <2>3. HandsOver(M, t, g2, cont, contA, exitSucceed, value, fiber, h, x) BY <1>1, HandsOverDeeper
    <2>4. IsValue(effect) BY <1>1, ReadsOfObject DEF Sees, IsIn
    <2>5. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ OfCode(M, t, ctx.lex) /\ This(b, ctx.lex, effect) /\ (\A y \in {Name_value, Name_cont} : Waits(b, ctx.lex, y, TRUE))
                        /\ (\A i \in 1..Len(params) : IsValue(Arg(given, i)) => Var(M, b, ctx.lex, NameOf(params[i]), Arg(given, i)))
                        /\ (\A y, v : y \notin {Name_value, Name_cont} \cup {} /\ (\A i \in 1..Len(params) : y # NameOf(params[i])) /\ Var(M, t, env, y, v) => Var(M, b, ctx.lex, y, v))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, effect, given, Ok(After(t, u), v))) BY <2>1, <2>4, WithFiberSucceed_Code, FunctionAt
    <2>6. /\ Waits(b, ctx.lex, Name_value, TRUE) /\ Waits(b, ctx.lex, Name_cont, TRUE) /\ Var(M, b, ctx.lex, Name_fiber, fiber)
          /\ Var(M, b, ctx.lex, Name_args, args) /\ Var(M, b, ctx.lex, Name_contA, contA) /\ Var(M, b, ctx.lex, Name_exitSucceed, exitSucceed) BY <2>1, <2>5, WithFiberSucceed_Code, WithFiberSucceed_Names
    <2>7. \A k, w : At(M, t, k, w) => IsPlain(w, ctx) BY <2>1, <2>5, Deeper, FunctionIsPlain
    \* const value = this[args](fiber)
    <2>8. PICK u : Gives(b, ctx, call, u, value) /\ Later(M, b, u) /\ u.objs = g1
      <3>1. PICK u : Calls(b, evaluate, effect, <<fiber>>, Ok(u, value)) /\ Later(M, b, u) /\ u.objs = g1 /\ IsValue(value) BY <2>2, <2>5 DEF Acts
      <3>2. /\ Gives(b, ctx, WithFiberSucceed_body_1_BindingList_1_Initializer_callee_object, b, effect) /\ Gives(b, ctx, WithFiberSucceed_body_1_BindingList_1_Initializer_callee_of, b, args)
            /\ Gives(b, ctx, WithFiberSucceed_body_1_BindingList_1_Initializer_arg_1, b, fiber) BY <2>5, <2>6, WithFiberSucceed_Syntax, GivesName, GivesThis
      <3>3. Points(b, ctx, WithFiberSucceed_body_1_BindingList_1_Initializer_callee, b, effect, args) BY <2>1, <3>2, WithFiberSucceed_Syntax, PointsKey
      <3>4. Reads(b, effect, args, evaluate) BY <2>2, <2>5 DEF Sees
      <3>5. GivesArgs(b, ctx, WithFiberSucceed_body_1_BindingList_1_Initializer_arg_from_1, <<>>, b, <<fiber>>) BY <3>2, WithFiberSucceed_Syntax, ArgsOne
      <3>6. Gives(b, ctx, call, u, value) BY <3>1, <3>3, <3>4, <3>5, WithFiberSucceed_Syntax, GivesMethod
      <3> QED BY <3>1, <3>6
    <2>9. PICK d : /\ Goes(b, ctx, WithFiberSucceed_body_1, d) /\ At(M, t, g1, d) /\ Var(M, d, ctx.lex, Name_value, value) /\ (\A e : Carries(M, b, e, d, e, {Name_value})) /\ Waits(d, ctx.lex, Name_cont, TRUE)
      BY <2>1, <2>5, <2>6, <2>8, WithFiberSucceed_Syntax, WithFiberSucceed_Names, VariableAt
    <2>10. Var(M, d, ctx.lex, Name_fiber, fiber) /\ Var(M, d, ctx.lex, Name_contA, contA) /\ Var(M, d, ctx.lex, Name_exitSucceed, exitSucceed) BY <2>6, <2>9, WithFiberSucceed_Names DEF Carries
    <2>11. ASSUME NEW w, Carries(M, d, ctx.lex, w, ctx.lex, {Name_cont}) PROVE Gives(w, ctx, p, w, fiber) BY <2>10, <2>11, WithFiberSucceed_Syntax, WithFiberSucceed_Names, GivesName DEF Carries
    <2>12. Name_cont # Name_contA /\ Name_cont # Name_value /\ Name_cont # Name_exitSucceed BY WithFiberSucceed_Names
    <2>13. PICK u : At(M, t, h, u) /\ AllEnd(d, ctx, WithFiberSucceed_body_from_2, u, x) BY <2>1, <2>2, <2>3, <2>5, <2>7, <2>9, <2>10, <2>11, <2>12, WithFiberSucceedHandsOn, HandOnEnds
    <2>14. AllEnd(b, ctx, list, u, x) BY <2>9, <2>13, WithFiberSucceed_Syntax, RestEnds
    <2> QED BY <2>1, <2>5, <2>13, <2>14, AfterAt
  <1>2. IsValue(x) BY DEF HandsOver, Acts
  <1> QED BY <1>1, <1>2 DEF Acts
====
