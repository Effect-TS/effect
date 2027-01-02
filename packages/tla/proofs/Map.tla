---- MODULE Map ----
\* Frames that give a value to succeedWith: the ones of map and of tap.
EXTENDS Heaps, SucceedPayloadCode, MapContCode

\* What succeedWith gives for the payload of the frame, whatever the value was.
IsSucceedPayload(s, f, env) == IsFunction(s, f, SucceedPayload.FormalParameters, SucceedPayload.FunctionBody, env)
THEOREM SucceedPayloadActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW frame, NEW args, NEW fiber, NEW payload, NEW go, NEW h, NEW x, IsState(s), Within(M, s), IsSucceedPayload(s, f, env), IsSeq(args), Arg(args, 2) = fiber, IsValue(fiber),
         Sees(M, s, g, frame, Str(Name_payload), payload), Sees(M, s, g, fiber, Str(Name_succeedWith), go), Acts(M, s, g, go, fiber, <<payload>>, h, x)
  PROVE  Acts(M, s, g, f, frame, args, h, x)
  <1> DEFINE list == SucceedPayload_body_from_1
             params == SucceedPayload_parameter_from_1
             call == SucceedPayload_body_1_of
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, frame, args, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, SucceedPayload_body, env) /\ SucceedPayload_body.FunctionStatementList = list
      BY <1>1, Deeper, SucceedPayload_Syntax DEF At, IsSucceedPayload
    <2>2. Sees(M, t, g, frame, Str(Name_payload), payload) /\ Sees(M, t, g, fiber, Str(Name_succeedWith), go) /\ Acts(M, t, g, go, fiber, <<payload>>, h, x) BY <1>1, Deeper
    <2>3. IsValue(frame) BY <1>1, ReadsOfObject DEF Sees, IsIn
    <2>4. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ This(b, ctx.lex, frame)
                        /\ (\A i \in 1..Len(params) : IsValue(Arg(args, i)) => Var(M, b, ctx.lex, NameOf(params[i]), Arg(args, i)))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, frame, args, Ok(After(t, u), v))) BY <2>1, <2>3, SucceedPayload_Code, FunctionAt
    <2>5. Var(M, b, ctx.lex, Name_fiber, fiber) BY <2>4, SucceedPayload_Code
    <2>6. PICK u : Calls(b, go, fiber, <<payload>>, Ok(u, x)) /\ Later(M, b, u) /\ u.objs = h /\ IsValue(x) BY <2>2, <2>4 DEF Acts
    <2>7. Gives(b, ctx, call, u, x)
      <3>1. Points(b, ctx, SucceedPayload_body_1_of_callee, b, fiber, Str(Name_succeedWith)) BY <2>5, SucceedPayload_Syntax, GivesName, PointsName
      <3>2. Points(b, ctx, SucceedPayload_body_1_of_arg_1, b, frame, Str(Name_payload)) BY <2>4, SucceedPayload_Syntax, GivesThis, PointsName
      <3>3. Reads(b, fiber, Str(Name_succeedWith), go) /\ Reads(b, frame, Str(Name_payload), payload) BY <2>2, <2>4 DEF Sees
      <3>4. Gives(b, ctx, SucceedPayload_body_1_of_arg_1, b, payload) BY <3>2, <3>3, GivesProperty
      <3>5. GivesArgs(b, ctx, SucceedPayload_body_1_of_arg_from_1, <<>>, b, <<payload>>) BY <3>4, SucceedPayload_Syntax, ArgsOne
      <3> QED BY <2>6, <3>1, <3>3, <3>5, SucceedPayload_Syntax, GivesMethod
    <2>8. At(M, t, h, u) BY <2>1, <2>4, <2>6, AtStays
    <2>9. IsPlain(u, ctx) BY <2>1, <2>4, <2>8, Deeper, FunctionIsPlain
    <2>10. AllEnd(b, ctx, list, u, x) BY <2>7, <2>9, SucceedPayload_Syntax, ReturnEnds, FirstEnds
    <2> QED BY <2>1, <2>4, <2>8, <2>10, AfterAt
  <1> QED BY <1>1 DEF Acts

