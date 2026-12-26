---- MODULE Succeed ----
EXTENDS GetCont, YieldWith, SucceedCode
\* What the run loop does with succeed(value), in evaluate(fiber): value goes to the next frame for success,
\* and when there is none the fiber has ended with this exit.

\* What evaluate can use: itself, and the names contA and args.
IsSucceed(M, s, f, env, contA, args) ==
  IsFunction(s, f, Succeed.UniqueFormalParameters, Succeed.FunctionBody, env) /\ Var(M, s, env, Name_contA, contA) /\ Var(M, s, env, Name_args, args) /\ IsPropertyKey(contA) /\ IsPropertyKey(args)
\* What it does with what getCont gives: it calls the function for success of the frame, or else yieldWith.
GoesOn(M, s, g, cont, contA, args, exit, fiber, h, x) ==
  \/ \E go, value : IsTrue(cont) /\ Sees(M, s, g, cont, contA, go) /\ Sees(M, s, g, exit, args, value) /\ Acts(M, s, g, go, cont, <<value, fiber, exit>>, h, x)
  \/ \E yieldWith : IsFalse(cont) /\ Sees(M, s, g, fiber, Str(Name_yieldWith), yieldWith) /\ Acts(M, s, g, yieldWith, fiber, <<exit>>, h, x)
