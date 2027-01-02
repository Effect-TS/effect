---- MODULE Frames ----
\* How an effect with a continuation starts: flatMap, map, tap, catchCause, matchCauseEffect, match, exit and others.
\* The run loop puts it on the stack, and goes on with the effect inside it.
EXTENDS GetCont, Pushes, EvaluateContCode, ExitEvaluateCode

\* The stack of the fiber is an array with the elements l and place for one more, and push is Array.prototype.push.
CanGrow(s, fiber, a, l, push) ==
  /\ HasField(s, fiber, Name__stack) /\ Field(s, fiber, Name__stack) = a /\ IsList(s, a, l) /\ HasRoom(s, a, l)
  /\ Reads(s, a, Str(Name_push), push) /\ IsBuiltin(s, push, <<"Array", "push">>)
\* evaluateCont, as those who call it use it.
IsEvaluateCont(M, s, f, env, args) == IsFunction(s, f, EvaluateCont.FormalParameters, EvaluateCont.FunctionBody, env) /\ Var(M, s, env, Name_args, args) /\ IsNamed(args)
THEOREM EvaluateContActs ==
  ASSUME NEW M, NEW s, NEW w, NEW f, NEW env, NEW held, NEW effect, NEW args, NEW fiber, NEW a, NEW l, NEW n, NEW push, NEW inner,
         IsState(s), Within(M, s), IsEvaluateCont(M, s, f, env, held), IsSeq(args), Arg(args, 1) = fiber, IsState(w), w.realmId = s.realmId, CanGrow(w, fiber, a, l, push), n = Len(l), Reads(w, effect, held, inner)
  PROVE  Acts(M, s, w.objs, f, effect, args, Pushed(w, a, n, effect).objs, inner)
  <1> DEFINE list == EvaluateCont_body_from_1
             params == EvaluateCont_parameter_from_1
             g == w.objs
             h == Pushed(w, a, n, effect).objs
             call == EvaluateCont_body_1_of
  <1>1. IsValue(effect) /\ IsValue(fiber) /\ IsValue(inner) /\ IsIn(w, a) /\ IsPropertyKey(held) BY ReadsOfObject DEF CanGrow, HasField, IsList, IsIn, IsEvaluateCont, IsNamed
  <1>2. /\ Sees(M, s, g, fiber, Str(Name__stack), a) /\ Sees(M, s, g, a, Str(Name_push), push) BY FieldReads, SeesSame, EvaluateCont_Names DEF CanGrow
  <1>3. Acts(M, s, g, push, a, <<effect>>, h, Num(Whole(n + 1))) BY <1>1, PushActs DEF CanGrow
  <1>4. Sees(M, s, h, effect, held, inner)
    <2>1. Reads(Pushed(w, a, n, effect), effect, held, inner) BY <1>1, PushedReads DEF CanGrow, IsEvaluateCont
    <2>2. IsState(Pushed(w, a, n, effect)) BY <1>1, PushedLater DEF CanGrow
    <2> QED BY <2>1, <2>2, SeesSame
  <1> HIDE DEF g, h
  <1>5. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, effect, args, Ok(u, inner)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, EvaluateCont_body, env) /\ EvaluateCont_body.FunctionStatementList = list /\ Var(M, t, env, Name_args, held)
      BY <1>5, Deeper, EvaluateCont_Syntax DEF At, IsEvaluateCont
    <2>2. Sees(M, t, g, fiber, Str(Name__stack), a) /\ Sees(M, t, g, a, Str(Name_push), push) /\ Acts(M, t, g, push, a, <<effect>>, h, Num(Whole(n + 1))) /\ Sees(M, t, h, effect, held, inner) BY <1>2, <1>3, <1>4, <1>5, Deeper
    <2>3. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ This(b, ctx.lex, effect) /\ (\A i \in 1..Len(params) : IsValue(Arg(args, i)) => Var(M, b, ctx.lex, NameOf(params[i]), Arg(args, i)))
                        /\ (\A y, v : y \notin {} \cup {} /\ (\A i \in 1..Len(params) : y # NameOf(params[i])) /\ Var(M, t, env, y, v) => Var(M, b, ctx.lex, y, v))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, effect, args, Ok(After(t, u), v))) BY <1>1, <2>1, EvaluateCont_Code, FunctionAt
    <2>4. IsState(b) /\ Var(M, b, ctx.lex, Name_fiber, fiber) /\ Var(M, b, ctx.lex, Name_args, held) BY <1>1, <2>1, <2>3, EvaluateCont_Code, EvaluateCont_Names DEF At
    \* fiber._stack.push(this)
    <2>5. PICK u : Calls(b, push, a, <<effect>>, Ok(u, Num(Whole(n + 1)))) /\ Later(M, b, u) /\ u.objs = h /\ IsValue(Num(Whole(n + 1))) BY <2>2, <2>3 DEF Acts
    <2>6. Goes(b, ctx, EvaluateCont_body_1, u)
      <3>1. Gives(b, ctx, EvaluateCont_body_1_of_callee_object_object, b, fiber) /\ Gives(b, ctx, EvaluateCont_body_1_of_arg_1, b, effect) BY <2>3, <2>4, EvaluateCont_Syntax, GivesName, GivesThis
      <3>2. Points(b, ctx, EvaluateCont_body_1_of_callee_object, b, fiber, Str(Name__stack)) BY <3>1, EvaluateCont_Syntax, PointsName
      <3>3. Reads(b, fiber, Str(Name__stack), a) /\ Reads(b, a, Str(Name_push), push) BY <2>2, <2>3 DEF Sees
      <3>4. Gives(b, ctx, EvaluateCont_body_1_of_callee_object, b, a) BY <3>2, <3>3, GivesProperty
      <3>5. Points(b, ctx, EvaluateCont_body_1_of_callee, b, a, Str(Name_push)) BY <3>4, EvaluateCont_Syntax, PointsName
      <3>6. GivesArgs(b, ctx, EvaluateCont_body_1_of_arg_from_1, <<>>, b, <<effect>>) BY <3>1, EvaluateCont_Syntax, ArgsOne
      <3>7. Gives(b, ctx, call, u, Num(Whole(n + 1))) BY <2>5, <3>3, <3>5, <3>6, EvaluateCont_Syntax, GivesMethod
      <3> QED BY <3>7, EvaluateCont_Syntax, ExpressionGoes
    <2>7. At(M, t, h, u) /\ This(u, ctx.lex, effect) /\ Var(M, u, ctx.lex, Name_args, held) BY <2>1, <2>3, <2>4, <2>5, AtStays, VarStays, ThisStays
    \* return this[args]
    <2>8. Gives(u, ctx, EvaluateCont_body_2_of, u, inner)
      <3>1. Gives(u, ctx, EvaluateCont_body_2_of_object, u, effect) /\ Gives(u, ctx, EvaluateCont_body_2_of_of, u, held) BY <2>7, EvaluateCont_Syntax, GivesName, GivesThis
      <3>2. Points(u, ctx, EvaluateCont_body_2_of, u, effect, held) BY <1>1, <3>1, EvaluateCont_Syntax, PointsKey
      <3>3. Reads(u, effect, held, inner) BY <2>2, <2>7 DEF Sees
      <3> QED BY <3>2, <3>3, GivesProperty
    <2>9. AllEnd(b, ctx, list, u, inner)
      <3>1. IsPlain(u, ctx) BY <2>1, <2>3, <2>7, Deeper, FunctionIsPlain
      <3>2. AllEnd(u, ctx, EvaluateCont_body_from_2, u, inner) BY <2>8, <3>1, EvaluateCont_Syntax, ReturnEnds, FirstEnds
      <3> QED BY <2>6, <3>2, EvaluateCont_Syntax, RestEnds
    <2> QED BY <2>1, <2>3, <2>7, <2>9, AfterAt
  <1> QED BY <1>1, <1>5 DEF Acts, g, h
\* exit has the same code.
LEMMA ExitEvaluateSame == ExitEvaluate.UniqueFormalParameters = EvaluateCont.FormalParameters /\ ExitEvaluate.FunctionBody = EvaluateCont.FunctionBody
  <1>1. ExitEvaluate_parameter_from_1 = EvaluateCont_parameter_from_1
    BY DEF ExitEvaluate_parameter_from_1, ExitEvaluate_parameter_1, ExitEvaluate_parameter_1_BindingIdentifier, EvaluateCont_parameter_from_1, EvaluateCont_parameter_1, EvaluateCont_parameter_1_BindingIdentifier
  <1>2. ExitEvaluate_body_1_of_callee = EvaluateCont_body_1_of_callee
    BY DEF ExitEvaluate_body_1_of_callee, ExitEvaluate_body_1_of_callee_object, ExitEvaluate_body_1_of_callee_object_object, ExitEvaluate_body_1_of_callee_object_IdentifierName, ExitEvaluate_body_1_of_callee_IdentifierName, EvaluateCont_body_1_of_callee, EvaluateCont_body_1_of_callee_object, EvaluateCont_body_1_of_callee_object_object, EvaluateCont_body_1_of_callee_object_IdentifierName, EvaluateCont_body_1_of_callee_IdentifierName
  <1>3. ExitEvaluate_body_1 = EvaluateCont_body_1
    BY <1>2 DEF ExitEvaluate_body_1, ExitEvaluate_body_1_of, ExitEvaluate_body_1_of_arg_from_1, ExitEvaluate_body_1_of_arg_1, EvaluateCont_body_1, EvaluateCont_body_1_of, EvaluateCont_body_1_of_arg_from_1, EvaluateCont_body_1_of_arg_1
  <1>4. ExitEvaluate_body_2 = EvaluateCont_body_2
    BY DEF ExitEvaluate_body_2, ExitEvaluate_body_2_of, ExitEvaluate_body_2_of_object, ExitEvaluate_body_2_of_of, EvaluateCont_body_2, EvaluateCont_body_2_of, EvaluateCont_body_2_of_object, EvaluateCont_body_2_of_of
  <1>5. ExitEvaluate_body = EvaluateCont_body
    BY <1>3, <1>4 DEF ExitEvaluate_body, ExitEvaluate_body_from_1, ExitEvaluate_body_from_2, EvaluateCont_body, EvaluateCont_body_from_1, EvaluateCont_body_from_2
  <1> QED BY <1>1, <1>5, ExitEvaluate_Syntax, EvaluateCont_Syntax
====