\* map(f): f gets the value, and succeedWith what f gives. This is for engines whose stack traces name
\* the frames of continuations, where continuationMarksStack is true. On others f is called through internalCall.
IsMapCont(M, s, f, env) == IsFunction(s, f, MapCont.UniqueFormalParameters, MapCont.FunctionBody, env) /\ Var(M, s, env, Name_continuationMarksStack, Bool(TRUE))
THEOREM MapContActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW frame, NEW args, NEW value, NEW fiber, NEW given, NEW g1, NEW y, NEW go, NEW h, NEW x, IsState(s), Within(M, s), IsMapCont(M, s, f, env), IsSeq(args),
         Arg(args, 1) = value, IsValue(value), Arg(args, 2) = fiber, IsValue(fiber), Sees(M, s, g, frame, Str(Name_payload), given), Acts(M, s, g, given, Undefined, <<value>>, g1, y),
         Sees(M, s, g, fiber, Str(Name_succeedWith), go), Acts(M, s, g1, go, fiber, <<y>>, h, x)
  PROVE  Acts(M, s, g, f, frame, args, h, x)
  <1> DEFINE list == MapCont_body_from_1
             params == MapCont_parameter_from_1
             read == MapCont_body_1_BindingList_1_Initializer
             call == MapCont_body_2_of_arg_1_then
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, frame, args, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, MapCont_body, env) /\ MapCont_body.FunctionStatementList = list /\ Var(M, t, env, Name_continuationMarksStack, Bool(TRUE))
      BY <1>1, Deeper, MapCont_Syntax DEF At, IsMapCont
    <2>2. /\ Sees(M, t, g, frame, Str(Name_payload), given) /\ Acts(M, t, g, given, Undefined, <<value>>, g1, y)
          /\ Sees(M, t, g, fiber, Str(Name_succeedWith), go) /\ Acts(M, t, g1, go, fiber, <<y>>, h, x) BY <1>1, Deeper
    <2>3. IsValue(frame) BY <1>1, ReadsOfObject DEF Sees, IsIn
    <2>4. PICK b, ctx : /\ At(M, t, g, b) /\ ctx.fn = f /\ OfCode(M, t, ctx.lex) /\ This(b, ctx.lex, frame) /\ (\A z \in {Name_f} : Waits(b, ctx.lex, z, TRUE))
                        /\ (\A i \in 1..Len(params) : IsValue(Arg(args, i)) => Var(M, b, ctx.lex, NameOf(params[i]), Arg(args, i)))
                        /\ (\A z, v : z \notin {Name_f} \cup {} /\ (\A i \in 1..Len(params) : z # NameOf(params[i])) /\ Var(M, t, env, z, v) => Var(M, b, ctx.lex, z, v))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, frame, args, Ok(After(t, u), v))) BY <2>1, <2>3, MapCont_Code, FunctionAt
    <2>5. Waits(b, ctx.lex, Name_f, TRUE) /\ Var(M, b, ctx.lex, Name_value, value) /\ Var(M, b, ctx.lex, Name_fiber, fiber) /\ Var(M, b, ctx.lex, Name_continuationMarksStack, Bool(TRUE))
      BY <2>1, <2>4, MapCont_Code, MapCont_Names
    \* const f = this.payload
    <2>6. Gives(b, ctx, read, b, given)
      <3>1. Points(b, ctx, read, b, frame, Str(Name_payload)) BY <2>4, MapCont_Syntax, GivesThis, PointsName
      <3>2. Reads(b, frame, Str(Name_payload), given) BY <2>2, <2>4 DEF Sees
      <3> QED BY <3>1, <3>2, GivesProperty
    <2>7. PICK c : Goes(b, ctx, MapCont_body_1, c) /\ At(M, t, g, c) /\ Var(M, c, ctx.lex, Name_f, given) /\ (\A d : Carries(M, b, d, c, d, {Name_f}))
      <3>1. Later(M, b, b) /\ b.objs = g BY <2>4, LaterSelf DEF At
      <3>2. IsVariable(MapCont_body_1) /\ VarValue(MapCont_body_1) = read /\ read # None /\ IsAnonymousFunctionDefinition(read) = FALSE /\ VarName(MapCont_body_1) = Name_f BY MapCont_Syntax
      <3> QED BY <2>1, <2>4, <2>5, <2>6, <3>1, <3>2, VariableAt
    <2>8. Var(M, c, ctx.lex, Name_value, value) /\ Var(M, c, ctx.lex, Name_fiber, fiber) /\ Var(M, c, ctx.lex, Name_continuationMarksStack, Bool(TRUE)) BY <2>5, <2>7, MapCont_Names DEF Carries
    \* f(value)
    <2>9. PICK d : Calls(c, given, Undefined, <<value>>, Ok(d, y)) /\ Later(M, c, d) /\ d.objs = g1 /\ IsValue(y) BY <2>2, <2>7 DEF Acts
    <2>10. Gives(c, ctx, MapCont_body_2_of_arg_1, d, y)
      <3>1. GivesArgs(c, ctx, MapCont_body_2_of_arg_1_then_arg_from_1, <<>>, c, <<value>>) BY <2>8, MapCont_Syntax, GivesName, ArgsOne
      <3>2. Name_f # N("eval") BY DEF Name_f, N
      <3>3. Gives(c, ctx, call, d, y) BY <2>7, <2>9, <3>1, <3>2, MapCont_Syntax, GivesCall
      <3>4. Gives(c, ctx, MapCont_body_2_of_arg_1_of, c, Bool(TRUE)) BY <2>8, MapCont_Syntax, GivesName
      <3> QED BY <3>3, <3>4, BoolIs, MapCont_Syntax, GivesChosen
    \* return fiber.succeedWith(...)
    <2>11. At(M, t, g1, d) BY <2>1, <2>7, <2>9, AtStays
    <2>12. PICK u : Calls(d, go, fiber, <<y>>, Ok(u, x)) /\ Later(M, d, u) /\ u.objs = h /\ IsValue(x) BY <2>2, <2>11 DEF Acts
    <2>13. Gives(c, ctx, MapCont_body_2_of, u, x)
      <3>1. Points(c, ctx, MapCont_body_2_of_callee, c, fiber, Str(Name_succeedWith)) BY <2>8, MapCont_Syntax, GivesName, PointsName
      <3>2. Reads(c, fiber, Str(Name_succeedWith), go) BY <2>2, <2>7 DEF Sees
      <3>3. GivesArgs(c, ctx, MapCont_body_2_of_arg_from_1, <<>>, d, <<y>>) BY <2>10, MapCont_Syntax, ArgsOne
      <3> QED BY <2>12, <3>1, <3>2, <3>3, MapCont_Syntax, GivesMethod
    <2>14. At(M, t, h, u) BY <2>1, <2>11, <2>12, AtStays
    <2>15. IsPlain(u, ctx) BY <2>1, <2>4, <2>14, Deeper, FunctionIsPlain
    <2>16. AllEnd(c, ctx, MapCont_body_from_2, u, x) BY <2>13, <2>15, MapCont_Syntax, ReturnEnds, FirstEnds
    <2>17. AllEnd(b, ctx, list, u, x) BY <2>7, <2>16, MapCont_Syntax, RestEnds
    <2> QED BY <2>1, <2>4, <2>14, <2>17, AfterAt
  <1> QED BY <1>1 DEF Acts
====