\* The code, with what the functions it calls do in place of their code.
THEOREM SucceedRuns ==
  ASSUME NEW M, NEW s, NEW f, NEW env, NEW contA, NEW args, NEW exit, NEW fiber, NEW getCont, NEW g, NEW cont, NEW h, NEW x, IsState(s), Within(M, s), IsSucceed(M, s, f, env, contA, args), IsValue(exit),
         Reads(s, fiber, Str(Name_getCont), getCont), Acts(M, s, s.objs, getCont, fiber, <<contA>>, g, cont), GoesOn(M, s, g, cont, contA, args, exit, fiber, h, x)
  PROVE  \E u : Calls(s, f, exit, <<fiber>>, Ok(u, x)) /\ Later(M, s, u) /\ u.objs = h
  <1> DEFINE list == Succeed_body_from_1
             params == Succeed_parameter_from_1
             init == Succeed_body_1_BindingList_1_Initializer
  <1>1. IsFunction(s, f, params, Succeed_body, env) /\ Succeed_body.FunctionStatementList = list /\ IsValue(fiber) /\ IsSeq(<<fiber>>) /\ Arg(<<fiber>>, 1) = fiber
    BY Succeed_Syntax, OneArgument, ReadsOfObject DEF IsSucceed, IsIn, Arg
  <1>2. PICK t, ctx : /\ At(M, s, s.objs, t) /\ IsContext(ctx) /\ ctx.fn = f /\ OfCode(M, s, ctx.lex) /\ This(t, ctx.lex, exit) /\ (\A y \in {Name_cont} : Waits(t, ctx.lex, y, TRUE))
                      /\ (\A i \in 1..Len(params) : IsValue(Arg(<<fiber>>, i)) => Var(M, t, ctx.lex, NameOf(params[i]), Arg(<<fiber>>, i)))
                      /\ (\A y, v : y \notin {Name_cont} \cup {} /\ (\A i \in 1..Len(params) : y # NameOf(params[i])) /\ Var(M, s, env, y, v) => Var(M, t, ctx.lex, y, v))
                      /\ (\A u, k, v : At(M, s, k, u) /\ AllEnd(t, ctx, list, u, v) => Calls(s, f, exit, <<fiber>>, Ok(After(s, u), v))) BY <1>1, Succeed_Code, FunctionAt
  <1>3. IsState(t) /\ Waits(t, ctx.lex, Name_cont, TRUE) /\ Var(M, t, ctx.lex, Name_fiber, fiber) /\ Var(M, t, ctx.lex, Name_contA, contA) /\ Var(M, t, ctx.lex, Name_args, args)
    BY <1>1, <1>2, Succeed_Code, Succeed_Names DEF At, IsSucceed
  \* const cont = fiber.getCont(contA)
  <1>4. PICK u : Gives(t, ctx, init, u, cont) /\ Later(M, t, u) /\ u.objs = g
    <2>1. PICK u : Calls(t, getCont, fiber, <<contA>>, Ok(u, cont)) /\ Later(M, t, u) /\ u.objs = g /\ IsValue(cont) BY <1>2 DEF Acts
    <2>2. Reads(t, fiber, Str(Name_getCont), getCont) BY <1>2, SeesSame DEF Sees
    <2>3. Points(t, ctx, Succeed_body_1_BindingList_1_Initializer_callee, t, fiber, Str(Name_getCont))
      <3>1. Gives(t, ctx, Succeed_body_1_BindingList_1_Initializer_callee_object, t, fiber) BY <1>3, Succeed_Syntax, GivesName
      <3> QED BY <3>1, Succeed_Syntax, PointsName
    <2>4. GivesArgs(t, ctx, Succeed_body_1_BindingList_1_Initializer_arg_from_1, <<>>, t, <<contA>>)
      <3>1. Gives(t, ctx, Succeed_body_1_BindingList_1_Initializer_arg_1, t, contA) BY <1>3, Succeed_Syntax, GivesName
      <3>2. GivesArgs(t, ctx, <<>>, <<contA>>, t, <<contA>>) BY ArgsNone
      <3>3. Append(<<>>, contA) = <<contA>> BY One
      <3> QED BY <3>1, <3>2, <3>3, Succeed_Syntax, ArgsMore
    <2> QED BY <2>1, <2>2, <2>3, <2>4, Succeed_Syntax, GivesMethod
  <1>5. PICK w : Goes(t, ctx, Succeed_body_1, w) /\ At(M, s, g, w) /\ Var(M, w, ctx.lex, Name_cont, cont) /\ (\A d : Carries(M, t, d, w, d, {Name_cont})) BY <1>2, <1>3, <1>4, Succeed_Syntax, VariableAt
  <1>6. IsState(w) /\ This(w, ctx.lex, exit) /\ Var(M, w, ctx.lex, Name_fiber, fiber) /\ Var(M, w, ctx.lex, Name_contA, contA) /\ Var(M, w, ctx.lex, Name_args, args) BY <1>2, <1>3, <1>5, Succeed_Names DEF Carries, At
  <1>7. Gives(w, ctx, Succeed_body_2_of_of, w, cont) BY <1>5, Succeed_Syntax, GivesName
  \* return cont ? cont[contA](this[args], fiber, this) : fiber.yieldWith(this)
  <1>8. \E v : Gives(w, ctx, Succeed_body_2_of, v, x) /\ Later(M, w, v) /\ v.objs = h
    <2>1. ASSUME NEW go, NEW value, IsTrue(cont), Sees(M, s, g, cont, contA, go), Sees(M, s, g, exit, args, value), Acts(M, s, g, go, cont, <<value, fiber, exit>>, h, x)
          PROVE  \E v : Gives(w, ctx, Succeed_body_2_of, v, x) /\ Later(M, w, v) /\ v.objs = h
      <3>1. PICK v : Calls(w, go, cont, <<value, fiber, exit>>, Ok(v, x)) /\ Later(M, w, v) /\ v.objs = h /\ IsValue(x) BY <1>5, <2>1 DEF Acts
      <3>2. Reads(w, cont, contA, go) /\ Reads(w, exit, args, value) BY <1>5, <2>1 DEF Sees
      <3>3. Points(w, ctx, Succeed_body_2_of_then_callee, w, cont, contA)
        <4>1. Gives(w, ctx, Succeed_body_2_of_then_callee_object, w, cont) /\ Gives(w, ctx, Succeed_body_2_of_then_callee_of, w, contA) BY <1>5, <1>6, Succeed_Syntax, GivesName
        <4> QED BY <4>1, Succeed_Syntax, PointsKey DEF IsSucceed
      <3>4. GivesArgs(w, ctx, Succeed_body_2_of_then_arg_from_1, <<>>, w, <<value, fiber, exit>>)
        <4>1. Gives(w, ctx, Succeed_body_2_of_then_arg_1, w, value)
          <5>1. Gives(w, ctx, Succeed_body_2_of_then_arg_1_object, w, exit) /\ Gives(w, ctx, Succeed_body_2_of_then_arg_1_of, w, args) BY <1>6, Succeed_Syntax, GivesName, GivesThis
          <5>2. Points(w, ctx, Succeed_body_2_of_then_arg_1, w, exit, args) BY <5>1, Succeed_Syntax, PointsKey DEF IsSucceed
          <5> QED BY <3>2, <5>2, GivesProperty
        <4>2. Gives(w, ctx, Succeed_body_2_of_then_arg_2, w, fiber) /\ Gives(w, ctx, Succeed_body_2_of_then_arg_3, w, exit) BY <1>6, Succeed_Syntax, GivesName, GivesThis
        <4>3. GivesArgs(w, ctx, <<>>, <<value, fiber, exit>>, w, <<value, fiber, exit>>) BY ArgsNone
        <4>4. GivesArgs(w, ctx, Succeed_body_2_of_then_arg_from_3, <<value, fiber>>, w, <<value, fiber, exit>>) BY <4>2, <4>3, Succeed_Syntax, Three, ArgsMore
        <4>5. GivesArgs(w, ctx, Succeed_body_2_of_then_arg_from_2, Append(<<>>, value), w, <<value, fiber, exit>>) BY <4>2, <4>4, Succeed_Syntax, Two, ArgsMore
        <4> QED BY <4>1, <4>5, Succeed_Syntax, ArgsMore
      <3>5. Gives(w, ctx, Succeed_body_2_of_then, v, x) BY <3>1, <3>2, <3>3, <3>4, Succeed_Syntax, GivesMethod
      <3> QED BY <1>7, <2>1, <3>1, <3>5, Succeed_Syntax, GivesChosen DEF IsTrue
    <2>2. ASSUME NEW yieldWith, IsFalse(cont), Sees(M, s, g, fiber, Str(Name_yieldWith), yieldWith), Acts(M, s, g, yieldWith, fiber, <<exit>>, h, x)
          PROVE  \E v : Gives(w, ctx, Succeed_body_2_of, v, x) /\ Later(M, w, v) /\ v.objs = h
      <3>1. PICK v : Calls(w, yieldWith, fiber, <<exit>>, Ok(v, x)) /\ Later(M, w, v) /\ v.objs = h /\ IsValue(x) BY <1>5, <2>2 DEF Acts
      <3>2. Reads(w, fiber, Str(Name_yieldWith), yieldWith) BY <1>5, <2>2 DEF Sees
      <3>3. Points(w, ctx, Succeed_body_2_of_else_callee, w, fiber, Str(Name_yieldWith))
        <4>1. Gives(w, ctx, Succeed_body_2_of_else_callee_object, w, fiber) BY <1>6, Succeed_Syntax, GivesName
        <4> QED BY <4>1, Succeed_Syntax, PointsName
      <3>4. GivesArgs(w, ctx, Succeed_body_2_of_else_arg_from_1, <<>>, w, <<exit>>)
        <4>1. Gives(w, ctx, Succeed_body_2_of_else_arg_1, w, exit) BY <1>6, Succeed_Syntax, GivesThis
        <4>2. GivesArgs(w, ctx, <<>>, <<exit>>, w, <<exit>>) BY ArgsNone
        <4>3. Append(<<>>, exit) = <<exit>> BY One
        <4> QED BY <4>1, <4>2, <4>3, Succeed_Syntax, ArgsMore
      <3>5. Gives(w, ctx, Succeed_body_2_of_else, v, x) BY <3>1, <3>2, <3>3, <3>4, Succeed_Syntax, GivesMethod
      <3> QED BY <1>7, <2>2, <3>1, <3>5, Succeed_Syntax, GivesChosen DEF IsFalse
    <2> QED BY <2>1, <2>2 DEF GoesOn
  <1>9. PICK v : Gives(w, ctx, Succeed_body_2_of, v, x) /\ Later(M, w, v) /\ v.objs = h BY <1>8
  <1>10. At(M, s, h, v) BY <1>5, <1>9, AtStays
  <1>11. IsPlain(v, ctx)
    <2>1. IsFunction(v, f, params, Succeed_body, env) BY <1>1, <1>10 DEF At, Inside
    <2> QED BY <1>2, <2>1, FunctionIsPlain
  <1>12. AllEnd(t, ctx, list, v, x)
    <2>1. Ends(w, ctx, Succeed_body_2, v, x) BY <1>9, <1>11, Succeed_Syntax, ReturnEnds
    <2>2. AllEnd(w, ctx, Succeed_body_from_2, v, x) BY <2>1, Succeed_Syntax, FirstEnds
    <2> QED BY <1>5, <2>2, Succeed_Syntax, RestEnds
  <1> QED BY <1>2, <1>10, <1>12, AfterAt

\* The same with the contracts of getCont and yieldWith in place of what they do.
\* What the fiber has: its functions, its stack, and no interruption that waits.
CanSucceed(M, s, f, env, contA, args, exit, value, fiber, getCont, env2, contAll, a, l, pop) ==
  /\ IsState(s) /\ Within(M, s) /\ IsSucceed(M, s, f, env, contA, args) /\ Reads(s, exit, args, value) /\ Reads(s, fiber, Str(Name_getCont), getCont) /\ IsGetCont(M, s, getCont, env2, contAll)
  /\ IsNamed(contA) /\ IsNamed(contAll) /\ IsNamed(args) /\ NoneWaits(s, fiber) /\ HasStack(s, fiber, a, l, pop)
\* The last frame goes on for success. It is taken away, and its function for success is called with the value and
\* the fiber. What that gives is what goes on.
THEOREM SucceedGoesOn ==
  ASSUME NEW M, NEW s, NEW f, NEW env, NEW contA, NEW args, NEW exit, NEW value, NEW fiber, NEW getCont, NEW env2, NEW contAll, NEW a, NEW l, NEW pop, NEW n, NEW go, NEW h, NEW x,
         CanSucceed(M, s, f, env, contA, args, exit, value, fiber, getCont, env2, contAll, a, l, pop), n = Len(l), n # 0,
         IsTrue(l[n]), Reads(s, l[n], contAll, Undefined), Reads(s, l[n], contA, go), IsTrue(go), Acts(M, s, Popped(s, a, n).objs, go, l[n], <<value, fiber, exit>>, h, x)
  PROVE  \E u : Calls(s, f, exit, <<fiber>>, Ok(u, x)) /\ Later(M, s, u) /\ u.objs = h
  <1> DEFINE t == Popped(s, a, n)
             op == l[n]
  <1>1. IsState(s) /\ IsState(t) /\ IsList(s, a, l) /\ IsValue(exit) /\ IsValue(op) /\ IsValue(contA) /\ IsPropertyKey(contA)
    <2>1. IsState(t) BY PoppedLater DEF CanSucceed, HasStack
    <2>2. IsValue(exit) /\ IsValue(op) BY ReadsOfObject DEF CanSucceed, IsIn
    <2>3. IsValue(contA) BY VarFound DEF CanSucceed, IsSucceed
    <2> QED BY <2>1, <2>2, <2>3 DEF CanSucceed, HasStack, IsNamed
  <1>2. Finds(M, s, s.objs, fiber, contAll, contA, t.objs, op) BY <1>1, FindsLast DEF CanSucceed
  <1>3. Acts(M, s, s.objs, getCont, fiber, <<contA>>, t.objs, op) BY <1>1, <1>2, GetContActs DEF CanSucceed
  <1>4. Sees(M, s, t.objs, op, contA, go) /\ Sees(M, s, t.objs, exit, args, value) BY <1>1, PoppedReads, SeesSame DEF CanSucceed
  <1>5. Reads(s, fiber, Str(Name_getCont), getCont) /\ IsSucceed(M, s, f, env, contA, args) /\ Within(M, s) BY DEF CanSucceed
  <1>6. Acts(M, s, t.objs, go, op, <<value, fiber, exit>>, h, x) /\ IsTrue(op) OBVIOUS
  <1> HIDE DEF t, op
  <1>7. GoesOn(M, s, t.objs, op, contA, args, exit, fiber, h, x) BY <1>4, <1>6 DEF GoesOn
  <1> QED BY <1>1, <1>3, <1>5, <1>7, SucceedRuns
\* No frame is left. The exit is kept in _yielded, where the run loop finds it, and the loop is given Yield.
THEOREM SucceedYields ==
  ASSUME NEW M, NEW s, NEW f, NEW env, NEW contA, NEW args, NEW exit, NEW value, NEW fiber, NEW getCont, NEW env2, NEW contAll, NEW a, NEW pop, NEW yieldWith, NEW env3, NEW yield,
         CanSucceed(M, s, f, env, contA, args, exit, value, fiber, getCont, env2, contAll, a, <<>>, pop), IsValue(exit),
         Reads(s, fiber, Str(Name_yieldWith), yieldWith), IsYieldWith(M, s, yieldWith, env3, yield), HasField(s, fiber, Name__yielded)
  PROVE  \E u : Calls(s, f, exit, <<fiber>>, Ok(u, yield)) /\ Later(M, s, u) /\ u.objs = SetField(s, fiber, Name__yielded, exit).objs
  <1>1. IsState(s) /\ IsValue(contA) /\ IsPropertyKey(contA) BY VarFound DEF CanSucceed, IsSucceed, IsNamed
  <1>2. IsValue(Undefined) /\ IsFalse(Undefined) BY DEF IsValue, IsFalse, ToBooleanValue, Undefined
  <1>3. Finds(M, s, s.objs, fiber, contAll, contA, s.objs, Undefined) BY <1>1, FindsNone DEF CanSucceed
  <1>4. Acts(M, s, s.objs, getCont, fiber, <<contA>>, s.objs, Undefined) BY <1>1, <1>2, <1>3, GetContActs DEF CanSucceed
  <1>5. Acts(M, s, s.objs, yieldWith, fiber, <<exit>>, SetField(s, fiber, Name__yielded, exit).objs, yield) BY <1>1, YieldWithActs
  <1>6. Sees(M, s, s.objs, fiber, Str(Name_yieldWith), yieldWith) BY <1>1, SeesSame
  <1>7. Reads(s, fiber, Str(Name_getCont), getCont) /\ IsSucceed(M, s, f, env, contA, args) /\ Within(M, s) BY DEF CanSucceed
  <1>8. GoesOn(M, s, s.objs, Undefined, contA, args, exit, fiber, SetField(s, fiber, Name__yielded, exit).objs, yield) BY <1>2, <1>5, <1>6 DEF GoesOn
  <1> QED BY <1>1, <1>4, <1>7, <1>8, SucceedRuns
====
